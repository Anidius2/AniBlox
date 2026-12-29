//! Starting Roblox: update if needed → write Fast Flags → (mods: next stage) → start
//! RobloxPlayerBeta.exe with the link → wait for its window. Progress goes to every window as
//! the "launch" event; the small loading window (label "splash") shows it in the chosen theme.
//! After the start AniBlox stays in the tray while Roblox runs and quits when it closes.

use crate::games::{self, GameInfo};
use crate::settings::SettingsStore;
use crate::util::{Ctx, Res};
use crate::{deploy, fflags, procs, ui};
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct LaunchState {
    /// idle | check | download | extract | flags | mods | start | done | error
    pub phase: String,
    pub progress: Option<f64>,
    pub game: Option<GameInfo>,
    pub error: Option<String>,
    /// started from a website link (true) or from the launcher (false)
    pub from_link: bool,
}

#[derive(Default)]
pub struct LaunchHub {
    state: Mutex<LaunchState>,
    busy: AtomicBool,
    watching: AtomicBool,
    /// "Cancel" was pressed: the launch stops at the next step
    cancel: AtomicBool,
    /// the Roblox this launch started, while its game window isn't up yet (0: none)
    pid: std::sync::atomic::AtomicU32,
}

/// What a cancelled launch ends with (not shown as an error).
const CANCELLED: &str = "cancelled";

impl LaunchHub {
    pub fn snapshot(&self) -> LaunchState {
        self.state.lock().map(|s| s.clone()).unwrap_or_default()
    }

    fn update(&self, app: &AppHandle, f: impl FnOnce(&mut LaunchState)) {
        let snap = {
            let Ok(mut s) = self.state.lock() else { return };
            f(&mut s);
            s.clone()
        };
        taskbar(app, &snap);
        let _ = app.emit("launch", snap);
    }

    /// The process must stay alive: a launch is running or Roblox is being watched.
    pub fn keep_alive(&self) -> bool {
        self.busy.load(Ordering::SeqCst) || self.watching.load(Ordering::SeqCst)
    }
}

/// The launch on the taskbar icon too (like a download in Chrome): a filling bar while Roblox
/// downloads, a moving one while it's busy otherwise, red on an error, gone when it's done.
fn taskbar(app: &AppHandle, s: &LaunchState) {
    use tauri::window::{ProgressBarState, ProgressBarStatus};
    let (status, progress) = match (s.phase.as_str(), s.progress) {
        ("error", _) => (ProgressBarStatus::Error, Some(100)),
        ("done" | "idle", _) => (ProgressBarStatus::None, None),
        (_, Some(p)) => (ProgressBarStatus::Normal, Some((p.clamp(0.0, 1.0) * 100.0) as u64)),
        _ => (ProgressBarStatus::Indeterminate, None),
    };
    for label in ["splash", "main"] {
        if let Some(w) = app.get_webview_window(label) {
            let _ = w.set_progress_bar(ProgressBarState { status: Some(status), progress });
        }
    }
}

/// Starts a launch unless one is already running. `link` = roblox:// or roblox-player: link,
/// `None` = just open the Roblox app.
pub fn start(app: &AppHandle, link: Option<String>, splash: bool) {
    let hub = app.state::<LaunchHub>();
    if hub.busy.swap(true, Ordering::SeqCst) {
        ui::focus(app, "splash");
        return;
    }
    let from_link = link.is_some();
    hub.cancel.store(false, Ordering::SeqCst);
    hub.pid.store(0, Ordering::SeqCst);
    hub.update(app, |s| *s = LaunchState { phase: "check".into(), from_link, ..Default::default() });
    if splash {
        ui::open_splash(app, false);
    }
    let app = app.clone();
    let launched_at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    tauri::async_runtime::spawn(async move {
        let result = run(&app, link).await;
        let hub = app.state::<LaunchHub>();
        match result {
            Ok(()) => {
                hub.update(&app, |s| {
                    s.phase = "done".into();
                    s.progress = Some(1.0);
                });
                tokio::time::sleep(Duration::from_millis(900)).await;
                ui::close(&app, "splash");
                watch(&app, launched_at);
            }
            Err(e) if e == CANCELLED => {
                crate::util::log("launch: cancelled");
                hub.update(&app, |s| {
                    *s = LaunchState { phase: "cancelled".into(), ..Default::default() };
                });
                ui::close(&app, "splash");
                if let Some(w) = app.get_webview_window("main") {
                    ui::rest(&w, false);
                    let _ = w.show();
                }
            }
            Err(e) => {
                hub.update(&app, |s| {
                    s.phase = "error".into();
                    s.error = Some(e);
                });
                // the launcher stepped aside for the game: with no game it comes back
                if let Some(w) = app.get_webview_window("main") {
                    ui::rest(&w, false);
                    let _ = w.show();
                }
            }
        }
        hub.busy.store(false, Ordering::SeqCst);
        ui::exit_if_idle(&app);
    });
}

