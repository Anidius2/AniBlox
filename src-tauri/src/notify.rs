//! AniBlox's own pop-ups: "a friend started playing". A background check asks Roblox every
//! 15 seconds which friends are in a game (the same thing the friends list on roblox.com shows,
//! so only friends whose privacy settings allow it), and a small window in AniBlox's style slides
//! in at the bottom right corner of the screen.

use crate::servers::FriendInGame;
use crate::settings::SettingsStore;
use crate::util::Res;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

/// how often friends are checked — the same rhythm as the cloud (0, 15, 30, 45 s of every minute),
/// so the pop-up here and the Discord card come at the same moment
const EVERY_MS: u64 = 15_000;

/// Sleeps until the next 15-second mark of the clock (plus a moment: the cloud's run starts a
/// little after the minute too).
fn sleep_to_next_mark() {
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
    let wait = EVERY_MS - now % EVERY_MS + 1_500;
    std::thread::sleep(Duration::from_millis(wait));
}
const WIDTH: f64 = 372.0;
const HEIGHT: f64 = 124.0;
const MARGIN: f64 = 14.0;

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    /// a friend started playing...
    pub friend: Option<FriendInGame>,
    /// ...or a short message from AniBlox (hotkeys)
    pub text: Option<String>,
    /// the friend's server can be joined (their privacy allows following them)
    pub joinable: bool,
    /// it's one of my own accounts, playing on another device
    pub own: bool,
    /// a new AniBlox is out
    pub update: Option<crate::system::AppUpdate>,
    /// a wishlist item: what happened, its picture, its page
    pub wish: Option<WishNote>,
    /// Roblox crashed: the game and server it was on, to rejoin
    pub crash: Option<CrashNote>,
    /// a favourite game got an update
    pub game: Option<GameNote>,
    /// new mods in the site's catalog (only kept in the bell, no pop-up)
    pub mods: Option<ModsNote>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ModsNote {
    /// the first new mod, to open in the catalog
    pub id: String,
    pub names: Vec<String>,
    pub count: usize,
    pub icon: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct GameNote {
    pub place_id: u64,
    pub name: String,
    pub icon: String,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CrashNote {
    pub place_id: u64,
    pub job_id: String,
    pub name: String,
    pub icon: String,
    /// the exit code, for the curious (hex)
    pub code: String,
}

/// One entry of the notification centre (the bell): every pop-up, kept even when pop-ups are off.
#[derive(Serialize, serde::Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Logged {
    pub id: u64,
    pub at: u64,
    pub read: bool,
    pub note: serde_json::Value,
}

const LOG_KEEP: usize = 80;
static LOG: Mutex<Option<Vec<Logged>>> = Mutex::new(None);

fn log_path() -> std::path::PathBuf {
    crate::util::data_dir().join("notes.json")
}

fn with_log<T>(f: impl FnOnce(&mut Vec<Logged>) -> T) -> T {
    let mut g = LOG.lock().unwrap_or_else(|e| e.into_inner());
    let list = g.get_or_insert_with(|| std::fs::read(log_path()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default());
    f(list)
}

fn save_log(list: &[Logged]) {
    let _ = crate::util::write_json(&log_path(), &list);
}

/// Keeps a note for the bell and tells the launcher window.
fn remember(app: &AppHandle, n: &Note) {
    let Ok(note) = serde_json::to_value(n) else { return };
    with_log(|list| {
        let id = list.iter().map(|x| x.id).max().unwrap_or(0) + 1;
        let at = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        list.insert(0, Logged { id, at, read: false, note });
        list.truncate(LOG_KEEP);
        save_log(list);
    });
    let _ = app.emit("notes", ());
}

#[tauri::command]
pub fn notes_list() -> Vec<Logged> {
    with_log(|l| l.clone())
}

/// The bell was opened: everything in it is seen.
#[tauri::command]
pub fn notes_seen() {
    with_log(|l| {
        if l.iter().any(|x| !x.read) {
            l.iter_mut().for_each(|x| x.read = true);
            save_log(l);
        }
    });
}

#[tauri::command]
pub fn notes_clear() {
    with_log(|l| {
        l.clear();
        save_log(l);
    });
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WishNote {
    pub text: String,
    pub icon: String,
    pub url: String,
}

#[derive(Default)]
pub struct NotifyHub {
    queue: Mutex<VecDeque<Note>>,
    /// the friend from the latest pop-up (hotkey "join the friend")
    last: Mutex<Option<FriendInGame>>,
}

impl NotifyHub {
    /// The friend from the latest pop-up whose server can be joined.
    pub fn last_friend(&self) -> Option<FriendInGame> {
        self.last.lock().ok().and_then(|l| l.clone())
    }

    fn push(&self, n: Note) {
        if let (Some(f), true) = (&n.friend, n.joinable) {
            if let Ok(mut l) = self.last.lock() {
                *l = Some(f.clone());
            }
        }
        if let Ok(mut q) = self.queue.lock() {
            // one card per friend: a newer game replaces the older card
            let id = n.friend.as_ref().map(|f| f.id);
            q.retain(|x| id.is_none() || x.friend.as_ref().map(|f| f.id) != id);
            q.push_back(n);
            while q.len() > 5 {
                q.pop_front();
            }
        }
    }
}

/// Starts the background check. It sleeps while notifications are off or nobody is signed in.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        // friend -> game they were in at the previous check
        let mut seen: HashMap<u64, u64> = HashMap::new();
        let mut account: Option<u64> = None;
        let mut first = true;
        std::thread::sleep(Duration::from_secs(8));
        loop {
            let popups = app.state::<SettingsStore>().get().notify.friends;
            // the check also runs for Discord, even with pop-ups off
            let on = popups || crate::hooks::wants_friends();
            let me = crate::auth::accounts().active.map(|a| a.id);
            if !on || me.is_none() {
                seen.clear();
                first = true;
            } else {
                if me != account {
                    // another account has other friends: start over without a burst of pop-ups
                    seen.clear();
                    first = true;
                    account = me;
                }
                if let Ok(list) = tauri::async_runtime::block_on(crate::servers::friends_in_game()) {
                    let my_job = app.state::<crate::activity::ActivityHub>().session().job_id;
                    // my own accounts: announced only when they play somewhere else (another device)
                    let mine: Vec<u64> = crate::auth::accounts().list.iter().map(|a| a.id).collect();
                    let mut now = HashMap::new();
                    let mut fresh = Vec::new();
                    for f in list {
                        let game = if f.root_place_id > 0 { f.root_place_id } else { f.place_id };
                        now.insert(f.id, game);
                        // new in a game, or moved to another game; not when they're on my own server
                        let moved = seen.get(&f.id) != Some(&game);
                        let with_me = !f.job_id.is_empty() && f.job_id == my_job;
                        let own = mine.contains(&f.id);
                        if !first && moved && !with_me && game > 0 && !(own && crate::launch::plays_here(f.id)) {
                            let joinable = !f.job_id.is_empty() && f.place_id > 0;
                            if !own {
                                crate::hooks::friend_playing(&f);
                            }
                            let n = Note { friend: Some(f), text: None, joinable, own, update: None, wish: None, crash: None, game: None, mods: None };
                            remember(&app, &n);
                            fresh.push(n);
                        }
                    }
                    seen = now;
                    first = false;
                    if popups && !fresh.is_empty() {
                        let hub = app.state::<NotifyHub>();
                        for n in fresh {
                            hub.push(n);
                        }
                        show(&app);
                    }
                }
            }
            sleep_to_next_mark();
        }
    });
}

