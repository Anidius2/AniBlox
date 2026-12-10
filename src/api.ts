import { invoke } from "@tauri-apps/api/core";

export interface Settings {
  lang: "auto" | "ru" | "en";
  theme: string;
  splashStyle: "cover" | "minimal";
  installDir: string;
  channel: string;
  handleLinks: boolean;
  multiInstance: boolean;
  animations: boolean;
  sounds: boolean;
  mods: ModSettings;
  discord: DiscordSettings;
  favorites: FavGame[];
  autoClean: boolean;
  lastClean: number;
  autoUpdate: boolean;
  closeToTray: boolean;
  autostart: boolean;
  notify: NotifySettings;
  hotkeys: Record<string, string>;
  updateRepo: string;
  customTheme: CustomTheme;
  /** "play" = the usual launcher, "studio" = Roblox Studio mode */
  mode: "play" | "studio";
}

export interface FavGame {
  placeId: number;
  name: string;
  icon: string;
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
}

export interface ModSettings {
  deathSound: "default" | "oof" | "custom";
  cursor: "default" | "blocks" | "arrow" | "dot" | "custom";
  font: "default" | "aniblox" | "comfortaa" | "unbounded" | "nunito" | "pixel" | "rubikmono" | "custom";
  shiftLock: "default" | "blocks" | "ring" | "plus" | "custom";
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

export interface ServerPlace {
  city: string;
  country: string;
  km: number;
  /** your ping to the server, ms (0 = unknown) */
  ping: number;
  /** true = really pinged, false = estimated from distance */
  measured: boolean;
}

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

export interface HistoryEntry {
  placeId: number;
  universeId: number;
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
  linksHandled: boolean;
  appVersion: string;
}

export interface GameInfo {
  placeId: number;
  universeId: number;
  name: string;
  creator: string;
  icon: string;
}

export type Phase = "idle" | "check" | "download" | "extract" | "flags" | "mods" | "start" | "done" | "error";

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
}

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
  trayLang: (lang: "ru" | "en") => invoke<void>("tray_lang", { lang }),
  splashDemo: () => invoke<void>("splash_demo"),
  openLauncher: () => invoke<void>("open_launcher"),
  modsInfo: () => invoke<ModsInfo>("mods_info"),
  modsImport: (kind: "death" | "cursor" | "font" | "shiftlock", path: string) => invoke<ModSettings>("mods_import", { kind, path }),
  openModsFolder: () => invoke<void>("open_mods_folder"),
  setMulti: (on: boolean) => invoke<boolean>("set_multi_instance", { on }),
  session: () => invoke<Session>("activity_state"),
  history: () => invoke<HistoryEntry[]>("activity_history"),
  clearHistory: () => invoke<void>("activity_clear_history"),
  discordRefresh: () => invoke<void>("discord_refresh"),
  account: () => invoke<Account | null>("account"),
  login: () => invoke<void>("login"),
  logout: () => invoke<void>("logout"),
  refreshAccount: () => invoke<Account | null>("refresh_account"),
  servers: (placeId: number, order: "Asc" | "Desc", cursor?: string | null) =>
    invoke<{ servers: Server[]; next: string | null }>("list_servers", { placeId, order, cursor: cursor ?? null }),
  serverPlace: (placeId: number, jobId: string) => invoke<ServerPlace>("server_place", { placeId, jobId }),
  friendsInGame: () => invoke<FriendInGame[]>("friends_in_game"),
  accounts: () => invoke<Accounts>("accounts"),
  switchAccount: (id: number) => invoke<Accounts>("switch_account", { id }),
  removeAccount: (id: number) => invoke<Accounts>("remove_account", { id }),
  searchGames: (query: string) => invoke<SearchHit[]>("search_games", { query }),
  notifyNext: () => invoke<Note | null>("notify_next"),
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
  return typeof e === "string" ? e : e instanceof Error ? e.message : JSON.stringify(e);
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

/** Jumps to a different public server of the same game (random among the not-full ones). */
export async function hopServer(placeId: number, exclude?: string | null): Promise<void> {
  const page = await api.servers(placeId, "Desc");
  const open = page.servers.filter((s) => s.id !== exclude && s.playing < s.maxPlayers);
  // prefer servers with people in them but some room left
  const lively = open.filter((s) => s.playing > 0 && s.playing <= s.maxPlayers - 2);
  const pool = lively.length ? lively : open;
  if (!pool.length) throw new Error("Свободных серверов не нашлось");
  const pick = pool[Math.floor(Math.random() * pool.length)];
  await api.launch(serverLink(placeId, pick.id));
}