async fn run(app: &AppHandle, link: Option<String>) -> Res<()> {
    let hub = app.state::<LaunchHub>();
    let settings = app.state::<SettingsStore>().get();

    if settings.handle_links && crate::util::real_install() && !crate::protocol::is_registered() {
        // the stock installer takes the links back after its updates
        let _ = crate::protocol::register();
    }

    // which game: for the loading window, and for a game that has its own flag profile
    let place = link.as_deref().and_then(games::place_from_link);
    let universe = match place {
        Some(place) if fflags::has_game_profiles() => {
            let info = games::game_info(place).await.ok();
            let universe = info.as_ref().map(|i| i.universe_id);
            if let Some(info) = info {
                hub.update(app, |s| s.game = Some(info));
            }
            universe
        }
        Some(place) => {
            let app2 = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Ok(info) = games::game_info(place).await {
                    app2.state::<LaunchHub>().update(&app2, |s| s.game = Some(info));
                }
            });
            None
        }
        None => None,
    };

    let report = |phase: &str, p: Option<f64>| {
        hub.update(app, |s| {
            s.phase = phase.to_string();
            s.progress = p;
        })
    };
    // a download can take minutes: "Cancel" stops it right away (the half-downloaded package is
    // fetched again next time; an install only counts once it's complete)
    let dir = tokio::select! {
        d = deploy::ensure(&settings, false, &report) => d?,
        _ = cancelled(app) => return Err(CANCELLED.into()),
    };
    stop_if_cancelled(app)?;

    report("flags", None);
    fflags::apply(&dir, universe)?;

    // files of a running Roblox may be in use: mods are applied when no Roblox is open.
    // A Roblox with no game window (left in the tray) is closed first: the new game would
    // start inside it, with the files it loaded before.
    if procs::roblox_running() && !procs::roblox_playing() {
        let _ = tokio::task::spawn_blocking(crate::tray::close_roblox_now).await;
    }
    if !procs::roblox_running() {
        // the colour theme follows Roblox updates: made again for a new version
        if settings.mods.theme.on {
            report("theme", None);
            let a = app.clone();
            let progress = std::sync::Arc::new(move |f: f64| a.state::<LaunchHub>().update(&a, |s| s.progress = Some(f)));
            if let Err(e) = crate::theme::ensure(&settings, progress).await {
                crate::util::log(format!("theme: {e}"));
                crate::notify::info(app, e);
            }
        }
        stop_if_cancelled(app)?;
        report("mods", None);
        let guid = deploy::installed().version_guid;
        crate::mods::apply(&dir, &guid, &settings.mods)?;
    } else if crate::mods::pending(&dir, &settings.mods) {
        crate::notify::info(app, if settings.is_ru() { "Изменения модов применятся после закрытия Roblox".to_string() } else { "Mod changes apply once Roblox is closed".to_string() });
    }

    if settings.multi_instance && !crate::multi::is_held() && !procs::roblox_running() {
        let _ = crate::multi::hold();
    }

    // an outfit bound to this game goes on before it starts
    if let Some(place) = place.filter(|p| crate::avatar::has_outfit_for(*p)) {
        report("avatar", None);
        crate::avatar::dress_for(place).await;
    }

    stop_if_cancelled(app)?;
    report("start", None);
    let link = as_account(link).await;
    stop_if_cancelled(app)?;
    let exe = dir.join(deploy::EXE);
    let mut cmd = std::process::Command::new(&exe);
    match &link {
        Some(l) => cmd.arg(l),
        None => cmd.arg("--app"),
    };
    cmd.current_dir(&dir);
    // the handle is dropped right away: Hyperion trips on handles held for long
    let pid = spawn_detached(cmd)?;
    hub.pid.store(pid, Ordering::SeqCst);
    procs::allow_foreground(pid);
    // Roblox opens its game window only after loading (sound can start before); when it was
    // started from the tray, a pop-up or a hotkey, Windows would put that window behind the
    // others. Watch for the game window and bring it forward the moment it appears.
    // Until then Roblox's own sound is muted in the Windows mixer, so the game is heard only
    // once it can be seen; it is always unmuted again (window shown, timeout or Roblox gone).
    std::thread::spawn(move || {
        let since = Instant::now();
        let mut muted = false;
        while since.elapsed() < Duration::from_secs(120) && procs::roblox_pids().contains(&pid) {
            if procs::has_game_window(pid) {
                procs::bring_to_front(pid);
                if muted {
                    // a moment for the window to actually be drawn before the sound comes in
                    std::thread::sleep(Duration::from_millis(250));
                    crate::shell::set_mute_for(pid, false);
                }
                std::thread::sleep(Duration::from_millis(500));
                procs::bring_to_front(pid);
                return;
            }
            if crate::shell::set_mute_for(pid, true) > 0 {
                muted = true;
            }
            std::thread::sleep(Duration::from_millis(60));
        }
        if muted {
            crate::shell::set_mute_for(pid, false);
        }
    });

    let started = Instant::now();
    // the loading window stays until the game window itself is on screen, so there's never a
    // moment of sound with nothing to see
    while started.elapsed() < Duration::from_secs(90) {
        tokio::time::sleep(Duration::from_millis(250)).await;
        if hub.cancel.load(Ordering::SeqCst) {
            // the Roblox this launch started is closed (its window isn't up yet)
            let _ = tokio::task::spawn_blocking(move || procs::end(pid)).await;
            return Err(CANCELLED.into());
        }
        // the game window is up, or the process handed the link to an already open Roblox and left
        if procs::has_game_window(pid) {
            hub.pid.store(0, Ordering::SeqCst);
            return Ok(());
        }
        if !procs::roblox_pids().contains(&pid) {
            hub.pid.store(0, Ordering::SeqCst);
            return Ok(());
        }
    }
    hub.pid.store(0, Ordering::SeqCst);
    Ok(())
}