/// A short message in the pop-up corner (hotkey feedback). Call off the main thread.
pub fn info(app: &AppHandle, text: String) {
    app.state::<NotifyHub>().push(Note { friend: None, text: Some(text), joinable: false, own: false, update: None, wish: None, crash: None, game: None, mods: None });
    show(app);
}

/// A wishlist item went on sale / got cheaper (from the wishlist check, off the main thread).
pub fn wish(app: &AppHandle, text: String, icon: String, url: String) {
    let n = Note { friend: None, text: None, joinable: false, own: false, update: None, wish: Some(WishNote { text, icon, url }), crash: None, game: None, mods: None };
    remember(app, &n);
    app.state::<NotifyHub>().push(n);
    show(app);
}

/// "A new AniBlox is out" pop-up (from the start-up check, off the main thread).
pub fn update_available(app: &AppHandle, u: crate::system::AppUpdate) {
    let n = Note { friend: None, text: None, joinable: false, own: false, update: Some(u), wish: None, crash: None, game: None, mods: None };
    remember(app, &n);
    app.state::<NotifyHub>().push(n);
    show(app);
}

/// A favourite game was updated (from the game update check, off the main thread).
pub fn game_updated(app: &AppHandle, g: GameNote) {
    let n = Note { friend: None, text: None, joinable: false, own: false, update: None, wish: None, crash: None, game: Some(g), mods: None };
    remember(app, &n);
    if app.state::<SettingsStore>().get().notify.game_updates {
        app.state::<NotifyHub>().push(n);
        show(app);
    }
}

/// New mods in the catalog: a quiet line in the bell, no pop-up.
pub fn new_mods(app: &AppHandle, m: ModsNote) {
    let n = Note { friend: None, text: None, joinable: false, own: false, update: None, wish: None, crash: None, game: None, mods: Some(m) };
    remember(app, &n);
}

