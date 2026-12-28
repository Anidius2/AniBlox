//! Launcher settings: one JSON file in %LOCALAPPDATA%\AniBlox. The interface sends partial
//! updates (only the fields that changed); unknown fields from newer versions are kept.

use crate::util::{data_dir, read_json, write_json, Ctx, Res};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// "auto" (system language), "ru" or "en"
    pub lang: String,
    /// green | blue | yellow | black | white | orange
    pub theme: String,
    /// look of the loading window: "cover" (game art) or "minimal"
    pub splash_style: String,
    /// folder that holds Roblox; empty = %LOCALAPPDATA%\AniBlox\Roblox
    pub install_dir: String,
    /// deployment channel, "production" for everyone
    pub channel: String,
    /// AniBlox opens Roblox links from websites instead of the stock launcher (and takes the
    /// Roblox shortcuts); off until the player says yes on the first start
    pub handle_links: bool,
    /// the first-start question about links and shortcuts was answered (settings from before
    /// the question existed count as answered: those players turned it on themselves)
    #[serde(default = "answered")]
    pub links_asked: bool,
    /// the offer to move flags and mods over from Bloxstrap / Fishstrap was answered
    pub import_asked: bool,
    /// several Roblox windows at once (off by default, warned about)
    pub multi_instance: bool,
    /// lost connection / kicked for being idle → join the same server again
    pub auto_rejoin: bool,
    /// a summary of the session (games, FPS and ping, drops) opens when Roblox closes
    pub session_report: bool,
    /// voice assistant (hold Alt+V); its files are downloaded when it's turned on
    pub voice_assistant: bool,
    /// the assistant answers out loud too (Windows' own voice)
    pub voice_reply: bool,
    /// the overlay's numbers on a phone in the home network (second.rs)
    pub second_screen: bool,
    /// Roblox's process priority while it runs: "normal" (left alone), "above", "high"
    pub roblox_priority: String,
    /// trim Roblox's memory every N minutes (0 = never)
    pub trim_memory_min: u32,
    /// the player's own programs started together with Roblox
    pub companions: Vec<Companion>,
    pub animations: bool,
    /// frosted glass on menus and windows
    pub glass: bool,
    /// AniBlox Mini: only Home, Games and Mods; the rest of the interface is put away
    pub mini: bool,
    /// interface sounds
    pub sounds: bool,
    pub mods: ModSettings,
    pub discord: DiscordSettings,
    /// pinned games
    pub favorites: Vec<FavGame>,
    /// the public profile page on the AniBlox site
    pub profile: ProfileSettings,
    /// small numbers over the game: FPS, ping, the server's state
    pub overlay: OverlaySettings,
    /// clean caches once a week on start
    pub auto_clean: bool,
    /// unix seconds of the last automatic clean
    pub last_clean: u64,
    /// check GitHub for a new AniBlox on start
    pub auto_update: bool,
    /// "owner/repo" with AniBlox releases (empty = the one baked into the build)
    pub update_repo: String,
    /// apply small signed data updates between releases (lists, texts) in the background
    #[serde(default = "yes")]
    pub patch_data: bool,
    /// apply small signed code fixes between releases in the background
    #[serde(default = "yes")]
    pub patch_code: bool,
    pub custom_theme: CustomTheme,
    /// the window's X hides AniBlox to the tray instead of quitting
    pub close_to_tray: bool,
    /// Roblox left in the tray after its game window closed is closed for good
    #[serde(default = "yes")]
    pub close_roblox_fully: bool,
    /// start with Windows, straight into the tray
    pub autostart: bool,
    pub notify: NotifySettings,
    /// action → keys ("Ctrl+Alt+R"); empty = off
    pub hotkeys: std::collections::BTreeMap<String, String>,
    /// "play" (the usual launcher) or "studio" (Roblox Studio mode)
    pub mode: String,
    /// friends whose servers "Random server" / "Play" may put you on; others' servers are skipped
    pub join_friends: Vec<u64>,
    /// game dropped onto the "Let's go" panel: its big Play starts this game
    pub hero_game: Option<FavGame>,
    #[serde(flatten)]
    pub extra: serde_json::Map<String, Value>,
}