fn stop_if_cancelled(app: &AppHandle) -> Res<()> {
    if app.state::<LaunchHub>().cancel.load(Ordering::SeqCst) {
        return Err(CANCELLED.into());
    }
    Ok(())
}

/// Resolves when "Cancel" is pressed.
async fn cancelled(app: &AppHandle) {
    while !app.state::<LaunchHub>().cancel.load(Ordering::SeqCst) {
        tokio::time::sleep(Duration::from_millis(120)).await;
    }
}

/// "Cancel" in the loading window or the launcher: the launch stops; a Roblox it already
/// started is closed if its game window isn't up yet (a game already on screen is left alone).
#[tauri::command]
pub fn launch_cancel(hub: tauri::State<'_, LaunchHub>) {
    if hub.busy.load(Ordering::SeqCst) {
        hub.cancel.store(true, Ordering::SeqCst);
    }
}

/// Starts Roblox outside AniBlox's job object, so closing or restarting AniBlox (or its
/// "test run" console) never takes the game down with it.
fn spawn_detached(mut cmd: std::process::Command) -> Res<u32> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        cmd.creation_flags(CREATE_BREAKAWAY_FROM_JOB | CREATE_NEW_PROCESS_GROUP);
        if let Ok(child) = cmd.spawn() {
            return Ok(child.id());
        }
        // the job doesn't allow breaking away: start normally
        cmd.creation_flags(CREATE_NEW_PROCESS_GROUP);
    }
    Ok(cmd.spawn().ctx("Не удалось запустить Roblox")?.id())
}

