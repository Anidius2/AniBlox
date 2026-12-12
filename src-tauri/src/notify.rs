//! AniBlox's own pop-ups: "a friend started playing". A background check asks Roblox every
//! 30 seconds which friends are in a game (the same thing the friends list on roblox.com shows,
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

const EVERY: Duration = Duration::from_secs(30);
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
                            fresh.push(Note { friend: Some(f), text: None, joinable, own, update: None });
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
            std::thread::sleep(EVERY);
        }
    });
}

/// A short message in the pop-up corner (hotkey feedback). Call off the main thread.
pub fn info(app: &AppHandle, text: String) {
    app.state::<NotifyHub>().push(Note { friend: None, text: Some(text), joinable: false, own: false, update: None });
    show(app);
}

/// "A new AniBlox is out" pop-up (from the start-up check, off the main thread).
pub fn update_available(app: &AppHandle, u: crate::system::AppUpdate) {
    app.state::<NotifyHub>().push(Note { friend: None, text: None, joinable: false, own: false, update: Some(u) });
    show(app);
}

/// Opens the pop-up window, or tells the open one that more cards are waiting.
fn show(app: &AppHandle) {
    // two cards at the same moment must not both try to open the window
    static OPENING: Mutex<()> = Mutex::new(());
    let _guard = OPENING.lock();
    if app.get_webview_window("notify").is_some() {
        let _ = app.emit_to("notify", "notify:more", ());
        return;
    }
    // never call this on the main thread: building a window there deadlocks on Windows
    {
        let (x, y) = corner(app);
        let built = WebviewWindowBuilder::new(app, "notify", WebviewUrl::App("index.html#notify".into()))
            .title("AniBlox")
            .inner_size(WIDTH, HEIGHT)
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
            Ok(w) => round_corners(&w),
            Err(e) => crate::util::log(format!("notify window: {e}")),
        }
    }
}

/// Windows 11 rounds the window itself, so the corners stay round even where transparency
/// isn't available. Earlier Windows versions ignore the request.
fn round_corners(w: &tauri::WebviewWindow) {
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
fn corner(app: &AppHandle) -> (f64, f64) {
    let Ok(Some(m)) = app.primary_monitor() else { return (40.0, 40.0) };
    let s = m.scale_factor();
    let wa = m.work_area();
    let x = (wa.position.x as f64 + wa.size.width as f64) / s - WIDTH - MARGIN;
    let y = (wa.position.y as f64 + wa.size.height as f64) / s - HEIGHT - MARGIN;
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
    });
    show(&app);
    Ok(())
}