fn answered() -> bool {
    true
}

/// What the profile page (aniblox.pages.dev/u/<name>) shows. Nothing is sent while `public` is off.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct ProfileSettings {
    pub public: bool,
    /// playtime in Roblox (all time and the last 7 days)
    pub hours: bool,
    /// most played games
    pub top: bool,
    /// last sessions
    pub recent: bool,
    /// pinned games
    pub favs: bool,
    /// a background from the site's set
    pub bg: String,
}

/// The in-game overlay: a small click-through panel in a corner of the Roblox window.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct OverlaySettings {
    pub on: bool,
    /// frames per second in the game (needs the FPS helper, set up once)
    pub fps: bool,
    /// round trip to the server's address
    pub ping: bool,
    /// the server's own FPS and its players' average ping, as Roblox reports them
    pub server: bool,
    /// "tl" | "tr" | "bl" | "br"
    pub corner: String,
    /// where the panel was put by hand in the game (its centre, 0…1 of the Roblox window);
    /// below 0: it stands in `corner`
    pub x: f64,
    pub y: f64,
    /// the panel's size (1 = normal) and turn in degrees, set in the game too
    pub scale: f64,
    pub rot: f64,
    /// players on the server / its size (Roblox's public list)
    pub players: bool,
    /// the server's city and country
    pub region: bool,
    /// time in this game
    pub time: bool,
    /// the processor's and the graphics card's load, in percent
    pub cpu: bool,
    pub gpu: bool,
    /// the graphics card's temperature (what Task Manager shows; any NVIDIA, AMD or Intel card)
    #[serde(default)]
    pub temp: bool,
    /// the rows in the order they're shown (ids: fps ping server players region time cpu gpu temp)
    pub order: Vec<String>,
    /// the panel's look: stack | line | plate | chips | mini | big
    pub style: String,
    /// AniBlox's pop-ups shown over the game while Roblox is open
    pub notes: OverlayNotes,
    /// rows pulled out of the panel to their own spot on the game (id → centre, 0…1 of the window).
    /// Kept only to read older settings: they become one-row `groups` (see `layout`).
    pub detached: std::collections::BTreeMap<String, DetachedPos>,
    /// panels of rows apart from the main one, each with its own place, size, turn and look
    pub groups: Vec<OverlayGroup>,
    /// the main panel's own look ("" = the common `style`)
    pub main_style: String,
}

/// A panel of rows apart from the main one. `rows` keeps rows that are turned off as well, so a
/// row turned on again comes back to its place in it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct OverlayGroup {
    pub id: String,
    pub rows: Vec<String>,
    /// centre, 0…1 of the game window
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    pub rot: f64,
    /// its own look ("" = the common `style`)
    pub style: String,
}

impl Default for OverlayGroup {
    fn default() -> Self {
        Self { id: String::new(), rows: Vec::new(), x: 0.5, y: 0.5, scale: 1.0, rot: 0.0, style: String::new() }
    }
}

/// A row that sits on its own, away from the panel.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DetachedPos {
    pub x: f64,
    pub y: f64,
}

/// Pop-ups in the game: where they come, their size and look.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct OverlayNotes {
    pub on: bool,
    /// the card's centre, 0…1 of the Roblox window
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    /// card | line | text
    pub style: String,
}

/// Where the pop-ups come by default: the lower right corner (the top middle covered the setup's
/// buttons and the game's own top bar). The window is kept inside the game, so it never spills over.
pub const NOTE_HOME: (f64, f64) = (0.88, 0.9);

impl Default for OverlayNotes {
    fn default() -> Self {
        Self { on: true, x: NOTE_HOME.0, y: NOTE_HOME.1, scale: 1.0, style: "card".into() }
    }
}

/// The panel looks.
pub const OVERLAY_STYLES: [&str; 6] = ["stack", "line", "plate", "chips", "mini", "big"];

/// Every row the panel can show, in the default order.
pub const OVERLAY_ROWS: [&str; 9] = ["fps", "ping", "server", "players", "region", "time", "cpu", "gpu", "temp"];