/// Keeps AniBlox in the tray while any Roblox runs, then lets it quit.
fn watch(app: &AppHandle, since: u64) {
    crate::activity::start(app, since);
    let hub = app.state::<LaunchHub>();
    if hub.watching.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        // give Roblox a moment to appear in the process list
        std::thread::sleep(Duration::from_secs(3));
        // Roblox hides in the tray when its window is closed; then it still holds its settings
        // (fullscreen, graphics…) and looks "running". Closed should mean closed.
        let mut seen: std::collections::HashMap<u32, (bool, u32)> = Default::default(); // pid → (had a window, checks without one)
        // a handle on every Roblox, to tell a crash (an error exit code) from leaving the game
        let mut handles: std::collections::HashMap<u32, procs::Watched> = Default::default();
        let started = std::time::Instant::now();
        let check_crashes = |handles: &mut std::collections::HashMap<u32, procs::Watched>, alive: &[u32]| {
            let gone: Vec<u32> = handles.keys().copied().filter(|p| !alive.contains(p)).collect();
            for pid in gone {
                if let Some(h) = handles.remove(&pid) {
                    if let Some(code) = h.exit_code() {
                        if code != 0 && !procs::ended_by_us(pid) {
                            crate::util::log(format!("Roblox {pid} ended with code {code:#x}: a crash"));
                            crate::notify::crash(&app, code);
                            crate::replay::mark("crash", code);
                        }
                    }
                }
            }
        };
        // a game window was seen during this watch: a game was played
        let mut played = false;
        // AniBlox's own Roblox folder (games start from there)
        let ours = crate::deploy::versions_dir(&app.state::<SettingsStore>().get()).to_string_lossy().to_lowercase();
        while procs::roblox_running() {
            let fully = app.state::<SettingsStore>().get().close_roblox_fully;
            let pids = procs::roblox_pids();
            seen.retain(|p, _| pids.contains(p));
            check_crashes(&mut handles, &pids);
            for pid in pids {
                if !handles.contains_key(&pid) {
                    if let Some(h) = procs::Watched::open(pid) {
                        handles.insert(pid, h);
                    }
                }
                let e = seen.entry(pid).or_insert((false, 0));
                if procs::has_game_window(pid) {
                    *e = (true, 0);
                    played = true;
                } else {
                    e.1 += 1;
                    // Roblox now ends the game's process and starts a new one in the tray from its
                    // own install (AppData\Local\Roblox), not from AniBlox's folder: after a game,
                    // such a process without a window is closed as fast as the old kind
                    let foreign = played && procs::exe_path(pid).map(|p| !p.to_string_lossy().to_lowercase().starts_with(&ours)).unwrap_or(false);
                    // and only one that isn't starting a game: a game launched past AniBlox (links
                    // not handled) carries a roblox-player: link or a join ticket; the tray one
                    // carries neither. Its command line unknown: only when AniBlox handles links
                    let foreign = foreign
                        && match procs::command_line(pid) {
                            Some(c) => {
                                let c = c.to_lowercase();
                                !(c.contains("roblox-player:") || c.contains("-t ") || c.contains("--authenticationticket") || c.contains("-j ") || c.contains("--joinscripturl"))
                            }
                            None => app.state::<SettingsStore>().get().handle_links,
                        };
                    // had a window and lost it (6 s), or never showed one long after the start
                    let tray = (e.0 && e.1 >= 2) || (foreign && e.1 >= 3) || (!e.0 && e.1 >= 20 && started.elapsed() > Duration::from_secs(60));
                    if fully && tray {
                        crate::util::log(format!("Roblox {pid} left in the tray: closing it"));
                        procs::end(pid);
                    }
                }
            }
            std::thread::sleep(Duration::from_secs(3));
        }
        check_crashes(&mut handles, &[]);
        let hub = app.state::<LaunchHub>();
        hub.watching.store(false, Ordering::SeqCst);
        hub.update(&app, |s| *s = LaunchState { phase: "idle".into(), ..Default::default() });
        ui::exit_if_idle(&app);
    });
}

/// Called once at startup: if Roblox is already running, watch it too.
pub fn watch_if_running(app: &AppHandle) {
    if procs::roblox_running() {
        watch(app, 0);
    }
}

#[tauri::command]
pub fn launch_state(hub: tauri::State<'_, LaunchHub>) -> LaunchState {
    hub.snapshot()
}

/// Play button: opens the Roblox app, or a game when a link or a place id is given.
/// Understands: a place id, roblox.com/games/… links (also with privateServerLinkCode),
/// share links roblox.com/share?code=…&type=Server (needs a signed-in account),
/// …?placeId=…&gameInstanceId=… server links and roblox:// links.
/// Async on purpose: it may open the loading window (sync commands deadlock on Windows).
#[tauri::command]
pub async fn launch_roblox(app: AppHandle, link: Option<String>) -> Res<()> {
    let link = match link.map(|l| l.trim().to_string()).filter(|l| !l.is_empty()) {
        Some(l) => Some(resolve_link(&l).await?),
        None => None,
    };
    // the loading window shows the launch; the launcher steps aside into the tray
    start(&app, link, true);
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
        ui::rest(&w, true);
    }
    Ok(())
}

