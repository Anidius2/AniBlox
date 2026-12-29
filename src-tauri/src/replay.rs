//! Session reports: one "session" runs from Roblox starting to Roblox closing (rejoins and game
//! switches stay inside it). While it runs, FPS and ping are noted every few seconds, each server
//! stay is a segment, and drops, rejoins and crashes are marked on the timeline. The last 30 are
//! kept in sessions.json; the Activity page shows them, and a summary can open when Roblox closes.

use crate::activity::Session;
use crate::settings::SettingsStore;
use crate::util::{data_dir, read_json, write_json, Res};
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const KEEP: usize = 30;
/// seconds between two samples
const STEP: u64 = 5;
/// past this many samples, every other one is dropped (about 5.5 hours at 5 s, then 10 s…)
const MAX_SAMPLES: usize = 4000;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Segment {
    pub place_id: u64,
    pub root_place_id: u64,
    pub universe_id: u64,
    pub name: String,
    pub icon: String,
    pub location: String,
    pub job_id: String,
    pub private_server: bool,
    /// unix seconds
    pub start: u64,
    pub end: u64,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Sample {
    /// seconds from the session's start
    pub t: u32,
    pub fps: Option<u16>,
    pub ping: Option<u16>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Mark {
    /// seconds from the session's start
    pub t: u32,
    /// disconnect | rejoin | crash
    pub kind: String,
    /// Roblox's reason code for a disconnect, the exit code for a crash
    pub code: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Run {
    /// the session's start, unix seconds (also its id)
    pub id: u64,
    pub end: u64,
    pub segments: Vec<Segment>,
    pub samples: Vec<Sample>,
    pub marks: Vec<Mark>,
}

static CURRENT: Mutex<Option<Run>> = Mutex::new(None);

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn path() -> std::path::PathBuf {
    data_dir().join("sessions.json")
}

fn all() -> Vec<Run> {
    read_json(&path()).unwrap_or_default()
}

fn with<R>(f: impl FnOnce(&mut Run) -> R) -> Option<R> {
    CURRENT.lock().ok()?.as_mut().map(f)
}

/// Roblox started: a new session begins (and its sampler).
pub fn begin(app: &AppHandle) {
    {
        let Ok(mut c) = CURRENT.lock() else { return };
        if c.is_some() {
            return;
        }
        *c = Some(Run { id: now(), ..Default::default() });
    }
    let app = app.clone();
    let id = with(|r| r.id).unwrap_or(0);
    std::thread::spawn(move || sampler(app, id));
}

/// A server stay ended (left, switched game, rejoined): it becomes a segment.
pub fn segment(s: &Session, end: u64) {
    if s.place_id == 0 || s.since == 0 {
        return;
    }
    let g = s.game.clone().unwrap_or_default();
    with(|r| {
        r.segments.push(Segment {
            place_id: s.place_id,
            root_place_id: g.root_place_id,
            universe_id: s.universe_id.max(g.universe_id),
            name: g.name,
            icon: g.icon,
            location: s.location.clone(),
            job_id: s.job_id.clone(),
            private_server: s.private_server,
            start: s.since,
            end,
        })
    });
}

/// Something worth a mark on the timeline: "disconnect", "rejoin", "crash".
pub fn mark(kind: &str, code: u32) {
    with(|r| {
        let t = now().saturating_sub(r.id) as u32;
        r.marks.push(Mark { t, kind: kind.into(), code });
    });
}

/// Roblox closed: the session is saved; the summary opens if that's turned on.
pub fn end(app: &AppHandle) {
    let Some(mut run) = CURRENT.lock().ok().and_then(|mut c| c.take()) else { return };
    run.end = now();
    // nothing played (opened and closed, a failed start): not worth a report
    if run.segments.is_empty() {
        return;
    }
    // a stay too short for the game's name to have loaded (a minute in a game): look it up now
    for seg in run.segments.iter_mut().filter(|s| s.name.is_empty() || s.icon.is_empty()) {
        if let Ok(g) = tauri::async_runtime::block_on(crate::games::game_info(seg.place_id)) {
            if seg.name.is_empty() {
                seg.name = g.name;
            }
            if seg.icon.is_empty() {
                seg.icon = g.icon;
            }
            if seg.universe_id == 0 {
                seg.universe_id = g.universe_id;
            }
            if seg.root_place_id == 0 {
                seg.root_place_id = g.root_place_id;
            }
        }
    }
    let mut list = all();
    list.retain(|r| r.id != run.id);
    list.insert(0, run.clone());
    list.truncate(KEEP);
    let _ = write_json(&path(), &list);
    let _ = app.emit("replay:new", run.id);
    if app.state::<SettingsStore>().get().session_report {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            // Windows doesn't let a background app take the front by itself: "on top" for a
            // moment puts the window over everything, then it behaves like any other window
            let _ = w.set_always_on_top(true);
            let _ = w.set_focus();
            let w2 = w.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_millis(700));
                let _ = w2.set_always_on_top(false);
            });
        }
        let _ = app.emit("replay:show", run.id);
    }
}