impl OverlaySettings {
    /// The rows turned on, in the chosen order (unknown ids dropped, new ones added at the end).
    /// Whether a row is turned on.
    pub fn row_on(&self, id: &str) -> bool {
        match id {
            "fps" => self.fps,
            "ping" => self.ping,
            "server" => self.server,
            "players" => self.players,
            "region" => self.region,
            "time" => self.time,
            "cpu" => self.cpu,
            "gpu" => self.gpu,
            "temp" => self.temp,
            _ => false,
        }
    }

    /// Every row id once, in the chosen order (new ids at the end).
    fn full_order(&self) -> Vec<String> {
        let mut all: Vec<String> = Vec::new();
        for id in self.order.iter().map(|s| s.as_str()).chain(OVERLAY_ROWS) {
            if OVERLAY_ROWS.contains(&id) && !all.iter().any(|a| a == id) {
                all.push(id.to_string());
            }
        }
        all
    }

    /// The main panel's rows (turned off ones too, in order) and the other panels. A row belongs to
    /// one panel only; rows of no other panel are the main one's. Older settings' single detached
    /// rows come as one-row panels.
    pub fn layout(&self) -> (Vec<String>, Vec<OverlayGroup>) {
        let mut taken: Vec<String> = Vec::new();
        let mut groups = Vec::new();
        for g in &self.groups {
            if g.id.is_empty() || g.id == "main" || groups.iter().any(|o: &OverlayGroup| o.id == g.id) {
                continue;
            }
            let rows: Vec<String> = g.rows.iter().filter(|r| OVERLAY_ROWS.contains(&r.as_str()) && !taken.contains(r)).cloned().collect();
            if rows.is_empty() {
                continue;
            }
            taken.extend(rows.iter().cloned());
            let fin = |v: f64, d: f64| if v.is_finite() { v } else { d };
            groups.push(OverlayGroup {
                id: g.id.clone(),
                rows,
                x: fin(g.x, 0.5).clamp(0.0, 1.0),
                y: fin(g.y, 0.5).clamp(0.0, 1.0),
                scale: if g.scale.is_finite() && g.scale > 0.0 { g.scale.clamp(0.5, 3.0) } else { 1.0 },
                rot: fin(g.rot, 0.0),
                style: g.style.clone(),
            });
        }
        for (id, p) in &self.detached {
            if OVERLAY_ROWS.contains(&id.as_str()) && !taken.contains(id) {
                taken.push(id.clone());
                groups.push(OverlayGroup { id: format!("d-{id}"), rows: vec![id.clone()], x: p.x.clamp(0.0, 1.0), y: p.y.clamp(0.0, 1.0), scale: if self.scale > 0.0 { self.scale } else { 1.0 }, rot: 0.0, style: String::new() });
            }
        }
        let main = self.full_order().into_iter().filter(|r| !taken.contains(r)).collect();
        (main, groups)
    }

    pub fn rows(&self) -> Vec<String> {
        let mut all: Vec<&str> = Vec::new();
        for id in self.order.iter().map(|s| s.as_str()).chain(OVERLAY_ROWS) {
            if OVERLAY_ROWS.contains(&id) && !all.contains(&id) {
                all.push(id);
            }
        }
        all.into_iter()
            .filter(|id| match *id {
                "fps" => self.fps,
                "ping" => self.ping,
                "server" => self.server,
                "players" => self.players,
                "region" => self.region,
                "time" => self.time,
                "cpu" => self.cpu,
                "gpu" => self.gpu,
                "temp" => self.temp,
                _ => false,
            })
            .map(String::from)
            .collect()
    }
}

impl Default for OverlaySettings {
    fn default() -> Self {
        Self {
            on: false,
            fps: true,
            ping: true,
            server: false,
            corner: "tr".into(),
            x: -1.0,
            y: -1.0,
            scale: 1.0,
            rot: 0.0,
            players: false,
            region: false,
            time: false,
            cpu: false,
            gpu: false,
            temp: false,
            order: Vec::new(),
            style: "stack".into(),
            notes: OverlayNotes::default(),
            detached: std::collections::BTreeMap::new(),
            groups: Vec::new(),
            main_style: String::new(),
        }
    }
}