/// Roblox ended with an error (from the launch watcher, off the main thread): "rejoin" pop-up.
pub fn crash(app: &AppHandle, code: u32) {
    // the game it was in: the session if still known, else the game that just went into the history
    let s = app.state::<crate::activity::ActivityHub>().session();
    let (place_id, job_id, name, icon) = if s.place_id > 0 {
        (s.place_id, s.job_id.clone(), s.game.as_ref().map(|g| g.name.clone()).unwrap_or_default(), s.game.as_ref().map(|g| g.icon.clone()).unwrap_or_default())
    } else {
        // only a game that ended just now (the crash itself closed it); on Roblox's home screen
        // there is no game, and an older one from the history must not be offered to rejoin
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        match crate::activity::history().into_iter().next() {
            Some(h) if now.saturating_sub(h.end) <= 20 => (h.place_id, h.job_id, h.name, h.icon),
            _ => (0, String::new(), String::new(), String::new()),
        }
    };
    let n = Note { friend: None, text: None, joinable: false, own: false, update: None, wish: None, crash: Some(CrashNote { place_id, job_id, name, icon, code: format!("{code:#x}") }), game: None, mods: None };
    remember(app, &n);
    app.state::<NotifyHub>().push(n);
    show(app);
}

/// Opens the pop-up window, or tells the open one that more cards are waiting.
fn show(app: &AppHandle) {
    // two cards at the same moment must not both try to open the window
    static OPENING: Mutex<()> = Mutex::new(());
    let _guard = OPENING.lock();
    // a game in front: over the game, where the overlay's settings put it
    if app.get_webview_window("notify").is_none() && crate::overlay::show_note(app) {
        return;
    }
    if app.get_webview_window("notify").is_some() {
        let _ = app.emit_to("notify", "notify:more", ());
        return;
    }
    // never call this on the main thread: building a window there deadlocks on Windows
    {
        // on a big screen the pop-up grows like the launcher does
        let g = crate::ui::grow(app);
        let (x, y) = corner(app, g);
        let built = WebviewWindowBuilder::new(app, "notify", WebviewUrl::App("index.html#notify".into()))
            .title("AniBlox")
            .inner_size(WIDTH * g, HEIGHT * g)
            .position(x, y)
            .decorations(false)
            .transparent(true)
            .background_color(tauri::window::Color(0, 0, 0, 0))
            .shadow(false)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .focused(false)
            .build();
        match built {
            Ok(w) => {
                let _ = w.set_zoom(g);
                round_corners(&w);
            }
            Err(e) => crate::util::log(format!("notify window: {e}")),
        }
    }
}

/// Windows 11 rounds the window itself, so the corners stay round even where transparency
/// isn't available. Earlier Windows versions ignore the request.
pub fn round_corners(w: &tauri::WebviewWindow) {
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND};
        let pref = DWMWCP_ROUND;
        unsafe {
            let _ = DwmSetWindowAttribute(
                windows::Win32::Foundation::HWND(hwnd.0),
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &pref as *const _ as *const core::ffi::c_void,
                std::mem::size_of_val(&pref) as u32,
            );
        }
    }
    #[cfg(not(windows))]
    let _ = w;
}

/// Bottom right corner of the main screen, above the taskbar (logical pixels).
fn corner(app: &AppHandle, g: f64) -> (f64, f64) {
    let Ok(Some(m)) = app.primary_monitor() else { return (40.0, 40.0) };
    let s = m.scale_factor();
    let wa = m.work_area();
    let x = (wa.position.x as f64 + wa.size.width as f64) / s - (WIDTH + MARGIN) * g;
    let y = (wa.position.y as f64 + wa.size.height as f64) / s - (HEIGHT + MARGIN) * g;
    (x, y)
}

/// The next card for the pop-up window; None when the queue is empty (the window then closes).
#[tauri::command]
pub fn notify_next(hub: tauri::State<'_, NotifyHub>) -> Option<Note> {
    hub.queue.lock().ok().and_then(|mut q| q.pop_front())
}

/// Joins the friend's server from a pop-up. (async: it opens the loading window)
#[tauri::command]
pub async fn notify_join(app: AppHandle, place_id: u64, job_id: String) -> Res<()> {
    if place_id == 0 {
        return Err("Не удалось определить игру".into());
    }
    let job = (!job_id.is_empty()).then_some(job_id);
    crate::launch::start(&app, Some(crate::launch::deep_link(place_id, job.as_deref(), None)), true);
    Ok(())
}

/// A sample pop-up (settings → notifications), so the look and the sound can be checked.
// async: commands that open windows must not run on the main thread
#[tauri::command]
pub async fn notify_test(app: AppHandle) -> Res<()> {
    let hub = app.state::<NotifyHub>();
    let ru = app.state::<SettingsStore>().get().is_ru();
    hub.push(Note {
        text: None,
        friend: Some(FriendInGame {
            id: 0,
            name: "Builderman".into(),
            display_name: if ru { "Друг" } else { "Friend" }.into(),
            avatar: String::new(),
            place_id: 0,
            root_place_id: 0,
            job_id: String::new(),
            game: if ru { "Пример игры" } else { "Sample game" }.into(),
        }),
        joinable: false,
        own: false,
        update: None,
        wish: None,
        crash: None,
        game: None,
        mods: None,
    });
    show(&app);
    Ok(())
}