pub fn deep_link(place: u64, job: Option<&str>, link_code: Option<&str>) -> String {
    let mut s = format!("roblox://experiences/start?placeId={place}");
    if let Some(j) = job.filter(|j| !j.is_empty()) {
        s.push_str(&format!("&gameInstanceId={j}"));
    }
    if let Some(c) = link_code.filter(|c| !c.is_empty()) {
        s.push_str(&format!("&linkCode={c}"));
    }
    s
}

fn query_param(url: &str, key: &str) -> Option<String> {
    let re = regex::Regex::new(&format!(r"(?i)[?&]{key}=([^&#]+)")).ok()?;
    Some(crate::util::percent_decode(re.captures(url)?.get(1)?.as_str()))
}

/// Turns whatever the player pasted into a link Roblox understands.
pub async fn resolve_link(input: &str) -> Res<String> {
    let l = input.trim();
    if !l.is_empty() && l.chars().all(|c| c.is_ascii_digit()) {
        return Ok(deep_link(l.parse().map_err(|_| "Слишком длинный номер")?, None, None));
    }
    if crate::protocol::is_link(l) {
        return Ok(l.to_string());
    }
    // new share links: the code has to be resolved by Roblox for a signed-in account
    if l.contains("roblox.com/share") {
        let code = query_param(l, "code").ok_or("В ссылке нет кода приглашения")?;
        let kind = query_param(l, "type").unwrap_or_else(|| "Server".into());
        if !crate::auth::is_signed_in() {
            return Err("Такие ссылки Roblox открывает только для аккаунта — войдите в AniBlox (кнопка «Войти» сверху)".into());
        }
        let v = crate::auth::post_json("https://apis.roblox.com/sharelinks/v1/resolve-link", &serde_json::json!({ "linkId": code, "linkType": kind }), &[]).await?;
        let ps = &v["privateServerInviteData"];
        if let (Some(place), Some(code)) = (ps["placeId"].as_u64(), ps["linkCode"].as_str()) {
            return Ok(deep_link(place, None, Some(code)));
        }
        if let Some(place) = v["experienceDetailsInviteData"]["placeId"].as_u64() {
            return Ok(deep_link(place, None, None));
        }
        let status = ps["status"].as_str().unwrap_or("");
        return Err(match status {
            "Expired" => "Ссылка на сервер устарела — попроси новую".into(),
            _ => "Roblox не принял эту ссылку (возможно, она устарела или сервер закрыт)".into(),
        });
    }
    let place = place_from_web_url(l).or_else(|| games::place_from_link(l));
    match place {
        Some(id) => {
            let code = query_param(l, "privateServerLinkCode");
            let job = query_param(l, "gameInstanceId");
            Ok(deep_link(id, job.as_deref(), code.as_deref()))
        }
        None => Err("Не понял ссылку. Подойдёт ссылка на игру, на приватный сервер или номер игры (Place ID).".into()),
    }
}

/// If an account is signed in in AniBlox, our own roblox:// links are turned into a
/// roblox-player: link with an authentication ticket, so the game starts as that account.
/// Website links already carry the website's own ticket and are left alone.
/// Accounts that play on this PC right now: AniBlox started Roblox with them. `None` inside
/// means a Roblox started with an account AniBlox doesn't know (a website ticket).
static LOCAL: std::sync::Mutex<Vec<Option<u64>>> = std::sync::Mutex::new(Vec::new());

fn mark_local(account: Option<u64>) {
    if let Ok(mut l) = LOCAL.lock() {
        if !crate::procs::roblox_running() {
            l.clear();
        }
        if !l.contains(&account) {
            l.push(account);
        }
    }
}

/// Whether `account` may be the one playing on this PC (then a pop-up about it is not news).
pub fn plays_here(account: u64) -> bool {
    if !crate::procs::roblox_running() {
        return false;
    }
    LOCAL.lock().map(|l| l.is_empty() || l.contains(&None) || l.contains(&Some(account))).unwrap_or(true)
}

async fn as_account(link: Option<String>) -> Option<String> {
    let out = as_account_inner(link).await;
    // a ticket made by AniBlox means the active account; anything else is unknown
    let ours = out.as_deref().map(|l| l.contains("+launchtime:") && crate::auth::is_signed_in()).unwrap_or(false);
    mark_local(if ours { crate::auth::accounts().active.map(|a| a.id) } else { None });
    out
}