impl Default for ProfileSettings {
    fn default() -> Self {
        Self { public: false, hours: true, top: true, recent: false, favs: true, bg: "aurora".into() }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            profile: ProfileSettings::default(),
            overlay: OverlaySettings::default(),
            lang: "auto".into(),
            theme: "black".into(),
            splash_style: "cover".into(),
            install_dir: String::new(),
            channel: "production".into(),
            handle_links: false,
            links_asked: false,
            import_asked: false,
            multi_instance: false,
            auto_rejoin: false,
            session_report: true,
            voice_assistant: false,
            voice_reply: true,
            second_screen: false,
            roblox_priority: "normal".into(),
            trim_memory_min: 0,
            companions: Vec::new(),
            animations: true,
            glass: true,
            mini: false,
            sounds: true,
            mods: ModSettings::default(),
            discord: DiscordSettings::default(),
            favorites: Vec::new(),
            auto_clean: true,
            last_clean: 0,
            auto_update: true,
            patch_data: true,
            patch_code: true,
            update_repo: String::new(),
            custom_theme: CustomTheme::default(),
            close_to_tray: true,
            close_roblox_fully: true,
            autostart: false,
            notify: NotifySettings::default(),
            hotkeys: crate::hotkeys::defaults(),
            mode: "play".into(),
            join_friends: Vec::new(),
            hero_game: None,
            extra: Default::default(),
        }
    }
}

