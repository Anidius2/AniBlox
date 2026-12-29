mod activity;
mod jumplist;
mod dragout;
mod shots;
mod auth;
mod backup;
mod blocked;
mod deploy;
mod discord;
mod fflags;
mod games;
mod hotkeys;
mod launch;
mod mods;
mod modsets;
mod importer;
mod gameupdates;
mod tune;
mod catalog;
mod theme;
mod multi;
mod notify;
mod one;
mod patch;
mod overlay;
mod procs;
mod protocol;
mod replay;
mod visual;
mod discover;
mod second;
mod shortcuts;
mod rsettings;
mod servers;
mod people;
mod avatar;
mod hooks;
mod wishlist;
mod net;
mod selfupdate;
mod settings;
mod shell;
mod site;
mod studio;
mod system;
mod tray;
mod ui;
mod uninstall;
mod util;

use tauri::{Manager, RunEvent};

/// The Roblox link among the command-line arguments, if AniBlox was started by a website.
fn link_arg<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    args.into_iter().skip(1).find(|a| protocol::is_link(a))
}

/// One copy of the embedded interface, shared by the launcher and the uninstaller window.
fn context() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

/// The taskbar shows AniBlox's own icon: without an explicit id Windows matches the window by
/// its program, and the "Roblox Player" shortcuts AniBlox takes over point at that program too,
/// so the taskbar could show Roblox's icon. The id is the one the installer gives AniBlox's own
/// shortcuts (the bundle identifier).
fn set_taskbar_id(id: &str) {
    #[cfg(windows)]
    unsafe {
        let wide: Vec<u16> = id.encode_utf16().chain(std::iter::once(0)).collect();
        let _ = windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(windows::core::PCWSTR(wide.as_ptr()));
    }
    #[cfg(not(windows))]
    let _ = id;
}

