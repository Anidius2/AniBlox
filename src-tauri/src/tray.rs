//! The tray icon and its right-click menu: open AniBlox, quick rejoins, close Roblox, exit.
//! The menu is rebuilt whenever the game state changes, so its items always match
//! what is going on right now.

use crate::activity::{self, ActivityHub};
use crate::launch;
use crate::util::{Ctx, Res};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

static RU: AtomicBool = AtomicBool::new(true);

/// The server the quick actions work with: the one being played, or the last one played.
struct Target {
    place: u64,
    /// None for private servers: those can't be rejoined by id
    job: Option<String>,
    name: String,
    in_game: bool,
}

fn target(app: &AppHandle) -> Option<Target> {
    let s = app.state::<ActivityHub>().session();
    if (s.status == "playing" || s.status == "joining") && s.place_id > 0 {
        return Some(Target {
            place: s.place_id,
            job: (!s.private_server && !s.job_id.is_empty()).then(|| s.job_id.clone()),
            name: s.game.map(|g| g.name).unwrap_or_default(),
            in_game: true,
        });
    }
    let last = activity::history().into_iter().next()?;
    Some(Target {
        place: last.place_id,
        job: (!last.private_server && !last.job_id.is_empty()).then_some(last.job_id),
        name: last.name,
        in_game: false,
    })
}

fn short(name: &str) -> String {
    let n: String = name.chars().take(28).collect();
    if n.chars().count() < name.chars().count() { format!("{n}…") } else { n }
}

fn build(app: &AppHandle, t: Option<Target>, roblox_running: bool) -> Res<Menu<tauri::Wry>> {
    let ru = RU.load(Ordering::Relaxed);
    let tr = |r: &'static str, e: &'static str| if ru { r } else { e };
    let menu = Menu::new(app).ctx("Трей")?;
    let item = |id: &str, text: String, enabled: bool| MenuItem::with_id(app, id, text, enabled, None::<&str>);
    let sep = || PredefinedMenuItem::separator(app);

    menu.append(&item("open", tr("Открыть AniBlox", "Open AniBlox").into(), true).ctx("Трей")?).ctx("Трей")?;
    menu.append(&sep().ctx("Трей")?).ctx("Трей")?;
    if app.state::<crate::settings::SettingsStore>().get().studio_mode() {
        // Studio mode: its own short menu
        let last = crate::studio::last_name();
        let title = match crate::studio::session() {
            Some(s) if !s.name.is_empty() => short(&s.name),
            _ => "Roblox Studio".to_string(),
        };
        menu.append(&item("title", title, false).ctx("Трей")?).ctx("Трей")?;
        let open_last = match &last {
            Some(n) if !n.is_empty() => format!("{} {}", tr("Открыть", "Open"), short(n)),
            _ => tr("Открыть последний проект", "Open the last project").to_string(),
        };
        menu.append(&item("studio_last", open_last, last.is_some()).ctx("Трей")?).ctx("Трей")?;
        menu.append(&item("studio_open", tr("Запустить Studio", "Start Studio").into(), crate::studio::studio_exe().is_some()).ctx("Трей")?).ctx("Трей")?;
        if crate::studio::studio_rojo_state().running {
            menu.append(&item("rojo_stop", tr("Остановить Rojo", "Stop Rojo").into(), true).ctx("Трей")?).ctx("Трей")?;
        }
        menu.append(&sep().ctx("Трей")?).ctx("Трей")?;
        menu.append(&item("mode_play", tr("Игровой режим", "Play mode").into(), true).ctx("Трей")?).ctx("Трей")?;
        if roblox_running {
            menu.append(&item("kill", tr("Закрыть Roblox", "Close Roblox").into(), true).ctx("Трей")?).ctx("Трей")?;
        }
        menu.append(&sep().ctx("Трей")?).ctx("Трей")?;
        menu.append(&item("quit", tr("Выйти из AniBlox", "Quit AniBlox").into(), true).ctx("Трей")?).ctx("Трей")?;
        return Ok(menu);
    }
    match &t {
        Some(t) => {
            let title = if t.name.is_empty() { tr("Игра", "Game").to_string() } else { short(&t.name) };
            menu.append(&item("title", title, false).ctx("Трей")?).ctx("Трей")?;
            let same = if t.in_game { tr("Перезайти на этот сервер", "Rejoin this server") } else { tr("Вернуться на последний сервер", "Back to the last server") };
            menu.append(&item("rejoin", same.into(), t.job.is_some()).ctx("Трей")?).ctx("Трей")?;
            menu.append(&item("hop", tr("Другой сервер", "Another server").into(), true).ctx("Трей")?).ctx("Трей")?;
            if !t.in_game {
                menu.append(&item("play", tr("Запустить игру", "Play the game").into(), true).ctx("Трей")?).ctx("Трей")?;
            }
        }
        None => menu.append(&item("title", tr("Ещё нет сыгранных игр", "No games played yet").into(), false).ctx("Трей")?).ctx("Трей")?,
    }
    menu.append(&sep().ctx("Трей")?).ctx("Трей")?;
    // accounts and flag profiles: take effect on the next join (or right away with "Rejoin")
    let accs = crate::auth::accounts();
    if accs.list.len() > 1 {
        let active = accs.active.as_ref().map(|a| a.id);
        let sub = Submenu::new(app, tr("Аккаунт", "Account"), true).ctx("Трей")?;
        for a in &accs.list {
            let label = if a.display_name.is_empty() || a.display_name == a.name { a.name.clone() } else { format!("{} (@{})", a.display_name, a.name) };
            sub.append(&CheckMenuItem::with_id(app, format!("acc:{}", a.id), label, true, Some(a.id) == active, None::<&str>).ctx("Трей")?).ctx("Трей")?;
        }
        menu.append(&sub).ctx("Трей")?;
    }
    let flags = crate::fflags::load();
    if flags.profiles.len() > 1 {
        let sub = Submenu::new(app, tr("Профиль флагов", "Flag profile"), true).ctx("Трей")?;
        for name in flags.profiles.keys() {
            sub.append(&CheckMenuItem::with_id(app, format!("ff:{name}"), short(name), true, *name == flags.active, None::<&str>).ctx("Трей")?).ctx("Трей")?;
        }
        menu.append(&sub).ctx("Трей")?;
    }
    if roblox_running {
        menu.append(&item("kill", tr("Закрыть Roblox", "Close Roblox").into(), true).ctx("Трей")?).ctx("Трей")?;
    }
    menu.append(&sep().ctx("Трей")?).ctx("Трей")?;
    menu.append(&item("quit", tr("Выйти из AniBlox", "Quit AniBlox").into(), true).ctx("Трей")?).ctx("Трей")?;
    Ok(menu)
}

