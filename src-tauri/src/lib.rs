mod activity;
mod auth;
mod backup;
mod deploy;
mod discord;
mod fflags;
mod games;
mod hotkeys;
mod launch;
mod mods;
mod multi;
mod notify;
mod procs;
mod protocol;
mod shortcuts;
mod rsettings;
mod servers;
mod people;
mod avatar;
mod hooks;
mod net;
mod settings;
mod shell;
mod studio;
mod system;
mod tray;
mod ui;
mod util;

use tauri::{Manager, RunEvent};

/// The Roblox link among the command-line arguments, if AniBlox was started by a website.
fn link_arg<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    args.into_iter().skip(1).find(|a| protocol::is_link(a))
}

pub fn run() {
    let app = tauri::Builder::default()
        // a second start goes to the running AniBlox: a link starts a launch, otherwise the window opens
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| match link_arg(args.clone()) {
            Some(link) => launch::start(app, Some(link), true),
            // the Roblox shortcut, while AniBlox is already running
            None if args.iter().any(|a| a == "--roblox") => launch::start(app, None, true),
            None => ui::open_main(app),
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let store = settings::SettingsStore::load();
            let handle_links = store.get().handle_links;
            if store.get().multi_instance && !procs::roblox_running() {
                let _ = multi::hold();
            }
            system::auto_clean(&store);
            app.manage(store);
            app.manage(launch::LaunchHub::default());
            app.manage(activity::ActivityHub::default());
            app.manage(notify::NotifyHub::default());
            if handle_links {
                let _ = protocol::register();
            }
            protocol::guard(app.handle());
            if let Err(e) = tray::create(app.handle()) {
                crate::util::log(format!("{e}"));
            }
            match link_arg(std::env::args()) {
                Some(link) => launch::start(app.handle(), Some(link), true),
                // the Roblox shortcut: straight to Roblox, the launcher window stays closed
                None if std::env::args().any(|a| a == "--roblox") => launch::start(app.handle(), None, true),
                // started with Windows: stay in the tray
                None if std::env::args().any(|a| a == "--tray") => {}
                None => ui::open_main(app.handle()),
            }
            notify::start(app.handle());
            hooks::start(app.handle());
            studio::start(app.handle());
            hotkeys::reload(app.handle());
            system::check_on_start(app.handle());
            launch::watch_if_running(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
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
            ui::splash_demo,
            ui::open_launcher,
            mods::mods_info,
            mods::mods_import,
            mods::open_mods_folder,
            multi::set_multi_instance,
            activity::activity_state,
            activity::activity_history,
            activity::activity_clear_history,
            activity::discord_refresh,
            auth::account,
            auth::accounts,
            auth::switch_account,
            auth::remove_account,
            games::search_games,
            shell::create_shortcut,
            rsettings::roblox_settings_get,
            rsettings::roblox_settings_set,
            system::check_app_update,
            system::install_app_update,
            system::app_update_found,
            ui::open_update_window,
            system::set_image,
            system::get_image,
            system::remove_image,
            notify::notify_next,
            notify::notify_join,
            notify::notify_test,
            hotkeys::set_hotkeys,
            backup::backup_export,
            backup::backup_import,
            auth::login,
            auth::logout,
            auth::refresh_account,
            servers::list_servers,
            servers::server_place,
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
            hooks::cloud_connect,
            hooks::cloud_disconnect,
            hooks::cloud_set_signin,
            games::game_thumbnail,
            net::net_check,
            net::net_open_settings,
            servers::friends_in_game,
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
        .build(tauri::generate_context!())
        .expect("error while building AniBlox");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            studio::shutdown();
        }
        // closing the last window doesn't quit while Roblox is starting or running
        if let RunEvent::ExitRequested { code: None, api, .. } = event {
            if app.state::<launch::LaunchHub>().keep_alive() || ui::stay_in_tray(app) {
                api.prevent_exit();
            }
        }
    });
}
