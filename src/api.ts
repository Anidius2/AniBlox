import { invoke } from "@tauri-apps/api/core";
import { errorIn } from "./errors";

export interface Settings {
  lang: "auto" | "ru" | "en";
  theme: string;
  splashStyle: "cover" | "minimal";
  installDir: string;
  channel: string;
  handleLinks: boolean;
  /** Roblox left in the tray after its window closes is closed for good */
  closeRobloxFully: boolean;
  /** lost connection / idle kick → join the same server again */
  autoRejoin: boolean;
  /** a summary opens when Roblox closes */
  sessionReport?: boolean;
  secondScreen?: boolean;
  robloxPriority: "normal" | "above" | "high";
  /** trim Roblox's memory every N minutes, 0 = off */
  trimMemoryMin: number;
  /** the player's programs started together with Roblox */
  companions: Companion[];
  multiInstance: boolean;
  animations: boolean;
  glass: boolean;
  /** AniBlox Mini: a short interface */
  mini: boolean;
  sounds: boolean;
  mods: ModSettings;
  discord: DiscordSettings;
  favorites: FavGame[];
  profile: ProfileSettings;
  overlay: OverlaySettings;
  autoClean: boolean;
  lastClean: number;
  autoUpdate: boolean;
  /** apply small signed data / code updates between releases */
  patchData: boolean;
  patchCode: boolean;
  /** the first-start question about Roblox links and shortcuts was answered */
  linksAsked: boolean;
  importAsked: boolean;
  closeToTray: boolean;
  autostart: boolean;
  notify: NotifySettings;
  hotkeys: Record<string, string>;
  updateRepo: string;
  customTheme: CustomTheme;
  /** "play" = the usual launcher, "studio" = Roblox Studio mode */
  mode: "play" | "studio";
  /** friends whose servers random picks may put you on */
  joinFriends: number[];
  /** game dropped onto the "Let's go" panel */
  heroGame: FavGame | null;
  /** folders of games (Games page; pinned ones on Home) */
  folders?: { id: string; name: string; games: FavGame[] }[];
  /** the eight places of the Home row: a pinned game, a folder, or empty (= recent) */
  homeSlots?: ({ game: FavGame } | { folder: string } | null)[];
}

export interface FavGame {
  placeId: number;
  name: string;
  icon: string;
  /** wide cover, only for the game on the "Let's go" panel */
  thumb?: string;
}

export interface CustomTheme {
  enabled: boolean;
  accent: string;
  bg: string;
}

export interface Accounts {
  active: Account | null;
  list: Account[];
}

export interface SearchHit {
  universeId: number;
  placeId: number;
  name: string;
  creator: string;
  players: number;
  rating: number;
  icon: string;
}

export interface Companion { path: string; args: string; on: boolean; closeWith: boolean }

export interface RobloxSettings {
  found: boolean;
  quality: number | null;
  volume: number | null;
  fpsCap: number | null;
  fullscreen: boolean | null;
  sensitivity: number | null;
}

export interface AppUpdate {
  version: string;
  notes: string;
  url: string;
  page: string;
  /** a test version (0.1.7-beta): updating is optional */
  beta?: boolean;
}

/** A version for people: "0.1.7-beta" → "0.1.7 бета". */
export const verText = (v: string | undefined | null, ru: boolean) => {
  if (!v) return "";
  const [main, pre] = v.split("-", 2);
  return pre ? `${main} ${pre.toLowerCase() === "beta" || pre.toLowerCase() === "pre" ? (ru ? "бета" : "beta") : pre}` : v;
};

export interface ModSettings {
  deathSound: "default" | "oof" | "custom";
  cursor: "default" | "blocks" | "arrow" | "dot" | "custom";
  font: "default" | "aniblox" | "comfortaa" | "unbounded" | "nunito" | "pixel" | "rubikmono" | "custom";
  shiftLock: "default" | "blocks" | "ring" | "plus" | "custom";
  emoji: string;
  /** catalog mods that are on, in the order they lie over each other */
  catalog: string[];
  theme: ThemeSettings;
}

/** Colour theme made from the installed Roblox's own icons. */
export interface ThemeSettings {
  on: boolean;
  /** 1–4 colours "RRGGBB" */
  colors: string[];
  angle: number;
  cursors: boolean;
  shiftlock: boolean;
  emoteWheel: boolean;
  /** background pictures that are still files */
  backgrounds: boolean;
}