/// Built-in file mods; custom files live in %LOCALAPPDATA%\AniBlox\Assets.
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct ModSettings {
    /// default | oof | custom
    pub death_sound: String,
    /// default | arrow | dot | custom
    pub cursor: String,
    /// default | comfortaa | unbounded | nunito | pixel | rubikmono | custom
    pub font: String,
    /// shift-lock cursor: default | ring | plus | custom
    pub shift_lock: String,
    /// chat emoji style: default | one of mods::EMOJI | custom
    pub emoji: String,
    /// catalog mods that are on (ids, see catalog.rs), in the order they lie over each other
    pub catalog: Vec<String>,
    /// colour theme made from the installed Roblox's own icons (theme.rs)
    pub theme: ThemeSettings,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct ThemeSettings {
    pub on: bool,
    /// 1–4 colours "RRGGBB", spread evenly into a gradient
    pub colors: Vec<String>,
    /// gradient angle, degrees
    pub angle: f32,
    pub cursors: bool,
    pub shiftlock: bool,
    pub emote_wheel: bool,
    /// backgrounds that are still pictures (avatar panel, game page, loading, login, emote wheel) tinted too
    pub backgrounds: bool,
}

impl Default for ThemeSettings {
    fn default() -> Self {
        Self { on: false, colors: vec!["990000".into(), "FF006E".into()], angle: 45.0, cursors: false, shiftlock: false, emote_wheel: true, backgrounds: true }
    }
}

impl Default for ModSettings {
    fn default() -> Self {
        Self { death_sound: "default".into(), cursor: "default".into(), font: "default".into(), shift_lock: "default".into(), emoji: "default".into(), catalog: Vec::new(), theme: ThemeSettings::default() }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct FavGame {
    pub place_id: u64,
    pub name: String,
    pub icon: String,
    /// wide cover, only for the game on the "Let's go" panel
    pub thumb: String,
}

/// The player's own colours on top of a built-in theme.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomTheme {
    pub enabled: bool,
    /// "#rrggbb"
    pub accent: String,
    /// "#rrggbb" or empty = the base theme's background
    pub bg: String,
}

/// Discord status ("Rich Presence").
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct DiscordSettings {
    pub enabled: bool,
    /// Application ID from discord.com/developers
    pub app_id: String,
    /// show the server region under the game name
    pub show_region: bool,
    /// "Open game page" button in the status
    pub show_button: bool,
}

impl Default for DiscordSettings {
    fn default() -> Self {
        Self { enabled: true, app_id: String::new(), show_region: true, show_button: true }
    }
}

/// Pop-ups from AniBlox.
/// A program of the player's, started together with Roblox.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Companion {
    pub path: String,
    pub args: String,
    pub on: bool,
    /// closed when Roblox closes
    pub close_with: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct NotifySettings {
    /// a friend started playing a game
    pub friends: bool,
    /// ask before joining a friend from a pop-up
    pub confirm_join: bool,
    pub sound: bool,
    /// a favourite game got an update
    pub game_updates: bool,
}

impl Default for NotifySettings {
    fn default() -> Self {
        Self { friends: false, confirm_join: true, sound: true, game_updates: true }
    }
}

impl Settings {
    pub fn studio_mode(&self) -> bool {
        self.mode == "studio"
    }

    /// Russian interface: chosen explicitly, or "auto" on a Russian Windows (like the window does).
    pub fn is_ru(&self) -> bool {
        match self.lang.as_str() {
            "ru" => true,
            "en" => false,
            _ => system_is_ru(),
        }
    }

    /// The folder Roblox is installed into.
    pub fn install_root(&self) -> PathBuf {
        let custom = self.install_dir.trim();
        if custom.is_empty() {
            data_dir().join("Roblox")
        } else {
            PathBuf::from(custom)
        }
    }

    pub fn channel(&self) -> String {
        let c = self.channel.trim().to_lowercase();
        if c.is_empty() || !c.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_' || ch == '-') {
            "production".into()
        } else {
            c
        }
    }
}

fn path() -> PathBuf {
    data_dir().join("settings.json")
}

pub struct SettingsStore(Mutex<Settings>);

impl SettingsStore {
    pub fn load() -> Self {
        let mut s: Settings = read_json(&path()).unwrap_or_default();
        // actions added in a newer AniBlox get their default keys
        for (action, keys) in crate::hotkeys::ACTIONS {
            s.hotkeys.entry(action.to_string()).or_insert_with(|| keys.to_string());
        }
        // pop-ups never moved from the old default (top middle) go to the new one
        if s.overlay.notes.x == 0.5 && s.overlay.notes.y == 0.1 {
            s.overlay.notes.x = NOTE_HOME.0;
            s.overlay.notes.y = NOTE_HOME.1;
        }
        Self(Mutex::new(s))
    }

    pub fn get(&self) -> Settings {
        self.0.lock().map(|s| s.clone()).unwrap_or_default()
    }

    /// Merges a partial update and saves it.
    pub fn patch(&self, patch: Value) -> Res<Settings> {
        let mut guard = self.0.lock().map_err(|_| "Настройки заняты".to_string())?;
        let mut current = serde_json::to_value(&*guard).ctx("Настройки")?;
        if let (Some(obj), Value::Object(p)) = (current.as_object_mut(), patch) {
            for (k, v) in p {
                obj.insert(k, v);
            }
        }
        let next: Settings = serde_json::from_value(current).ctx("Неверные настройки")?;
        write_json(&path(), &next)?;
        *guard = next.clone();
        Ok(next)
    }
}

#[tauri::command]
pub fn get_settings(store: tauri::State<'_, SettingsStore>) -> Settings {
    store.get()
}

#[tauri::command]
pub fn set_settings(app: tauri::AppHandle, store: tauri::State<'_, SettingsStore>, patch: Value) -> Res<Settings> {
    // the folder is changed only through move_install_dir, which moves the files too
    let mut patch = patch;
    if let Some(obj) = patch.as_object_mut() {
        obj.remove("installDir");
    }
    if let Some(on) = patch.get("autostart").and_then(Value::as_bool) {
        crate::system::set_autostart(on)?;
    }
    let mode_changed = patch.get("mode").is_some();
    let mods_changed = patch.get("mods").is_some();
    let next = store.patch(patch)?;
    if mods_changed {
        let s = next.clone();
        std::thread::spawn(move || crate::mods::refresh(&s));
    }
    if mode_changed {
        crate::tray::refresh(&app);
    }
    Ok(next)
}

fn system_is_ru() -> bool {
    #[cfg(windows)]
    unsafe {
        // primary language 0x19 = Russian
        return windows::Win32::Globalization::GetUserDefaultUILanguage() & 0x3ff == 0x19;
    }
    #[cfg(not(windows))]
    false
}

fn yes() -> bool {
    true
}