/// Every few seconds while Roblox runs and a game is being played: FPS (from the FPS helper, if
/// it's set up) and the ping to the server.
fn sampler(app: AppHandle, id: u64) {
    // servers often don't answer pings: after 3 silent tries the ping is worked out from the
    // distance (once per server), the same way the overlay does it
    let (mut ip_now, mut misses, mut rough): (String, u32, Option<u16>) = (String::new(), 0, None);
    loop {
        std::thread::sleep(Duration::from_secs(STEP));
        // this session ended (a new one has its own sampler)
        let Some(start) = with(|r| r.id).filter(|&s| s == id) else { break };
        let s = app.state::<crate::activity::ActivityHub>().session();
        if s.status != "playing" {
            continue;
        }
        // the overlay's own numbers when it's measuring anyway
        let shown = crate::overlay::latest();
        let shown_ping = shown.as_ref().and_then(|v| v["ping"].as_u64()).map(|p| p.min(u16::MAX as u64) as u16);
        let fps = shown
            .as_ref()
            .and_then(|v| v["fps"].as_u64())
            .map(|f| f as u32)
            .or_else(crate::overlay::fps_now)
            .map(|f| f.min(u16::MAX as u32) as u16);
        let ping = if shown_ping.is_some() {
            shown_ping
        } else if s.server_ip.is_empty() {
            None
        } else {
            if s.server_ip != ip_now {
                ip_now.clone_from(&s.server_ip);
                misses = 0;
                rough = None;
            }
            match crate::servers::icmp_ping(&ip_now) {
                Some(ms) => {
                    misses = 0;
                    Some(ms.min(u16::MAX as u32) as u16)
                }
                None => {
                    misses += 1;
                    if misses >= 3 && rough.is_none() {
                        let ip = ip_now.clone();
                        rough = tauri::async_runtime::block_on(crate::servers::rough_ping(&ip)).map(|ms| ms.min(u16::MAX as u32) as u16);
                    }
                    rough
                }
            }
        };
        let t = now().saturating_sub(start) as u32;
        with(|r| {
            r.samples.push(Sample { t, fps, ping });
            if r.samples.len() > MAX_SAMPLES {
                let thin: Vec<Sample> = r.samples.iter().step_by(2).copied().collect();
                r.samples = thin;
            }
        });
    }
}

/// The session going on right now, for the second screen: games so far, the last ~10 minutes
/// of FPS and ping, averages and what happened.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Live {
    pub start: u64,
    /// finished stays plus the one going on: (name, icon, seconds)
    pub games: Vec<(String, String, u64)>,
    /// the last 120 samples
    pub recent: Vec<Sample>,
    pub fps_avg: Option<u32>,
    /// the worst 5 % of the session
    pub fps_low: Option<u32>,
    pub ping_avg: Option<u32>,
    pub ping_max: Option<u32>,
    pub drops: u32,
    pub rejoins: u32,
    pub crashes: u32,
    /// the last few events: (seconds from start, kind)
    pub events: Vec<(u32, String)>,
}