/** The in-game overlay. */
export type OverlayRow = "fps" | "ping" | "server" | "players" | "region" | "time" | "cpu" | "gpu" | "temp";
export type OverlayStyle = "stack" | "line" | "plate" | "chips" | "mini" | "big";
export type NoteStyle = "card" | "line" | "text";
export interface OverlaySettings {
  on: boolean; fps: boolean; ping: boolean; server: boolean; corner: "tl" | "tr" | "bl" | "br"; x: number; y: number; scale: number; rot: number;
  players: boolean; region: boolean; time: boolean; cpu: boolean; gpu: boolean; temp?: boolean;
  /** the rows in the order they're shown */
  order: OverlayRow[];
  style: OverlayStyle;
  /** AniBlox's pop-ups over the game */
  notes: { on: boolean; x: number; y: number; scale: number; style: NoteStyle };
  /** older settings' rows pulled out of the panel (they become one-row groups) */
  detached: Record<string, { x: number; y: number }>;
  /** panels of rows apart from the main one */
  groups: OverlayGroup[];
  /** the main panel's own look ("" = the common one) */
  mainStyle: OverlayStyle | "";
}

/** A panel of rows (rows turned off are kept in it, to come back to their place). The main one is "main". */
export interface OverlayGroup { id: string; rows: OverlayRow[]; x: number; y: number; scale: number; rot: number; style: OverlayStyle | "" }

/** The public profile page on aniblox.pages.dev/u/<name>. */
export interface ProfileSettings { public: boolean; hours: boolean; top: boolean; recent: boolean; favs: boolean; bg: string }

export interface SiteStatus { signedIn: boolean; verified: boolean }

export interface ThemeStatus {
  ready: boolean;
  version: string;
}

/** A mod from the catalog on aniblox.pages.dev. */
export interface CatalogMod {
  id: string;
  name: string;
  author: string;
  description: string;
  download: string;
  thumbnail: string;
  source: string;
  nameRu: string;
  descriptionRu: string;
  /** separate files instead of a zip */
  files: { url: string; path: string }[];
  /** mods of one group replace the same files: one is on at a time */
  group: string;
  /** what it changes: kind → number of files (sky, cursor, shiftlock, death, sound, font, icons, other) */
  parts: Record<string, number>;
  /** kinds to install when some are held back (outdated parts); empty = all */
  allow: string[];
  installed: boolean;
}

export interface CatalogList {
  mods: CatalogMod[];
  /** installed entries: a mod id, or "<id>#<kind>" for one part of a pack */
  installed: string[];
}

export interface DiscordSettings {
  enabled: boolean;
  appId: string;
  showRegion: boolean;
  showButton: boolean;
}

export interface ModsInfo {
  folder: string;
  files: string[];
  rejected: string[];
  customDeath: string | null;
  customCursor: string | null;
  customFont: string | null;
  customShiftLock: string | null;
  customEmoji: string | null;
  sounds: string[];
}

export interface Account {
  id: number;
  name: string;
  displayName: string;
  avatar: string;
}

export interface Server {
  id: string;
  playing: number;
  maxPlayers: number;
  fps: number;
  ping: number;
}

/** An invite to a server: a page on the AniBlox site that opens Roblox there (no AniBlox needed). */
export const inviteLink = (placeId: number, jobId: string) => `https://aniblox.pages.dev/join/${placeId}/${jobId}`;

/** When a server started and which place version it runs (RoValra). */
export interface ServerAge { id: string; firstSeen: string; version: number }

export interface NetReport {
  /** active VPN-like adapters */
  vpns: string[];
  /** the VPN adapter Roblox's game traffic goes through */
  robloxVia: string | null;
  /** system proxy, if on */
  proxy: string | null;
  /** running VPN / proxy / DPI programs */
  tools: string[];
  dnsMs: number | null;
  httpMs: number | null;
}

/** Someone from the account's Roblox block list who may be on a server. */
export interface BlockedUser {
  id: number;
  name: string;
  displayName: string;
}

export interface ServerPlace {
  city: string;
  country: string;
  km: number;
  /** your ping to the server, ms (0 = unknown) */
  ping: number;
  /** true = really pinged, false = estimated from distance */
  measured: boolean;
}

export interface Friend {
  id: number;
  name: string;
  displayName: string;
  avatar: string;
  /** 0 offline, 1 online, 2 in a game, 3 in Studio */
  status: number;
  game: string;
  placeId: number;
  rootPlaceId: number;
  jobId: string;
}

export interface Profile extends Omit<Friend, "avatar"> {
  description: string;
  created: string;
  verified: boolean;
  banned: boolean;
  friends: number;
  followers: number;
  following: number;
  avatar: string;
  head: string;
  wearing: { id: number; name: string; kind: string; icon: string }[];
  games: { placeId: number; universeId: number; name: string; icon: string; visits: number }[];
  groups: { id: number; name: string; role: string; members: number; icon: string }[];
  badges: { name: string; icon: string }[];
  pastNames: string[];
  isFriend: boolean;
}

export interface HookEvents { game: boolean; online: boolean; session: boolean; update: boolean; players: boolean; wish: boolean }
export interface HooksView {
  hasWebhook: boolean;
  webhookHint: string;
  events: HookEvents;
  people: { id: number; name: string }[];
  games: { universeId: number; placeId: number; name: string; players: number }[];
  cloud: boolean;
  cloudSignin: boolean;
  /** while the PC is in use: "silent" | "skip" | "normal" */
  atPc: "silent" | "skip" | "normal";
}