/// Rebuilds the menu from the current state. Cheap; called on every game state change.
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.tray_by_id("main") else { return };
    if let Ok(menu) = build(app, target(app), crate::procs::roblox_running()) {
        let _ = tray.set_menu(Some(menu));
    }
}

pub fn create(app: &AppHandle) -> Res<()> {
        RU.store(app.state::<crate::settings::SettingsStore>().get().is_ru(), Ordering::Relaxed);
    let mut builder = TrayIconBuilder::with_id("main")
        .tooltip("AniBlox")
        .menu(&build(app, target(app), crate::procs::roblox_running())?)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } => {
                crate::ui::open_main(tray.app_handle());
            }
            // the pointer is on the icon: bring the menu up to date before a right click opens it
            TrayIconEvent::Enter { .. } => refresh(tray.app_handle()),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app).ctx("Не удалось создать значок в трее")?;
    Ok(())
}

/// Tray menu items, also used by the hotkeys.
pub fn action(app: &AppHandle, id: &str) {
    on_menu(app, id)
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => crate::ui::open_main(app),
        "quit" => app.exit(0),
        "studio_last" => match crate::studio::open_last() {
            Ok(_) => {}
            Err(e) => tooltip(app, &e),
        },
        "studio_open" => {
            if let Err(e) = crate::studio::studio_open(None, None, None, None, None) {
                tooltip(app, &e);
            }
        }
        "rojo_stop" => {
            crate::studio::studio_rojo_stop();
            refresh(app);
        }
        "mode_play" => {
            let _ = app.state::<crate::settings::SettingsStore>().patch(serde_json::json!({ "mode": "play" }));
            let _ = app.emit("mode", "play");
            refresh(app);
        }
        _ if id.starts_with("acc:") => {
            if let Ok(acc) = id[4..].parse::<u64>() {
                let _ = crate::auth::switch_account(app.clone(), acc);
                if crate::procs::roblox_running() {
                    tooltip(app, if RU.load(Ordering::Relaxed) { "аккаунт сменится при следующем заходе" } else { "the account changes on the next join" });
                }
            }
            refresh(app);
        }
        _ if id.starts_with("ff:") => {
            if crate::fflags::set_active(&id[3..]).is_ok() {
                let _ = app.emit("fflags", ());
                if crate::procs::roblox_running() {
                    tooltip(app, if RU.load(Ordering::Relaxed) { "флаги включатся при следующем заходе" } else { "flags apply on the next join" });
                }
            }
            refresh(app);
        }
        "kill" => {
            let app = app.clone();
            std::thread::spawn(move || {
                close_roblox(true);
                refresh(&app);
            });
        }
        "rejoin" | "hop" | "play" => {
            let Some(t) = target(app) else { return };
            let app = app.clone();
            let id = id.to_string();
            tauri::async_runtime::spawn(async move {
                let link = match id.as_str() {
                    "rejoin" => t.job.as_deref().map(|j| launch::deep_link(t.place, Some(j), None)),
                    "hop" => match pick_server(t.place, t.job.as_deref()).await {
                        Ok(job) => Some(launch::deep_link(t.place, Some(&job), None)),
                        Err(e) => {
                            tooltip(&app, &e);
                            None
                        }
                    },
                    _ => Some(launch::deep_link(t.place, None, None)),
                };
                let Some(link) = link else { return };
                // Roblox closes the old window by itself when a new game starts. With several
                // windows allowed it doesn't, so then the old one is closed first.
                let multi = app.state::<crate::settings::SettingsStore>().get().multi_instance;
                if multi && crate::procs::roblox_running() {
                    let _ = tauri::async_runtime::spawn_blocking(|| close_roblox(false)).await;
                }
                launch::start(&app, Some(link), true);
            });
        }
        _ => {}
    }
}