pub fn run() {
    set_taskbar_id(&context().config().identifier);
    // `--fps-helper` (from the scheduled task): the overlay's frame counter, no window
    if overlay::fps_helper_intercept() {
        return;
    }
    // `--uninstall` (from Windows' Apps list): the uninstaller window instead of the launcher
    if uninstall::intercept(context) {
        return;
    }
    // AniBlox is already open (also with other admin rights): this start goes to it and ends
    if one::another_running(&context().config().identifier) {
        return;
    }
    let app = tauri::Builder::default()
        // a second start goes to the running AniBlox: a link starts a launch, otherwise the window opens
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| match link_arg(args.clone()) {
            // aniblox://mod/<id> from the site's catalog
            None if catalog::link_mod(args.clone()).is_some() => catalog::show(app, catalog::link_mod(args).unwrap_or_default()),
            Some(link) => launch::start(app, Some(link), true),
            // the Roblox shortcut, while AniBlox is already running
            None if args.iter().any(|a| a == "--roblox") => launch::start(app, None, true),
            None => ui::open_main(app),
        }))
        // the launcher window opens where it was left, at the size it had (the small windows don't)
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE | tauri_plugin_window_state::StateFlags::POSITION | tauri_plugin_window_state::StateFlags::MAXIMIZED,
                )
                .with_denylist(&["splash", "notify", "update"])
                .build(),
        )
        // the tray menu window doesn't keep AniBlox running on its own
        .on_window_event(|w, e| {
            // the main window minimized: it rests until it's opened again
            if w.label() == "main" {
                if let Some(v) = w.app_handle().get_webview_window("main") {
                    match e {
                        tauri::WindowEvent::Resized(_) => {
                            ui::rest(&v, w.is_minimized().unwrap_or(false));
                            ui::fit(&v);
                        }
                        // another monitor or another Windows scale: the page fits it again
                        tauri::WindowEvent::Moved(_) | tauri::WindowEvent::ScaleFactorChanged { .. } => ui::fit(&v),
                        _ => {}
                    }
                }
            }
            if let tauri::WindowEvent::Destroyed = e {
                if w.label() != "tray" {
                    tray::drop_menu_if_alone(w.app_handle());
                }
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            // a start without admin rights can still hand over to this one, if it has them
            one::accept_from_all(&app.config().identifier);
            let store = settings::SettingsStore::load();
            let handle_links = store.get().handle_links;
            if store.get().multi_instance && !procs::roblox_running() {
                let _ = multi::hold();
            }
            app.manage(store);
            // the weekly cache clean-up can take seconds: it runs beside the window, not before it
            let h = app.handle().clone();
            std::thread::spawn(move || system::auto_clean(&h.state::<settings::SettingsStore>()));
            app.manage(launch::LaunchHub::default());
            app.manage(activity::ActivityHub::default());
            app.manage(notify::NotifyHub::default());
            if handle_links && crate::util::real_install() {
                let _ = protocol::register();
            }
            if crate::util::real_install() {
                let _ = protocol::register_own();
            }
            protocol::guard(app.handle());
            if let Err(e) = tray::create(app.handle()) {
                crate::util::log(format!("{e}"));
            }
            match link_arg(std::env::args()) {
                Some(link) => launch::start(app.handle(), Some(link), true),
                None if catalog::link_mod(std::env::args()).is_some() => catalog::show(app.handle(), catalog::link_mod(std::env::args()).unwrap_or_default()),
                // the Roblox shortcut: straight to Roblox, the launcher window stays closed
                None if std::env::args().any(|a| a == "--roblox") => launch::start(app.handle(), None, true),
                // started with Windows: stay in the tray
                None if std::env::args().any(|a| a == "--tray") => {}
                None => ui::open_main(app.handle()),
            }
            notify::start(app.handle());
            hooks::start(app.handle());
            wishlist::start(app.handle());
            gameupdates::start(app.handle());
            catalog::watch(app.handle());
            site::watch(app.handle());
            overlay::start(app.handle());
            jumplist::refresh(app.handle());
            shots::start(app.handle());
            studio::start(app.handle());
            hotkeys::reload(app.handle());
            // the voice assistant was taken out: its downloaded files (up to ~190 MB) go too
            std::thread::spawn(|| {
                let _ = std::fs::remove_dir_all(util::data_dir().join("Voice"));
            });
            second::start(app.handle());
            system::check_on_start(app.handle());
            patch::check_on_start(app.handle());
            launch::watch_if_running(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            ui::window_bg,
            overlay::overlay_box,
            overlay::overlay_edit_move,
            overlay::overlay_edit,
            overlay::overlay_edit_state,
            overlay::overlay_edit_cancel,
            overlay::overlay_edit_layout,
            site::site_status,
            overlay::overlay_fps_status,
            overlay::overlay_fps_setup,
            overlay::overlay_fps_remove,
            site::site_verify,
            site::site_forget,
            site::site_keep_render,
            site::site_profile_push,
            settings::get_settings,
            settings::set_settings,
            launch::launch_state,
            launch::launch_roblox,
            launch::reinstall_roblox,
            fflags::fflags_get,
            fflags::fflags_save,
            games::get_game_info,
            protocol::set_link_handler,
            system::get_status,
            system::check_update,
            system::move_install_dir,
            system::cache_info,
            system::clear_cache,
            system::open_folder,
            tray::tray_lang,
            uninstall::open_uninstaller,
            modsets::modsets_get,
            modsets::modsets_switch,
            modsets::modsets_create,
            modsets::modsets_rename,
            modsets::modsets_delete,
            modsets::modsets_restore,
            importer::import_sources,
            importer::import_run,
            catalog::mods_catalog,
            catalog::mods_catalog_install,
            catalog::mods_catalog_remove,
            catalog::mods_catalog_pending,
            theme::theme_status,
            theme::theme_apply,
            tray::tray_menu_ready,
            tray::tray_menu_place,
            tray::tray_menu_hide,
            tray::tray_menu_do,
            ui::splash_demo,
            ui::open_launcher,
            mods::mods_info,
            mods::mods_import,
            mods::mods_import_png,
            mods::mods_read_image,
            mods::open_mods_folder,
            multi::set_multi_instance,
            activity::activity_state,
            activity::activity_history,
            activity::activity_clear_history,
            activity::discord_refresh,
            discord::discord_state,
            auth::account,
            auth::accounts,
            auth::switch_account,
            auth::remove_account,
            games::search_games,
            shell::create_shortcut,
            shell::clipboard_text,
            shell::drag_out_game,
            rsettings::roblox_settings_get,
            rsettings::roblox_settings_set,
            system::check_app_update,
            system::release_notes,
            system::install_app_update,
            system::app_update_found,
            ui::open_update_window,
            system::set_image,
            system::get_image,
            system::remove_image,
            notify::notify_next,
            notify::notify_join,
            notify::notify_test,
            notify::notes_list,
            shots::shots_list,
            shots::shots_folder,
            shots::shots_reveal,
            shots::shots_delete,
            shots::shots_restore,
            shots::shots_drag,
            notify::notes_seen,
            notify::notes_clear,
            hotkeys::set_hotkeys,
            backup::backup_export,
            backup::backup_import,
            auth::login,
            auth::logout,
            auth::refresh_account,
            servers::list_servers,
            servers::server_place,
            servers::server_ages,
            servers::servers_warmup,
            servers::pick_server,
            people::friends_all,
            people::user_profile,
            people::unfriend,
            people::search_users,
            avatar::avatar_current,
            avatar::avatar_image,
            avatar::avatar_inventory,
            avatar::avatar_apply,
            avatar::avatar_outfits,
            avatar::avatar_outfit_wear,
            avatar::avatar_wardrobe,
            avatar::avatar_save,
            avatar::avatar_rename,
            avatar::avatar_delete,
            avatar::avatar_for_game,
            avatar::avatar_owned,
            avatar::avatar_of_user,
            hooks::hooks_get,
            hooks::hooks_set_webhook,
            hooks::hooks_test,
            hooks::hooks_set,
            hooks::hooks_set_at_pc,
            hooks::cloud_connect,
            hooks::cloud_disconnect,
            hooks::cloud_set_signin,
            hooks::hooks_color,
            mods::mods_emoji,
            mods::mods_reset,
            mods::mods_sound,
            shortcuts::shortcut_icon_set,
            shortcuts::shortcut_icon_get,
            shortcuts::shortcut_default_icon,
            wishlist::catalog_search,
            wishlist::wish_get,
            wishlist::wish_add,
            wishlist::wish_remove,
            wishlist::wish_target,
            wishlist::wish_refresh,
            games::game_thumbnail,
            net::net_check,
            net::net_open_settings,
            servers::friends_in_game,
            blocked::blocked_count,
            launch::launch_cancel,
            replay::replay_list,
            replay::replay_get,
            replay::replay_clear,
            replay::replay_unclear,
            visual::visual_items,
            visual::visual_recolor,
            visual::visual_replace,
            visual::visual_reset,
            visual::visual_sky_face,
            visual::visual_restore,
            discover::discover,
            discover::discover_hide,
            discover::discover_unhide,
            discover::discover_unhide_all,
            second::second_screen_info,
            second::second_screen_unlink,
            second::second_screen_set,
            second::second_screen_snapshot,
            second::second_monitors,
            second::second_desk_open,
            second::second_desk_close,
            second::second_desk_fullscreen,
            second::second_desk_unfull,
            blocked::server_blocked,
            studio::studio_status,
            studio::studio_install,
            studio::studio_open,
            studio::studio_recent,
            studio::studio_forget,
            studio::studio_games,
            studio::studio_groups,
            studio::studio_files,
            studio::studio_pin,
            studio::studio_autosaves,
            studio::studio_save_copy,
            studio::studio_backups,
            studio::studio_backup_now,
            studio::studio_restore,
            studio::studio_plugins,
            studio::studio_plugin_set,
            studio::studio_plugin_remove,
            studio::studio_plugin_add,
            studio::studio_profile_save,
            studio::studio_profile_apply,
            studio::studio_profile_delete,
            studio::studio_history,
            studio::studio_clear_history,
            studio::studio_prefs,
            studio::studio_set_prefs,
            studio::studio_set_key,
            studio::studio_upload,
            studio::studio_rojo_state,
            studio::studio_rojo_start,
            studio::studio_rojo_stop,
            studio::studio_open_folder,
        ])
        .build(context())
        .expect("error while building AniBlox");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            studio::shutdown();
            hooks::pc_left();
        }
        // closing the last window doesn't quit while Roblox is starting or running
        if let RunEvent::ExitRequested { code: None, api, .. } = event {
            if app.state::<launch::LaunchHub>().keep_alive() || ui::stay_in_tray(app) {
                api.prevent_exit();
            }
        }
    });
}
