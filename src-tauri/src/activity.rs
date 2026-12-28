//! Game activity from Roblox's own log files (%LOCALAPPDATA%\Roblox\logs), the same lines
//! Bloxstrap reads: which game, which server (IP → region), when you joined and left.
//! Feeds the Activity page, the play history and the Discord status.

use crate::games::{self, GameInfo};
use crate::settings::SettingsStore;
use crate::util::{data_dir, local_appdata, read_json, write_json, Res};
use crate::{discord, procs};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager};

const HISTORY_MAX: usize = 200;

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    /// idle | joining | playing
    pub status: String,
    pub place_id: u64,
    pub universe_id: u64,
    pub job_id: String,
    pub server_ip: String,
    pub location: String,
    pub private_server: bool,
    pub game: Option<GameInfo>,
    /// unix seconds
    pub since: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct HistoryEntry {
    pub place_id: u64,
    pub universe_id: u64,
    /// the game's start place, where "Play" should go (0 in entries from older versions)
    pub root_place_id: u64,
    pub name: String,
    pub creator: String,
    pub icon: String,
    pub job_id: String,
    pub server_ip: String,
    pub location: String,
    pub private_server: bool,
    pub start: u64,
    pub end: u64,
}

#[derive(Default)]
pub struct ActivityHub {
    session: Mutex<Session>,
    running: AtomicBool,
    /// Roblox dropped the connection (lost internet, kicked for being idle): rejoin when it leaves
    dropped: AtomicBool,
}

impl ActivityHub {
    /// What is being played right now.
    pub fn session(&self) -> Session {
        self.session.lock().map(|s| s.clone()).unwrap_or_default()
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn history_path() -> PathBuf {
    data_dir().join("history.json")
}

pub fn history() -> Vec<HistoryEntry> {
    read_json(&history_path()).unwrap_or_default()
}

struct Patterns {
    joining: Regex,
    udmux: Regex,
    universe: Regex,
    referral: Regex,
    disconnect: Regex,
}

fn patterns() -> &'static Patterns {
    static P: OnceLock<Patterns> = OnceLock::new();
    P.get_or_init(|| Patterns {
        joining: Regex::new(r"! Joining game '([0-9a-f\-]{36})' place ([0-9]+) at ([0-9\.]+)").expect("re"),
        udmux: Regex::new(r"UDMUX Address = ([0-9\.]+), Port = [0-9]+ \| RCC Server Address = ([0-9\.]+)").expect("re"),
        universe: Regex::new(r"universeid:([0-9]+)").expect("re"),
        referral: Regex::new(r"referral_page:([^,]+)").expect("re"),
        disconnect: Regex::new(r"Sending disconnect with reason: (\d+)").expect("re"),
    })
}

/// What a log line means for the session.
#[derive(Debug, PartialEq)]
pub enum Event {
    Joining { job: String, place: u64, ip: String },
    Server(String),
    Joined,
    Universe { id: u64, private: bool },
    /// the reason code Roblox gave for leaving the server
    Disconnect(u32),
    Left,
}

pub fn parse_line(line: &str) -> Option<Event> {
    let p = patterns();
    if line.contains("[FLog::Output] ! Joining game") {
        let c = p.joining.captures(line)?;
        return Some(Event::Joining { job: c[1].to_string(), place: c[2].parse().ok()?, ip: c[3].to_string() });
    }
    if line.contains("[FLog::Network] UDMUX Address = ") {
        return p.udmux.captures(line).map(|c| Event::Server(c[1].to_string()));
    }
    if line.contains("[FLog::Network] Replicator created") {
        return Some(Event::Joined);
    }
    if line.contains("[FLog::GameJoinLoadTime] Report game_join_loadtime:") {
        let id = p.universe.captures(line)?.get(1)?.as_str().parse().ok()?;
        let private = p
            .referral
            .captures(line)
            .map(|c| {
                let r = c[1].to_ascii_lowercase();
                r.contains("requestprivategame") || r.contains("gamedetailpagejshybridevent")
            })
            .unwrap_or(false);
        return Some(Event::Universe { id, private });
    }
    if line.contains("[FLog::Network] Sending disconnect with reason:") {
        return p.disconnect.captures(line).and_then(|c| c[1].parse().ok()).map(Event::Disconnect);
    }
    if line.contains("[FLog::Network] Time to disconnect replication data:")
        || line.contains("[FLog::SingleSurfaceApp] leaveUGCGameInternal")
        || line.contains("UgcExperienceController: doTeleport")
    {
        return Some(Event::Left);
    }
    None
}

/// Newest player log that was written after `after` (unix seconds).
fn latest_log(after: u64) -> Option<PathBuf> {
    let dir = local_appdata().join("Roblox").join("logs");
    let rd = std::fs::read_dir(dir).ok()?;
    rd.flatten()
        .filter(|e| e.file_name().to_string_lossy().to_ascii_lowercase().contains("player"))
        .filter_map(|e| {
            let m = e.metadata().ok()?.modified().ok()?;
            let secs = m.duration_since(UNIX_EPOCH).ok()?.as_secs();
            (secs + 5 >= after).then_some((secs, e.path()))
        })
        .max_by_key(|(s, _)| *s)
        .map(|(_, p)| p)
}

fn location_cache() -> &'static Mutex<HashMap<String, String>> {
    static C: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    C.get_or_init(Default::default)
}