export interface Look {
  assets: { id: number; meta?: unknown }[];
  bodyColors: Record<string, string> | null;
  scales: Record<string, number> | null;
  avatarType: string;
}
export interface Worn { id: number; name: string; typeId: number; icon: string }
export interface AvatarNow { look: Look; worn: Worn[] }
export interface InvItem { id: number; name: string; icon: string }
export interface SavedLook { id: string; name: string; look: Look; image: string; saved: number }
export interface Wardrobe { saved: SavedLook[]; perGame: Record<string, string>; gameNames: Record<string, string> }

export interface FriendInGame {
  id: number;
  name: string;
  displayName: string;
  avatar: string;
  placeId: number;
  rootPlaceId: number;
  jobId: string;
  game: string;
}

export interface Session {
  status: "idle" | "joining" | "playing";
  placeId: number;
  universeId: number;
  jobId: string;
  serverIp: string;
  location: string;
  privateServer: boolean;
  game: GameInfo | null;
  since: number;
}

export interface MonitorInfo { name: string; x: number; y: number; w: number; h: number; primary: boolean; main: boolean; desk: boolean }
export interface HomeAddr { ip: string; adapter: string; kind: "cable" | "wifi" | "other" }
export interface SecondInfo {
  on: boolean; url: string | null; error: string | null; watching: boolean;
  mode: "internet" | "home"; canInternet: boolean; link: "off" | "connecting" | "on" | "down";
  addresses: HomeAddr[]; ip: string | null;
}
export interface DiscoverGame { universeId: number; placeId: number; name: string; players: number; rating: number; votes: number; genre: string; subGenre: string; icon: string; paid: boolean; whyRu: string; whyEn: string }
export interface Discovery { forYou: DiscoverGame[]; gems: DiscoverGame[]; all: Omit<DiscoverGame, "whyRu" | "whyEn">[]; taste: string[]; fromHistory: boolean }
export interface VisualItem { id: string; cat: "sky" | "effects"; name: string; changed: boolean; preview: string; faces: number }

export interface ReplaySegment {
  placeId: number; rootPlaceId: number; universeId: number; name: string; icon: string;
  location: string; jobId: string; privateServer: boolean; start: number; end: number;
}
export interface ReplaySample { t: number; fps: number | null; ping: number | null }
export interface ReplayMark { t: number; kind: "disconnect" | "rejoin" | "crash" | string; code: number }
export interface ReplayRun { id: number; end: number; segments: ReplaySegment[]; samples: ReplaySample[]; marks: ReplayMark[] }
export interface ReplayBrief {
  id: number; end: number; segments: ReplaySegment[];
  fpsAvg: number | null; pingAvg: number | null; drops: number; crashes: number;
}

export interface HistoryEntry {
  placeId: number;
  universeId: number;
  /** the game's start place (0 in older entries) */
  rootPlaceId: number;
  name: string;
  creator: string;
  icon: string;
  jobId: string;
  serverIp: string;
  location: string;
  privateServer: boolean;
  start: number;
  end: number;
}

export interface Status {
  installed: boolean;
  version: string;
  versionGuid: string;
  channel: string;
  installRoot: string;
  robloxRunning: boolean;
  /** a game window is open (not just Roblox in the tray) */
  robloxPlaying?: boolean;
  linksHandled: boolean;
  appVersion: string;
  /** the "AniBlox Test" build */
  test?: boolean;
}

export interface GameInfo {
  placeId: number;
  universeId: number;
  name: string;
  creator: string;
  icon: string;
}

export type Phase = "idle" | "check" | "download" | "extract" | "flags" | "theme" | "mods" | "start" | "done" | "error" | "cancelled";

export interface LaunchState {
  phase: Phase | "";
  progress: number | null;
  game: GameInfo | null;
  error: string | null;
  fromLink: boolean;
}

export type FlagValue = string | number | boolean;
export interface GameBinding {
  profile: string;
  universeId: number;
  placeId: number;
  name: string;
  icon: string;
}

export interface FlagStore {
  active: string;
  profiles: Record<string, Record<string, FlagValue>>;
  /** games that always start with their own profile */
  games: GameBinding[];
}

export interface NotifySettings {
  friends: boolean;
  confirmJoin: boolean;
  sound: boolean;
  /** a favourite game got an update */
  gameUpdates: boolean;
}