pub fn live(current: Option<&Session>) -> Option<Live> {
    let run = CURRENT.lock().ok()?.clone()?;
    let mut games: Vec<(String, String, u64)> = Vec::new();
    let mut add = |name: &str, icon: &str, secs: u64| {
        if let Some(g) = games.iter_mut().find(|g| g.0 == name) {
            g.2 += secs;
        } else {
            games.push((name.to_string(), icon.to_string(), secs));
        }
    };
    for s in &run.segments {
        add(&s.name, &s.icon, s.end.saturating_sub(s.start));
    }
    if let Some(s) = current.filter(|s| s.status == "playing" && s.since > 0) {
        let g = s.game.clone().unwrap_or_default();
        add(&g.name, &g.icon, now().saturating_sub(s.since));
    }
    let fps: Vec<u16> = run.samples.iter().filter_map(|s| s.fps).collect();
    let low = (!fps.is_empty()).then(|| {
        let mut f = fps.clone();
        f.sort_unstable();
        f[f.len() / 20] as u32
    });
    Some(Live {
        start: run.id,
        games,
        recent: run.samples.iter().rev().take(120).rev().copied().collect(),
        fps_avg: avg(fps.iter().copied()),
        fps_low: low,
        ping_avg: avg(run.samples.iter().filter_map(|s| s.ping)),
        ping_max: run.samples.iter().filter_map(|s| s.ping).max().map(u32::from),
        drops: run.marks.iter().filter(|m| m.kind == "disconnect").count() as u32,
        rejoins: run.marks.iter().filter(|m| m.kind == "rejoin").count() as u32,
        crashes: run.marks.iter().filter(|m| m.kind == "crash").count() as u32,
        events: run.marks.iter().rev().take(4).map(|m| (m.t, m.kind.clone())).collect(),
    })
}

/// A session in the list: what was played and how it went, without the samples.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RunBrief {
    pub id: u64,
    pub end: u64,
    pub segments: Vec<Segment>,
    pub fps_avg: Option<u32>,
    pub ping_avg: Option<u32>,
    pub drops: u32,
    pub crashes: u32,
}

fn avg(v: impl Iterator<Item = u16>) -> Option<u32> {
    let (mut sum, mut n) = (0u64, 0u64);
    for x in v {
        sum += x as u64;
        n += 1;
    }
    (n > 0).then(|| (sum / n) as u32)
}

fn brief(r: &Run) -> RunBrief {
    RunBrief {
        id: r.id,
        end: r.end,
        segments: r.segments.clone(),
        fps_avg: avg(r.samples.iter().filter_map(|s| s.fps)),
        ping_avg: avg(r.samples.iter().filter_map(|s| s.ping)),
        drops: r.marks.iter().filter(|m| m.kind == "disconnect").count() as u32,
        crashes: r.marks.iter().filter(|m| m.kind == "crash").count() as u32,
    }
}

/// Sessions saved before names were looked up at the end ("Place 123…"): fixed once, saved back.
async fn repair(list: &mut [Run]) -> bool {
    let mut found: std::collections::HashMap<u64, Option<crate::games::GameInfo>> = std::collections::HashMap::new();
    let mut changed = false;
    for run in list.iter_mut() {
        for seg in run.segments.iter_mut().filter(|s| s.name.is_empty() && s.place_id > 0) {
            if !found.contains_key(&seg.place_id) {
                found.insert(seg.place_id, crate::games::game_info(seg.place_id).await.ok());
            }
            if let Some(Some(g)) = found.get(&seg.place_id) {
                seg.name = g.name.clone();
                if seg.icon.is_empty() {
                    seg.icon = g.icon.clone();
                }
                if seg.universe_id == 0 {
                    seg.universe_id = g.universe_id;
                }
                changed = true;
            }
        }
    }
    changed
}

#[tauri::command]
pub async fn replay_list() -> Vec<RunBrief> {
    let mut list = all();
    if repair(&mut list).await {
        let _ = write_json(&path(), &list);
    }
    list.iter().map(brief).collect()
}

#[tauri::command]
pub fn replay_get(id: u64) -> Res<Run> {
    all().into_iter().find(|r| r.id == id).ok_or_else(|| "Сессия не найдена".to_string())
}

/// Clears the list; the old one is kept aside for undo until the next clear.
#[tauri::command]
pub fn replay_clear() -> Res<()> {
    let _ = std::fs::copy(path(), data_dir().join("sessions-cleared.json"));
    write_json(&path(), &Vec::<Run>::new())
}

/// Undo of "Clear": the cleared sessions come back (with any played since, newest first).
#[tauri::command]
pub fn replay_unclear() -> Res<()> {
    let old: Vec<Run> = read_json(&data_dir().join("sessions-cleared.json")).ok_or("Нечего возвращать")?;
    let mut list = all();
    for r in old {
        if !list.iter().any(|x| x.id == r.id) {
            list.push(r);
        }
    }
    list.sort_by(|a, b| b.id.cmp(&a.id));
    list.truncate(KEEP);
    write_json(&path(), &list)
}