/// "Frankfurt, Hesse, DE" for a server IP (ipinfo.io, the same service Bloxstrap uses).
async fn locate(ip: &str) -> Option<String> {
    if let Some(l) = location_cache().lock().ok()?.get(ip) {
        return Some(l.clone());
    }
    let v: serde_json::Value = crate::deploy::http()
        .get(format!("https://ipinfo.io/{ip}/json"))
        .timeout(Duration::from_secs(8))
        .send()
        .await
        .ok()?
        .json()
        .await
        .ok()?;
    let parts: Vec<&str> = ["city", "region", "country"].iter().filter_map(|k| v[*k].as_str()).filter(|s| !s.is_empty()).collect();
    if parts.is_empty() {
        return None;
    }
    let mut out: Vec<&str> = Vec::new();
    for p in parts {
        if !out.contains(&p) {
            out.push(p);
        }
    }
    let loc = out.join(", ");
    location_cache().lock().ok()?.insert(ip.to_string(), loc.clone());
    Some(loc)
}

fn update(app: &AppHandle, f: impl FnOnce(&mut Session)) {
    let hub = app.state::<ActivityHub>();
    let snap = {
        let Ok(mut s) = hub.session.lock() else { return };
        f(&mut s);
        s.clone()
    };
    let _ = app.emit("activity", &snap);
    push_discord(app, &snap);
    crate::tray::refresh(app);
}

/// Sends the session to Discord according to the settings.
pub fn push_discord(app: &AppHandle, s: &Session) {
    let settings = app.state::<SettingsStore>().get();
    let mut d = settings.discord.clone();
    if d.app_id.trim().is_empty() {
        d.app_id = discord::APP_ID.into();
    }
    if !d.enabled {
        discord::set(&d.app_id, None);
        return;
    }
    let ru = settings.is_ru();
    // shown once actually in a game: "joining" can take a while and says nothing yet.
    // Without a game, an open Roblox Studio shows instead (if any).
    if s.status != "playing" {
        discord::set(&d.app_id, crate::studio::presence(ru));
        return;
    }
    let name = s.game.as_ref().map(|g| g.name.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| "Roblox".into());
    let state = if s.private_server {
        if ru { "На приватном сервере" } else { "In a private server" }.to_string()
    } else if d.show_region && !s.location.is_empty() {
        format!("{} {}", if ru { "Сервер:" } else { "Server:" }, s.location)
    } else {
        s.game.as_ref().filter(|g| !g.creator.is_empty()).map(|g| format!("{} {}", if ru { "Автор:" } else { "by" }, g.creator)).unwrap_or_default()
    };
    let button = (d.show_button && s.place_id > 0)
        .then(|| (if ru { "Страница игры" } else { "Game page" }.to_string(), format!("https://www.roblox.com/games/{}", s.place_id)));
    discord::set(
        &d.app_id,
        Some(discord::Presence {
            details: name.clone(),
            state,
            start: (s.since > 0).then_some(s.since as i64),
            large_image: s.game.as_ref().map(|g| g.icon.clone()).unwrap_or_default(),
            large_text: name,
            button,
        }),
    );
}