export interface Note {
  friend: FriendInGame | null;
  /** a short message from AniBlox (hotkeys) */
  text: string | null;
  joinable: boolean;
  /** one of my own accounts, playing on another device */
  own: boolean;
  /** a new AniBlox is out */
  update: AppUpdate | null;
  /** a wishlist item went on sale / got cheaper */
  wish: { text: string; icon: string; url: string } | null;
  /** Roblox crashed: the game and server to rejoin */
  crash?: { placeId: number; jobId: string; name: string; icon: string; code: string } | null;
  /** a favourite game got an update */
  game?: { placeId: number; name: string; icon: string } | null;
  mods?: { id: string; names: string[]; count: number; icon: string } | null;
}

/** Mod sets: the picks and own files of the Mods page, kept under a name. */
export interface ModSet { id: string; name: string }
export interface ModSets { active: string; sets: ModSet[] }
export interface ModSetsView { sets: ModSets; mods: ModSettings }

/** Bloxstrap / Fishstrap found on this PC. */
export interface ImportSource { app: string; flags: number; mods: number }
export interface ImportResult { profile: string; flags: number; mods: number }

/** A Roblox screenshot (Pictures\\Roblox). */
export interface Shot { path: string; file: string; at: number; size: number }

/** An entry of the notification centre (the bell). */
export interface Logged { id: number; at: number; read: boolean; note: Note }

/** A catalog item; price null = off sale, 0 = free. */
export interface CatItem { id: number; kind: "Asset" | "Bundle"; name: string; icon: string; price: number | null; resale: number | null; limited: boolean }
export interface Wish extends CatItem { addedPrice: number | null; target: number | null; targetTold: boolean; addedAt: number }

export interface UpdateProgress {
  phase: "download" | "install" | "error";
  done: number;
  total: number;
  error: string | null;
}

export interface CacheInfo {
  downloads: number;
  robloxTemp: number;
  logs: number;
}

// ───────── Studio mode ─────────
export interface StudioSession { name: string; since: number }
export interface StudioStatus { installed: boolean; running: boolean; session: StudioSession | null }
export interface StudioInstallProgress { phase: "download" | "install" | "done" | "error"; done: number; total: number; error: string | null }
export interface StudioRecent { kind: "place" | "file"; placeId: number; universeId: number; name: string; icon: string; path: string; last: number }
export interface StudioProject { universeId: number; placeId: number; name: string; icon: string; group: string; groupId: number; public: boolean; updated: string }
export interface LocalFile { path: string; name: string; size: number; modified: number; exists: boolean; pinned: boolean; backups: number }
export interface BackupItem { file: string; at: number; size: number }
export interface BackupSettings { enabled: boolean; everyMin: number; keep: number }
export interface Plugin { name: string; on: boolean; size: number }
export interface PluginsView { folder: string; list: Plugin[]; profiles: Record<string, string[]>; active: string }
export interface StudioEntry { name: string; start: number; end: number }
/** What happened with the Discord status last (discord.rs): idle · ok · simple · refused · none · denied. */
export interface DiscordState { kind: "idle" | "ok" | "simple" | "refused" | "none" | "denied" | ""; detail: string }

export interface StudioPrefs { discord: boolean; hasKey: boolean; uploadGroup: number; backup: BackupSettings }
export interface Uploaded { assetId: string; kind: string; name: string }
export interface RojoState { found: boolean; running: boolean; folder: string; port: number; folders: string[] }

export const studio = {
  status: () => invoke<StudioStatus>("studio_status"),
  install: () => invoke<void>("studio_install"),
  open: (o: { placeId?: number; universeId?: number; name?: string; icon?: string; path?: string } = {}) =>
    invoke<void>("studio_open", { placeId: o.placeId ?? null, universeId: o.universeId ?? null, name: o.name ?? null, icon: o.icon ?? null, path: o.path ?? null }),
  recent: () => invoke<StudioRecent[]>("studio_recent"),
  forget: (r: StudioRecent) => invoke<StudioRecent[]>("studio_forget", { kind: r.kind, placeId: r.placeId, path: r.path }),
  games: () => invoke<StudioProject[]>("studio_games"),
  groups: () => invoke<Array<[number, string]>>("studio_groups"),
  files: () => invoke<LocalFile[]>("studio_files"),
  pin: (path: string, on: boolean) => invoke<LocalFile[]>("studio_pin", { path, on }),
  autosaves: () => invoke<LocalFile[]>("studio_autosaves"),
  saveCopy: (from: string, to: string) => invoke<void>("studio_save_copy", { from, to }),
  backups: (path: string) => invoke<BackupItem[]>("studio_backups", { path }),
  backupNow: (path: string) => invoke<BackupItem[]>("studio_backup_now", { path }),
  restore: (path: string, file: string) => invoke<BackupItem[]>("studio_restore", { path, file }),
  plugins: () => invoke<PluginsView>("studio_plugins"),
  pluginSet: (name: string, on: boolean) => invoke<PluginsView>("studio_plugin_set", { name, on }),
  pluginRemove: (name: string) => invoke<PluginsView>("studio_plugin_remove", { name }),
  pluginAdd: (paths: string[]) => invoke<PluginsView>("studio_plugin_add", { paths }),
  profileSave: (name: string) => invoke<PluginsView>("studio_profile_save", { name }),
  profileApply: (name: string) => invoke<PluginsView>("studio_profile_apply", { name }),
  profileDelete: (name: string) => invoke<PluginsView>("studio_profile_delete", { name }),
  history: () => invoke<StudioEntry[]>("studio_history"),
  clearHistory: () => invoke<void>("studio_clear_history"),
  prefs: () => invoke<StudioPrefs>("studio_prefs"),
  setPrefs: (p: { discord?: boolean; backup?: BackupSettings; uploadGroup?: number }) =>
    invoke<StudioPrefs>("studio_set_prefs", { discord: p.discord ?? null, backup: p.backup ?? null, uploadGroup: p.uploadGroup ?? null }),
  setKey: (key: string) => invoke<StudioPrefs>("studio_set_key", { key }),
  upload: (path: string) => invoke<Uploaded>("studio_upload", { path }),
  rojo: () => invoke<RojoState>("studio_rojo_state"),
  rojoStart: (folder: string) => invoke<RojoState>("studio_rojo_start", { folder }),
  rojoStop: () => invoke<RojoState>("studio_rojo_stop"),
  openFolder: (which: "plugins" | "autosaves" | "backups" | "file", path?: string) => invoke<void>("studio_open_folder", { which, path: path ?? null }),
};