/// A random public server with free places, other than `exclude`; lively ones first.
async fn pick_server(place: u64, exclude: Option<&str>) -> Res<String> {
    let page = crate::servers::list_servers(place, "Desc".into(), None).await?;
    let open: Vec<_> = page.servers.into_iter().filter(|s| Some(s.id.as_str()) != exclude && s.playing < s.max_players).collect();
    let lively: Vec<_> = open.iter().filter(|s| s.playing > 0 && s.playing + 2 <= s.max_players).collect();
    let pool: Vec<_> = if lively.is_empty() { open.iter().collect() } else { lively };
    if pool.is_empty() {
        return Err(if RU.load(Ordering::Relaxed) { "Свободных серверов не нашлось" } else { "No free servers found" }.into());
    }
    let n = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.subsec_nanos() as usize).unwrap_or(0);
    Ok(pool[n % pool.len()].id.clone())
}

/// Shows a short message in the tray tooltip for a few seconds.
fn tooltip(app: &AppHandle, text: &str) {
    if let Some(tray) = app.tray_by_id("main") {
        let _ = tray.set_tooltip(Some(format!("AniBlox — {text}")));
        let tray = tray.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(6));
            let _ = tray.set_tooltip(Some("AniBlox"));
        });
    }
}

/// Closes Roblox the way the window's X does (taskkill without /F asks it to close).
/// `force`: if it is still there after 5 seconds (hung), end it for good.
fn close_roblox(force: bool) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let kill = |hard: bool| {
            for pid in crate::procs::roblox_pids() {
                let mut c = std::process::Command::new("taskkill");
                if hard {
                    c.arg("/F");
                }
                let _ = c.args(["/PID", &pid.to_string()]).creation_flags(0x0800_0000).status(); // no console window
            }
        };
        let gone = || (0..25).any(|_| {
            std::thread::sleep(Duration::from_millis(200));
            !crate::procs::roblox_running()
        });
        kill(false);
        if !gone() && force {
            kill(true);
            gone();
        }
    }
    #[cfg(not(windows))]
    let _ = force;
}

/// Tray menu in the interface language.
#[tauri::command]
pub fn tray_lang(app: AppHandle, lang: String) -> Res<()> {
    RU.store(lang == "ru", Ordering::Relaxed);
    refresh(&app);
    Ok(())
}