fn finish_session(app: &AppHandle) {
    let hub = app.state::<ActivityHub>();
    let ended = hub.session.lock().map(|s| s.clone()).unwrap_or_default();
    if ended.status == "playing" {
        crate::replay::segment(&ended, now());
    }
    // sessions shorter than 10 s are replays of an old log or failed joins
    if ended.place_id > 0 && ended.since > 0 && now().saturating_sub(ended.since) >= 10 {
        let g = ended.game.clone().unwrap_or_default();
        let mut h = history();
        h.insert(
            0,
            HistoryEntry {
                place_id: ended.place_id,
                universe_id: ended.universe_id.max(g.universe_id),
                root_place_id: g.root_place_id,
                name: g.name,
                creator: g.creator,
                icon: g.icon,
                job_id: ended.job_id.clone(),
                server_ip: ended.server_ip.clone(),
                location: ended.location.clone(),
                private_server: ended.private_server,
                start: ended.since,
                end: now(),
            },
        );
        if let Some(e) = h.first() {
            crate::hooks::session_ended(&e.name, if e.root_place_id > 0 { e.root_place_id } else { e.place_id }, &e.icon, (e.end - e.start) / 60, &e.location);
        }
        h.truncate(HISTORY_MAX);
        let _ = write_json(&history_path(), &h);
        let _ = app.emit("history", ());
        crate::jumplist::refresh(app);
    }
    update(app, |s| *s = Session { status: "idle".into(), ..Default::default() });
}

fn handle(app: &AppHandle, ev: Event) {
    match ev {
        Event::Joining { job, place, ip } => {
            app.state::<ActivityHub>().dropped.store(false, Ordering::SeqCst);
            update(app, |s| {
                *s = Session { status: "joining".into(), place_id: place, job_id: job, server_ip: ip, ..Default::default() };
            });
            let app2 = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(info) = games::game_info(place).await {
                    update(&app2, |s| {
                        if s.place_id == place {
                            s.universe_id = info.universe_id;
                            s.game = Some(info);
                        }
                    });
                }
            });
        }
        Event::Server(ip) => update(app, |s| s.server_ip = ip),
        Event::Universe { id, private } => update(app, |s| {
            s.universe_id = id;
            s.private_server = private;
        }),
        Event::Joined => {
            let ip = app.state::<ActivityHub>().session.lock().map(|s| s.server_ip.clone()).unwrap_or_default();
            // someone from the block list may be on this server: a pop-up says so
            if let Ok(s) = app.state::<ActivityHub>().session.lock() {
                if !s.private_server {
                    crate::blocked::check_joined(app, s.place_id, s.job_id.clone());
                }
            }
            update(app, |s| {
                s.status = "playing".into();
                s.since = now();
            });
            if !ip.is_empty() {
                let app2 = app.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(loc) = locate(&ip).await {
                        update(&app2, |s| {
                            if s.server_ip == ip {
                                s.location = loc;
                            }
                        });
                    }
                });
            }
        }
        // 1: kicked for being idle, 277: the connection was lost (as Fishstrap and Froststrap read them)
        Event::Disconnect(code) => {
            crate::replay::mark("disconnect", code);
            if code == 1 || code == 277 {
                app.state::<ActivityHub>().dropped.store(true, Ordering::SeqCst);
            }
        }
        Event::Left => {
            let s = app.state::<ActivityHub>().session();
            let dropped = app.state::<ActivityHub>().dropped.swap(false, Ordering::SeqCst);
            finish_session(app);
            if dropped && !s.private_server && !s.job_id.is_empty() && app.state::<crate::settings::SettingsStore>().get().auto_rejoin {
                rejoin(app, s.place_id, s.job_id);
            }
        }
    }
}

/// Auto-rejoin: back to the same server a few seconds after the drop (a full one → any server).
fn rejoin(app: &AppHandle, place: u64, job: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
        crate::replay::mark("rejoin", 0);
        let ru = app.state::<crate::settings::SettingsStore>().get().is_ru();
        crate::notify::info(&app, if ru { "Связь с сервером потеряна — перезаход" } else { "Lost the server — rejoining" }.to_string());
        if app.state::<crate::settings::SettingsStore>().get().multi_instance && procs::roblox_running() {
            let _ = tauri::async_runtime::spawn_blocking(|| crate::tray::close_roblox_now()).await;
        }
        crate::launch::start(&app, Some(crate::launch::deep_link(place, Some(&job), None)), true);
    });
}