export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  setSettings: (patch: Partial<Settings>) => invoke<Settings>("set_settings", { patch }),
  status: () => invoke<Status>("get_status"),
  dragOutGame: (placeId: number, name: string, universeId?: number) => invoke<boolean>("drag_out_game", { placeId, name, universeId: universeId ?? null }),
  releaseNotes: (version: string) => invoke<string | null>("release_notes", { version }),
  checkUpdate: () => invoke<{ latest: string; installed: string; upToDate: boolean }>("check_update"),
  launch: (link?: string) => invoke<void>("launch_roblox", { link: link ?? null }),
  launchState: () => invoke<LaunchState>("launch_state"),
  reinstall: () => invoke<string>("reinstall_roblox"),
  flagsGet: () => invoke<FlagStore>("fflags_get"),
  flagsSave: (store: FlagStore) => invoke<FlagStore>("fflags_save", { store }),
  gameInfo: (placeId: number) => invoke<GameInfo>("get_game_info", { placeId }),
  setLinkHandler: (on: boolean) => invoke<boolean>("set_link_handler", { on }),
  moveInstallDir: (folder: string) => invoke<string>("move_install_dir", { folder }),
  cacheInfo: () => invoke<CacheInfo>("cache_info"),
  clearCache: (kinds: Array<keyof CacheInfo>) => invoke<number>("clear_cache", { kinds }),
  openFolder: (which: "roblox" | "data" | "logs") => invoke<void>("open_folder", { which }),
  // AniBlox's own uninstaller window (the same one Windows' Apps list opens)
  openUninstaller: () => invoke<void>("open_uninstaller"),
  trayLang: (lang: "ru" | "en") => invoke<void>("tray_lang", { lang }),
  splashDemo: () => invoke<void>("splash_demo"),
  openLauncher: () => invoke<void>("open_launcher"),
  modsInfo: () => invoke<ModsInfo>("mods_info"),
  modsCatalog: () => invoke<CatalogList>("mods_catalog"),
  /** installs a catalog entry: the whole mod, or only some kinds of its files */
  modsCatalogInstall: (key: string, m: CatalogMod, parts: string[]) => invoke<ModSettings>("mods_catalog_install", { id: key, url: m.download, files: m.files, group: m.group, parts }),
  modsCatalogRemove: (id: string) => invoke<ModSettings>("mods_catalog_remove", { id }),
  modsCatalogPending: () => invoke<string | null>("mods_catalog_pending"),
  themeStatus: () => invoke<ThemeStatus>("theme_status"),
  themeApply: () => invoke<ThemeStatus>("theme_apply"),
  modSets: () => invoke<ModSets>("modsets_get"),
  modSetSwitch: (id: string) => invoke<ModSetsView>("modsets_switch", { id }),
  modSetCreate: (name: string, copy: boolean) => invoke<ModSetsView>("modsets_create", { name, copy }),
  modSetRename: (id: string, name: string) => invoke<ModSets>("modsets_rename", { id, name }),
  modSetDelete: (id: string) => invoke<ModSetsView>("modsets_delete", { id }),
  modSetRestore: (set: ModSet, index: number) => invoke<ModSets>("modsets_restore", { set, index }),
  importSources: () => invoke<ImportSource[]>("import_sources"),
  importRun: (from: string) => invoke<ImportResult>("import_run", { from }),
  modsImport: (kind: string, path: string) => invoke<ModSettings>("mods_import", { kind, path }),
  modsImportPng: (kind: "cursor" | "shiftlock", png: string) => invoke<ModSettings>("mods_import_png", { kind, png }),
  modsReadImage: (path: string) => invoke<string>("mods_read_image", { path }),
  modsEmoji: (key: string) => invoke<string>("mods_emoji", { key }),
  modsReset: (kind: string) => invoke<ModSettings>("mods_reset", { kind }),
  modsSound: (slot: string) => invoke<string>("mods_sound", { slot }),
  shortcutIconSet: (png: string | null) => invoke<string | null>("shortcut_icon_set", { png }),
  shortcutIconGet: () => invoke<string | null>("shortcut_icon_get"),
  shortcutDefaultIcon: () => invoke<string | null>("shortcut_default_icon"),
  openModsFolder: () => invoke<void>("open_mods_folder"),
  setMulti: (on: boolean) => invoke<boolean>("set_multi_instance", { on }),
  session: () => invoke<Session>("activity_state"),
  history: () => invoke<HistoryEntry[]>("activity_history"),
  shotsList: () => invoke<Shot[]>("shots_list"),
  shotsFolder: () => invoke<void>("shots_folder"),
  shotsReveal: (path: string) => invoke<void>("shots_reveal", { path }),
  shotsDelete: (path: string) => invoke<void>("shots_delete", { path }),
  shotsRestore: (file: string) => invoke<void>("shots_restore", { file }),
  shotsDrag: (path: string) => invoke<boolean>("shots_drag", { path }),
  clearHistory: () => invoke<void>("activity_clear_history"),
  launchCancel: () => invoke<void>("launch_cancel"),
  replayList: () => invoke<ReplayBrief[]>("replay_list"),
  replayGet: (id: number) => invoke<ReplayRun>("replay_get", { id }),
  replayClear: () => invoke<void>("replay_clear"),
  replayUnclear: () => invoke<void>("replay_unclear"),
  secondScreenInfo: () => invoke<SecondInfo>("second_screen_info"),
  secondScreenUnlink: () => invoke<void>("second_screen_unlink"),
  secondMonitors: () => invoke<MonitorInfo[]>("second_monitors"),
  secondDeskOpen: (monitor?: number) => invoke<void>("second_desk_open", { monitor: monitor ?? null }),
  secondDeskClose: () => invoke<void>("second_desk_close"),
  secondScreenSet: (mode?: "internet" | "home", ip?: string) => invoke<void>("second_screen_set", { mode: mode ?? null, ip: ip ?? null }),
  discover: () => invoke<Discovery>("discover"),
  discoverHide: (universeId: number) => invoke<void>("discover_hide", { universeId }),
  discoverUnhide: (universeId: number) => invoke<void>("discover_unhide", { universeId }),
  discoverUnhideAll: () => invoke<number>("discover_unhide_all"),
  visualItems: () => invoke<VisualItem[]>("visual_items"),
  visualRecolor: (ids: string[], color: string) => invoke<string>("visual_recolor", { ids, color }),
  visualReplace: (id: string, pngs: string[]) => invoke<string>("visual_replace", { id, pngs }),
  visualReset: (ids: string[]) => invoke<string>("visual_reset", { ids }),
  visualRestore: (token: string) => invoke<string>("visual_restore", { token }),
  visualSkyFace: (name: string) => invoke<number | null>("visual_sky_face", { name }),
  discordRefresh: () => invoke<void>("discord_refresh"),
  discordState: () => invoke<DiscordState>("discord_state"),
  account: () => invoke<Account | null>("account"),
  /** The Roblox sign-in window; its title bar takes the current theme's colours (Windows 11). */
  login: () => invoke<void>("login", { frame: frameColors() }),
  logout: () => invoke<void>("logout"),
  refreshAccount: () => invoke<Account | null>("refresh_account"),
  servers: (placeId: number, order: "Asc" | "Desc", cursor?: string | null) =>
    invoke<{ servers: Server[]; next: string | null }>("list_servers", { placeId, order, cursor: cursor ?? null }),
  serverPlace: (placeId: number, jobId: string) => invoke<ServerPlace>("server_place", { placeId, jobId }),
  serverAges: (placeId: number, ids: string[]) => invoke<ServerAge[]>("server_ages", { placeId, ids }),
  serversWarmup: () => invoke<void>("servers_warmup"),
  netCheck: (measure: boolean) => invoke<NetReport>("net_check", { measure }),
  netOpenSettings: (page: "proxy" | "vpn") => invoke<void>("net_open_settings", { page }),
  friendsInGame: () => invoke<FriendInGame[]>("friends_in_game"),
  blockedCount: () => invoke<number>("blocked_count"),
  serverBlocked: (jobId: string) => invoke<BlockedUser[]>("server_blocked", { jobId }),
  /** A random open server, never one with friends you didn't allow; null = the game has no open servers. */
  friendsAll: () => invoke<Friend[]>("friends_all"),
  userProfile: (userId: number) => invoke<Profile>("user_profile", { userId }),
  unfriend: (userId: number) => invoke<void>("unfriend", { userId }),
  searchUsers: (query: string) => invoke<Friend[]>("search_users", { query }),
  avatarCurrent: () => invoke<AvatarNow>("avatar_current"),
  avatarImage: (redraw: boolean) => invoke<string>("avatar_image", { redraw }),
  avatarInventory: (typeId: number, cursor?: string | null) => invoke<{ items: InvItem[]; next: string | null }>("avatar_inventory", { typeId, cursor: cursor ?? null }),
  avatarApply: (look: Look) => invoke<void>("avatar_apply", { look }),
  avatarOutfits: () => invoke<{ id: number; name: string; icon: string }[]>("avatar_outfits"),
  avatarOutfitWear: (id: number) => invoke<void>("avatar_outfit_wear", { id }),
  avatarWardrobe: () => invoke<Wardrobe>("avatar_wardrobe"),
  avatarSave: (name: string, look: Look, image: string) => invoke<Wardrobe>("avatar_save", { name, look, image }),
  avatarDelete: (id: string) => invoke<Wardrobe>("avatar_delete", { id }),
  avatarForGame: (placeId: number, game: string, outfit: string | null) => invoke<Wardrobe>("avatar_for_game", { placeId, game, outfit }),
  avatarOwned: (assetIds: number[]) => invoke<number[]>("avatar_owned", { assetIds }),
  overlayFpsStatus: () => invoke<{ ready: boolean }>("overlay_fps_status"),
  overlayBox: (w: number, h: number) => invoke<void>("overlay_box", { w, h }),
  overlayEditMove: (x: number, y: number, scale: number, rot: number, what?: "note") => invoke<void>("overlay_edit_move", { x, y, scale, rot, what: what ?? null }),
  overlayEdit: (on: boolean) => invoke<void>("overlay_edit", { on }),
  overlayEditCancel: () => invoke<void>("overlay_edit_cancel"),
  overlayEditLayout: (layout: { groups: OverlayGroup[]; hide: OverlayRow[] }) => invoke<void>("overlay_edit_layout", { layout }),
  overlayEditState: () => invoke<{ on: boolean; x: number; y: number; scale: number; rot: number } | null>("overlay_edit_state"),
  overlayFpsSetup: () => invoke<{ ready: boolean }>("overlay_fps_setup"),
  overlayFpsRemove: () => invoke<{ ready: boolean }>("overlay_fps_remove"),
  siteStatus: () => invoke<SiteStatus>("site_status"),
  siteVerify: () => invoke<SiteStatus>("site_verify"),
  siteForget: () => invoke<SiteStatus>("site_forget"),
  /** keeps a Roblox render on the site for a shared look; the key goes into the link */
  siteProfilePush: () => invoke<void>("site_profile_push"),
  siteKeepRender: (img: string) => invoke<string>("site_keep_render", { img }),
  avatarOfUser: (userId: number) => invoke<AvatarNow>("avatar_of_user", { userId }),
  catalogSearch: (keyword: string, cursor: string) => invoke<{ items: CatItem[]; next: string }>("catalog_search", { keyword, cursor }),
  hooksColor: (hex: string) => invoke<void>("hooks_color", { hex }),
  windowBg: (hex: string) => invoke<void>("window_bg", { hex }),
  wishGet: () => invoke<Wish[]>("wish_get"),
  wishAdd: (it: { id: number; kind: string; name: string; icon: string }) => invoke<Wish[]>("wish_add", { id: it.id, kind: it.kind, name: it.name, icon: it.icon }),
  wishRemove: (id: number, kind: string) => invoke<Wish[]>("wish_remove", { id, kind }),
  wishTarget: (id: number, kind: string, target: number | null) => invoke<Wish[]>("wish_target", { id, kind, target }),
  wishRefresh: () => invoke<Wish[]>("wish_refresh"),
  hooksGet: () => invoke<HooksView>("hooks_get"),
  hooksSetWebhook: (url: string) => invoke<HooksView>("hooks_set_webhook", { url }),
  hooksTest: () => invoke<void>("hooks_test"),
  hooksSetAtPc: (mode: HooksView["atPc"]) => invoke<HooksView>("hooks_set_at_pc", { mode }),
  hooksSet: (events: HookEvents, people: HooksView["people"], games: HooksView["games"]) => invoke<HooksView>("hooks_set", { events, people, games }),
  cloudConnect: (token: string, signin: boolean) => invoke<HooksView>("cloud_connect", { token, signin }),
  cloudDisconnect: () => invoke<HooksView>("cloud_disconnect"),
  cloudSetSignin: (on: boolean) => invoke<HooksView>("cloud_set_signin", { on }),
  gameThumbnail: (placeId: number) => invoke<string>("game_thumbnail", { placeId }),
  pickServer: (placeId: number, exclude?: string | null) => invoke<string | null>("pick_server", { placeId, exclude: exclude ?? null }),
  accounts: () => invoke<Accounts>("accounts"),
  switchAccount: (id: number) => invoke<Accounts>("switch_account", { id }),
  removeAccount: (id: number) => invoke<Accounts>("remove_account", { id }),
  searchGames: (query: string) => invoke<SearchHit[]>("search_games", { query }),
  notifyNext: () => invoke<Note | null>("notify_next"),
  notesList: () => invoke<Logged[]>("notes_list"),
  notesSeen: () => invoke<void>("notes_seen"),
  notesClear: () => invoke<void>("notes_clear"),
  notifyJoin: (placeId: number, jobId: string) => invoke<void>("notify_join", { placeId, jobId }),
  notifyTest: () => invoke<void>("notify_test"),
  setHotkeys: (keys: Record<string, string>) => invoke<void>("set_hotkeys", { keys }),
  backupExport: (path: string) => invoke<void>("backup_export", { path }),
  backupImport: (path: string) => invoke<void>("backup_import", { path }),
  createShortcut: (placeId: number, name: string, universeId?: number) => invoke<string>("create_shortcut", { placeId, name, universeId: universeId ?? null }),
  robloxSettings: () => invoke<RobloxSettings>("roblox_settings_get"),
  setRobloxSettings: (settings: RobloxSettings) => invoke<RobloxSettings>("roblox_settings_set", { settings }),
  checkAppUpdate: () => invoke<AppUpdate | null>("check_app_update"),
  installAppUpdate: (url: string) => invoke<void>("install_app_update", { url }),
  appUpdateFound: () => invoke<AppUpdate | null>("app_update_found"),
  openUpdateWindow: () => invoke<void>("open_update_window"),
  setImage: (kind: "hero" | "splash", path: string) => invoke<string>("set_image", { kind, path }),
  getImage: (kind: "hero" | "splash") => invoke<string | null>("get_image", { kind }),
  removeImage: (kind: "hero" | "splash") => invoke<void>("remove_image", { kind }),
};