async fn as_account_inner(link: Option<String>) -> Option<String> {
    if !crate::auth::is_signed_in() {
        return link;
    }
    let (place, job, code) = match &link {
        None => (None, None, None),
        Some(l) if l.to_ascii_lowercase().starts_with("roblox://experiences/start") => {
            (query_param(l, "placeId").and_then(|p| p.parse::<u64>().ok()), query_param(l, "gameInstanceId"), query_param(l, "linkCode"))
        }
        Some(_) => return link,
    };
    let ticket = match crate::auth::auth_ticket().await {
        Ok(t) => t,
        Err(e) => {
            crate::util::log(format!("ticket: {e}"));
            return link;
        }
    };
    let now_ms = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let tracker = 100_000_000_000u64 + (now_ms as u64 % 899_999_999_999);
    let tail = format!("+browsertrackerid:{tracker}+robloxLocale:en_us+gameLocale:en_us+channel:+LaunchExp:InApp");
    let Some(place) = place else {
        return Some(format!("roblox-player:1+launchmode:app+gameinfo:{ticket}+launchtime:{now_ms}{tail}"));
    };
    let request = match (&job, &code) {
        (Some(j), _) => format!("request=RequestGameJob&browserTrackerId={tracker}&placeId={place}&gameId={j}&isPlayTogetherGame=false"),
        (None, Some(c)) => format!("request=RequestPrivateGame&browserTrackerId={tracker}&placeId={place}&linkCode={c}"),
        _ => format!("request=RequestGame&browserTrackerId={tracker}&placeId={place}&isPlayTogetherGame=false"),
    };
    let launcher = percent_encode(&format!("https://www.roblox.com/Game/PlaceLauncher.ashx?{request}"));
    Some(format!("roblox-player:1+launchmode:play+gameinfo:{ticket}+launchtime:{now_ms}+placelauncherurl:{launcher}{tail}"))
}

fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

/// https://www.roblox.com/games/1818/Crossroads → 1818
fn place_from_web_url(url: &str) -> Option<u64> {
    let re = regex::Regex::new(r"roblox\.com/(?:[a-z-]+/)?games/(\d+)").ok()?;
    re.captures(url)?.get(1)?.as_str().parse().ok()
}

/// Installs or repairs Roblox from the settings page, reporting through the same event.
#[tauri::command]
pub async fn reinstall_roblox(app: AppHandle) -> Res<String> {
    let hub = app.state::<LaunchHub>();
    if hub.busy.swap(true, Ordering::SeqCst) {
        return Err("Roblox уже запускается".into());
    }
    if procs::roblox_running() {
        hub.busy.store(false, Ordering::SeqCst);
        return Err("Сначала закройте Roblox".into());
    }
    let settings = app.state::<SettingsStore>().get();
    let report = |phase: &str, p: Option<f64>| {
        hub.update(&app, |s| {
            s.phase = phase.to_string();
            s.progress = p;
        })
    };
    let result = deploy::ensure(&settings, true, &report).await;
    hub.busy.store(false, Ordering::SeqCst);
    hub.update(&app, |s| *s = LaunchState { phase: "idle".into(), ..Default::default() });
    result.map(|_| deploy::installed().version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn web_links() {
        assert_eq!(place_from_web_url("https://www.roblox.com/games/1818/Crossroads"), Some(1818));
        assert_eq!(place_from_web_url("https://www.roblox.com/ru/games/920587237"), Some(920587237));
        assert_eq!(place_from_web_url("https://example.com"), None);
    }

    #[test]
    fn private_links() {
        let l = tauri::async_runtime::block_on(resolve_link("https://www.roblox.com/games/920587237/Adopt-Me?privateServerLinkCode=12345678901234567890")).unwrap();
        assert_eq!(l, "roblox://experiences/start?placeId=920587237&linkCode=12345678901234567890");
        let j = tauri::async_runtime::block_on(resolve_link("https://www.roblox.com/games/start?placeId=1818&gameInstanceId=abc-def")).unwrap();
        assert_eq!(j, "roblox://experiences/start?placeId=1818&gameInstanceId=abc-def");
        assert_eq!(percent_encode("a b/?="), "a%20b%2F%3F%3D");
    }
}