/// Follows the log while Roblox runs (one thread at a time). `since`: unix seconds of the launch.
pub fn start(app: &AppHandle, since: u64) {
    let hub = app.state::<ActivityHub>();
    if hub.running.swap(true, Ordering::SeqCst) {
        return;
    }
    crate::replay::begin(app);
    let app = app.clone();
    std::thread::spawn(move || {
        let mut current: Option<(PathBuf, u64)> = None;
        let mut idle_ticks = 0u32;
        let mut checks = 0u32;
        crate::tune::roblox_started(&app);
        let mut last_trim = std::time::Instant::now();
        loop {
            // every few seconds: is Roblox still there, is there a newer log (a new launch)?
            if checks % 5 == 0 {
                if !procs::roblox_running() {
                    break;
                }
                crate::tune::tick(&app, &mut last_trim);
                if let Some(newest) = latest_log(since) {
                    if current.as_ref().map(|(p, _)| p != &newest).unwrap_or(true) {
                        if current.is_some() {
                            finish_session(&app);
                        }
                        current = Some((newest, 0));
                    }
                }
            }
            checks = checks.wrapping_add(1);
            let mut read_any = false;
            if let Some((path, pos)) = current.as_mut() {
                if let Ok(mut f) = std::fs::File::open(&*path) {
                    let len = f.metadata().map(|m| m.len()).unwrap_or(0);
                    if len < *pos {
                        *pos = 0;
                    }
                    if f.seek(SeekFrom::Start(*pos)).is_ok() {
                        let mut reader = BufReader::new(f);
                        let mut buf = Vec::new();
                        // whole lines only: a half-written last line waits for the next round
                        while let Ok(n) = reader.read_until(b'\n', &mut buf) {
                            if n == 0 || !buf.ends_with(b"\n") {
                                break;
                            }
                            *pos += n as u64;
                            read_any = true;
                            if let Some(ev) = parse_line(&String::from_utf8_lossy(&buf)) {
                                handle(&app, ev);
                            }
                            buf.clear();
                        }
                    }
                }
            }
            idle_ticks = if read_any { 0 } else { idle_ticks + 1 };
            std::thread::sleep(Duration::from_millis(if idle_ticks > 3 { 1000 } else { 250 }));
        }
        finish_session(&app);
        crate::replay::end(&app);
        crate::tune::roblox_stopped();
        app.state::<ActivityHub>().running.store(false, Ordering::SeqCst);
        // mod picks changed while Roblox was open: put them in place now
        crate::mods::refresh(&app.state::<crate::settings::SettingsStore>().get());
        crate::site::profile_after_session(app.state::<crate::settings::SettingsStore>().get());
    });
}

#[tauri::command]
pub fn activity_state(hub: tauri::State<'_, ActivityHub>) -> Session {
    let s = hub.session.lock().map(|s| s.clone()).unwrap_or_default();
    if s.status.is_empty() {
        Session { status: "idle".into(), ..s }
    } else {
        s
    }
}

#[tauri::command]
pub fn activity_history() -> Vec<HistoryEntry> {
    history()
}

#[tauri::command]
pub fn activity_clear_history() -> Res<()> {
    write_json(&history_path(), &Vec::<HistoryEntry>::new())
}

/// Re-sends the status after the Discord settings change.
#[tauri::command]
pub fn discord_refresh(app: AppHandle) {
    let s = app.state::<ActivityHub>().session.lock().map(|s| s.clone()).unwrap_or_default();
    push_discord(&app, &s);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_log_lines() {
        let j = "2025-10-30T15:24:05.123Z,5.1,1a2b,6 [FLog::Output] ! Joining game '0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b' place 1818 at 10.1.2.3";
        assert_eq!(parse_line(j), Some(Event::Joining { job: "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b".into(), place: 1818, ip: "10.1.2.3".into() }));
        let u = "2025-10-30T15:24:06Z,6,1a2b,6 [FLog::Network] UDMUX Address = 128.116.1.2, Port = 55555 | RCC Server Address = 10.1.2.3, Port = 1234";
        assert_eq!(parse_line(u), Some(Event::Server("128.116.1.2".into())));
        assert_eq!(parse_line("x [FLog::Network] Replicator created: 1"), Some(Event::Joined));
        let l = "x [FLog::GameJoinLoadTime] Report game_join_loadtime: placeid:1818, visitid:0, publicIP:1, universeid:13058, userid:1, referral_page:RequestPrivateGame, x";
        assert_eq!(parse_line(l), Some(Event::Universe { id: 13058, private: true }));
        assert_eq!(parse_line("x [FLog::Network] Time to disconnect replication data: 0"), Some(Event::Left));
        assert_eq!(parse_line("x [FLog::Network] Sending disconnect with reason: 277"), Some(Event::Disconnect(277)));
        assert_eq!(parse_line("nothing here"), None);
    }
}