export function errText(e: unknown): string {
  const text = typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e);
  // the core reports in Russian: with the interface in English, in English
  return errorIn(document.documentElement.lang || "ru", text);
}

export function bytes(n: number, lang: "ru" | "en"): string {
  const u = lang === "ru" ? ["Б", "КБ", "МБ", "ГБ"] : ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

/** Joins a specific server of a place. */
export function serverLink(placeId: number, jobId: string): string {
  return `roblox://experiences/start?placeId=${placeId}&gameInstanceId=${jobId}`;
}


export function gameUrl(placeId: number): string {
  return `https://www.roblox.com/games/${placeId}`;
}

/** Jumps to a different public server of the same game (random among the not-full ones,
 *  never a friend's server unless that friend is allowed). */
export async function hopServer(placeId: number, exclude?: string | null): Promise<void> {
  const job = await api.pickServer(placeId, exclude);
  if (!job) throw new Error("Свободных серверов не нашлось");
  await api.launch(serverLink(placeId, job));
}

/** "Play" on a game: a random server picked the same way; a game with no open servers starts normally. */
export async function playRandom(placeId: number): Promise<void> {
  const job = await api.pickServer(placeId);
  await api.launch(job ? serverLink(placeId, job) : String(placeId));
}

/** The tray menu window (#tray). */
export interface TrayState {
  studio: { open: string | null; last: string | null; canStart: boolean; rojo: boolean } | null;
  game: { name: string; icon: string; inGame: boolean; canRejoin: boolean; at: number } | null;
  roblox: boolean;
  accounts: { id: number; name: string; displayName: string; avatar: string; active: boolean }[];
  flags: string[];
  activeFlags: string;
}
export const trayApi = {
  ready: () => invoke<TrayState | null>("tray_menu_ready"),
  place: (height: number) => invoke<void>("tray_menu_place", { height }),
  hide: () => invoke<void>("tray_menu_hide"),
  act: (id: string) => invoke<void>("tray_menu_do", { id }),
};

/** The theme's panel, text and line colours as [r, g, b], for windows Windows draws itself. */
function frameColors(): number[][] | null {
  try {
    const rgb = (v: string) => {
      const el = document.createElement("span");
      el.style.color = `var(${v})`;
      document.body.append(el);
      const m = getComputedStyle(el).color.match(/\d+(\.\d+)?/g);
      el.remove();
      return m ? m.slice(0, 3).map((x) => Math.round(Number(x))) : null;
    };
    const out = ["--panel", "--text", "--line"].map(rgb);
    return out.every(Boolean) ? (out as number[][]) : null;
  } catch {
    return null;
  }
}
