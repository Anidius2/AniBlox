import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, errText, studio, type Account, type AppUpdate, type FavGame, type LaunchState, type Settings, type Status } from "./api";
import { setSoundsEnabled, sfx } from "./sfx";
import { resolveLang, translate, type Key } from "./i18n";
import { applyTheme } from "./themes";

export type PlayPage = "home" | "games" | "flags" | "mods" | "activity";
export type StudioPage = "projects" | "plugins" | "safety" | "tools" | "sactivity";
export type Page = PlayPage | StudioPage | "settings";
export const PLAY_PAGES: PlayPage[] = ["home", "games", "flags", "mods", "activity"];
export const STUDIO_PAGES: StudioPage[] = ["projects", "plugins", "safety", "tools", "sactivity"];
export const PAGE_ORDER: Page[] = [...PLAY_PAGES, ...STUDIO_PAGES, "settings"];
export type Mode = "play" | "studio";

export interface AvatarOpen {
  /** pick an outfit for this game */
  forGame?: { placeId: number; name: string };
  /** dress like this user */
  likeUser?: { id: number; name: string };
  /** a look from a shared link (base64url data) */
  shared?: string;
}

interface Toast {
  id: number;
  text: string;
  kind: "ok" | "info" | "error";
  /** a button on the toast ("Undo") */
  action?: { label: string; run: () => void; hint?: string };
  /** playing its leaving animation */
  leaving?: boolean;
}

interface ConfirmReq {
  text: string;
  resolve: (ok: boolean) => void;
}

export interface MenuItem {
  label: string;
  icon?: string;
  danger?: boolean;
  onClick: () => void;
}

interface Store {
  settings: Settings | null;
  lang: "ru" | "en";
  t: (key: Key, vars?: Record<string, string | number>) => string;
  L: (ru: string, en: string) => string;
  /**
   * Saves settings. A change the player made shows a toast with "Undo" (Ctrl+Z works too);
   * `label` says what changed, `silent` skips both (changes made by the launcher itself).
   */
  update: (patch: Partial<Settings>, opts?: { label?: string; silent?: boolean }) => Promise<void>;
  /** puts something done outside the settings (a wish removed, a watch stopped) on the undo list */
  remember: (label: string, undo: () => Promise<unknown> | void, redo?: () => Promise<unknown> | void) => void;
  status: Status | null;
  refreshStatus: () => Promise<void>;
  launch: LaunchState;
  page: Page;
  prevPage: Page;
  go: (p: Page) => void;
  /** place opened in the Games tab (server list), null = list of games */
  openGame: number | null;
  showGame: (placeId: number | null) => void;
  /** a catalog mod the AniBlox site asked to show (aniblox://mod/<id>) */
  focusMod: string | null;
  /** a mod set opened from a link (base64url data), shown over the Mods page */
  sharedSet: string | null;
  setSharedSet: (data: string | null) => void;
  setFocusMod: (id: string | null) => void;
  account: Account | null;
  setAccount: (a: Account | null) => void;
  menu: { x: number; y: number; items: MenuItem[] } | null;
  openMenu: (e: { clientX: number; clientY: number; preventDefault: () => void }, items: MenuItem[]) => void;
  closeMenu: () => void;
  isFavorite: (placeId: number) => boolean;
  toggleFavorite: (g: FavGame) => void;
  appUpdate: AppUpdate | null;
  heroImage: string | null;
  splashImage: string | null;
  refreshImages: () => void;
  toasts: Toast[];
  toast: (text: string, kind?: Toast["kind"], action?: Toast["action"]) => void;
  fail: (e: unknown) => void;
  confirm: (text: string) => Promise<boolean>;
  confirmReq: ConfirmReq | null;
  closeConfirm: (ok: boolean) => void;
  mode: Mode;
  /** switches the launcher between play and Studio mode (installs Studio first if asked) */
  switchMode: (m: Mode) => Promise<void>;
  /** Studio is being installed: the install window is open */
  studioInstall: boolean;
  setStudioInstall: (on: boolean) => void;
  /** avatar editor: null = closed */
  avatar: AvatarOpen | null;
  openAvatar: (o?: AvatarOpen) => void;
  closeAvatar: () => void;
  /** friends window: null = closed, 0 = the list, an id = that person's profile */
  people: number | null;
  openPeople: (userId?: number) => void;
  closePeople: () => void;
}

const Ctx = createContext<Store | null>(null);

const idle: LaunchState = { phase: "idle", progress: null, game: null, error: null, fromLink: false };

// where the last click was: a theme change grows from there
const lastClick = { x: innerWidth / 2, y: innerHeight / 2 };
if (typeof window !== "undefined") {
  window.addEventListener("pointerdown", (e) => { lastClick.x = e.clientX; lastClick.y = e.clientY; }, { capture: true, passive: true });
}

/** What a settings change was, for the undo toast. */
function describeChange(keys: string[], before: Settings, next: Settings, lang: "ru" | "en"): string {
  const ru = lang === "ru";
  const NAMES: Record<string, [string, string]> = {
    theme: ["Тема", "Theme"], glass: ["Стекло", "Glass"], mini: ["AniBlox Mini", "AniBlox Mini"], lang: ["Язык", "Language"], splashStyle: ["Окно загрузки", "Loading window"],
    sounds: ["Звуки интерфейса", "Interface sounds"], animations: ["Анимации", "Animations"], closeToTray: ["Сворачивание в трей", "Close to tray"],
    autostart: ["Запуск с Windows", "Start with Windows"], closeRobloxFully: ["Закрывать Roblox полностью", "Close Roblox fully"],
    autoClean: ["Автоочистка", "Auto clean"], autoUpdate: ["Автообновление", "Auto update"], customTheme: ["Своя тема", "Custom theme"],
    notify: ["Уведомления", "Notifications"], discord: ["Статус в Discord", "Discord status"], mods: ["Моды", "Mods"],
    favorites: ["Избранное", "Favourites"], folders: ["Папки", "Folders"], homeSlots: ["Главная", "Home"], addedGames: ["Игры", "Games"],
    joinFriends: ["Доступ друзей", "Friends' access"], heroGame: ["Игра на главной", "Home game"], multiInstance: ["Несколько окон Roblox", "Multiple Roblox windows"],
    channel: ["Канал Roblox", "Roblox channel"], hotkeys: ["Горячие клавиши", "Hotkeys"],
  };
  // parts of grouped settings (mods, notifications, Discord status, custom theme)
  const PARTS: Record<string, [string, string]> = {
    cursor: ["Курсор", "Cursor"], shiftLock: ["Курсор шифт-лока", "Shift-lock cursor"], font: ["Шрифт", "Font"], emoji: ["Эмодзи", "Emoji"],
    deathSound: ["Звук смерти", "Death sound"], friends: ["Уведомления о друзьях", "Friend pop-ups"], enabled: ["Включено", "Enabled"],
    accent: ["Цвет акцента", "Accent colour"], bg: ["Цвет фона", "Background colour"], showServer: ["Регион сервера", "Server region"],
  };
  const k = keys[0];
  const [nr, ne] = NAMES[k] ?? ["Настройка", "Setting"];
  const get = (o: Settings, key: string) => (o as unknown as Record<string, unknown>)[key];
  const onOff = (name: string, v: boolean) => (ru ? `${name}: ${v ? "вкл" : "выкл"}` : `${name}: ${v ? "on" : "off"}`);
  const v = get(next, k);
  if (keys.length === 1 && typeof v === "boolean") return onOff(ru ? nr : ne, v);
  const old = get(before, k);
  if (keys.length === 1 && v && old && typeof v === "object" && !Array.isArray(v)) {
    const changed = Object.keys(v).filter((x) => JSON.stringify((v as Record<string, unknown>)[x]) !== JSON.stringify((old as Record<string, unknown>)[x]));
    if (changed.length === 1) {
      const sub = changed[0];
      const sv = (v as Record<string, unknown>)[sub];
      const [pr, pe] = PARTS[sub] ?? [nr, ne];
      if (typeof sv === "boolean") return onOff(ru ? pr : pe, sv);
      return ru ? `${pr}: изменено` : `${pe}: changed`;
    }
  }
  return ru ? `${nr}: изменено` : `${ne}: changed`;
}

const savedPage: Page = (() => {
  try {
    const p = localStorage.getItem("aniblox.page") as Page | null;
    return p && PAGE_ORDER.includes(p) ? p : "home";
  } catch {
    return "home";
  }
})();

export function StoreProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [launch, setLaunch] = useState<LaunchState>(idle);
  // the launcher opens on the page it was closed on
  const [page, setPage] = useState<Page>(savedPage);
  const [prevPage, setPrevPage] = useState<Page>("home");
  const [openGame, setOpenGame] = useState<number | null>(null);
  const [focusMod, setFocusMod] = useState<string | null>(null);
  const [sharedSet, setSharedSet] = useState<string | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [menu, setMenu] = useState<Store["menu"]>(null);
  const [appUpdate, setAppUpdate] = useState<AppUpdate | null>(null);
  const [heroImage, setHeroImage] = useState<string | null>(null);
  const [splashImage, setSplashImage] = useState<string | null>(null);
  const refreshImages = useCallback(() => {
    api.getImage("hero").then(setHeroImage).catch(() => {});
    api.getImage("splash").then(setSplashImage).catch(() => {});
  }, []);
  const openMenu = useCallback<Store["openMenu"]>((e, items) => {
    e.preventDefault();
    setMenu({ x: e.clientX, y: e.clientY, items });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);
  const pageRef = useRef<Page>(savedPage);
  const go = useCallback((p: Page) => {
    if (pageRef.current === p) return;
    setPrevPage(pageRef.current);
    pageRef.current = p;
    setPage(p);
    sfx.tab();
  }, []);
  useEffect(() => {
    try { localStorage.setItem("aniblox.page", page); } catch { /* storage may be off */ }
  }, [page]);
  const showGame = useCallback((placeId: number | null) => {
    setOpenGame(placeId);
    if (placeId != null) go("games");
  }, [go]);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirmReq, setConfirmReq] = useState<ConfirmReq | null>(null);
  const [studioInstall, setStudioInstall] = useState(false);
  const [people, setPeople] = useState<number | null>(null);
  const [avatar, setAvatar] = useState<AvatarOpen | null>(null);
  const openAvatar = useCallback((o?: AvatarOpen) => { setPeople(null); setAvatar(o ?? {}); }, []);
  const closeAvatar = useCallback(() => setAvatar(null), []);
  const openAvatarRef = useRef(openAvatar);
  openAvatarRef.current = openAvatar;
  const openPeople = useCallback((userId?: number) => setPeople(userId ?? 0), []);
  const closePeople = useCallback(() => setPeople(null), []);
  const nextId = useRef(1);

  const lang = resolveLang(settings?.lang ?? "auto");
  const t = useCallback((key: Key, vars?: Record<string, string | number>) => translate(lang, key, vars), [lang]);
  const L = useCallback((ru: string, en: string) => (lang === "ru" ? ru : en), [lang]);

  const dropToast = useCallback((id: number) => {
    setToasts((x) => x.map((y) => (y.id === id ? { ...y, leaving: true } : y)));
    setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 320);
  }, []);
  const toast = useCallback((text: string, kind: Toast["kind"] = "info", action?: Toast["action"]) => {
    const id = nextId.current++;
    let dup = false;
    // the same message already on screen isn't stacked again; an undo toast replaces the previous one
    setToasts((x) => {
      dup = !action && x.some((y) => y.text === text && !y.leaving);
      const rest = action ? x.map((y) => (y.action && !y.leaving ? { ...y, leaving: true } : y)) : x;
      if (action) setTimeout(() => setToasts((z) => z.filter((y) => !(y.action && y.leaving && y.id !== id))), 320);
      return dup ? x : [...rest, { id, text, kind, action: action && { ...action, run: () => { dropToast(id); action.run(); } } }];
    });
    setTimeout(() => dropToast(id), kind === "error" ? 7000 : action ? 6000 : 3500);
    if (kind === "error") sfx.error();
    else if (kind === "ok") sfx.ok();
  }, []);
  const fail = useCallback((e: unknown) => toast(errText(e), "error"), [toast]);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await api.status());
    } catch (e) {
      fail(e);
    }
  }, [fail]);

  useEffect(() => {
    api.getSettings().then(setSettings).catch(fail);
    api.launchState().then(setLaunch).catch(() => {});
    api.account().then(setAccount).catch(() => {});
    refreshImages();
    const offAcc = listen<Account | null>("account", (e) => setAccount(e.payload));
    // the tray can switch the mode too
    const offMode = listen("mode", () => void api.getSettings().then(setSettings).catch(() => {}));
    // settings changed outside this window (the overlay moved in the game)
    const offReload = listen("settings:reload", () => void api.getSettings().then(setSettings).catch(() => {}));
    // a link from the site: a catalog mod in view, or a shared mod set over the Mods page
    const showMod = (link: string | null) => {
      if (!link) return;
      const [kind, ...rest] = link.split("/");
      const body = rest.join("/");
      if (kind === "outfit") return openAvatarRef.current({ shared: body });
      if (kind === "mod") setFocusMod(body);
      else if (kind === "set") setSharedSet(body);
      else return;
      go("mods");
    };
    void api.modsCatalogPending().then(showMod).catch(() => {});
    const offMod = listen<string>("open-mod", () => void api.modsCatalogPending().then(showMod).catch(() => {}));
    void refreshStatus();
    const off = listen<LaunchState>("launch", (e) => {
      setLaunch(e.payload);
      if (e.payload.phase === "done" || e.payload.phase === "idle" || e.payload.phase === "error") void refreshStatus();
    });
    // Roblox may start or close on its own: keep the status fresh
    // (only while the window is shown: hidden in the tray, nobody looks at it)
    const timer = setInterval(() => { if (!document.hidden) void refreshStatus(); }, 8000);
    const onShow = () => { if (!document.hidden) void refreshStatus(); };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      void off.then((f) => f());
      void offAcc.then((f) => f());
      void offMode.then((f) => f());
      void offReload.then((f) => f());
      void offMod.then((f) => f());
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [fail, refreshStatus, refreshImages, go]);

  // a new AniBlox on GitHub? AniBlox itself checks a few seconds after start; the window asks
  // what it found (now and then, since the check may finish after the window opened)
  useEffect(() => {
    if (window.location.hash) return; // only the launcher window shows it
    const ask = () => void api.appUpdateFound().then(setAppUpdate).catch(() => {});
    ask();
    const timer = setInterval(ask, 30000);
    const first = setTimeout(ask, 9000);
    return () => { clearInterval(timer); clearTimeout(first); };
  }, []);

  const themeKey = useRef("");
  useEffect(() => {
    if (!settings) return;
    // a new theme spreads out in a circle from where the player clicked
    const key = JSON.stringify([settings.theme, settings.customTheme]);
    const changed = themeKey.current !== "" && themeKey.current !== key;
    themeKey.current = key;
    const paint = () => applyTheme(settings.theme, settings.customTheme, settings.mode === "studio");
    const vt = (document as Document & { startViewTransition?: (cb: () => void) => unknown }).startViewTransition;
    if (changed && vt && settings.animations && document.hasFocus()) {
      const root = document.documentElement;
      const r = Math.hypot(Math.max(lastClick.x, innerWidth - lastClick.x), Math.max(lastClick.y, innerHeight - lastClick.y));
      root.style.setProperty("--tx", `${lastClick.x}px`);
      root.style.setProperty("--ty", `${lastClick.y}px`);
      root.style.setProperty("--tr", `${Math.ceil(r)}px`);
      vt.call(document, paint);
    } else {
      paint();
    }
    // the Discord cards take the theme's colour
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
    if (/^#[0-9a-f]{6}$/i.test(accent)) void api.hooksColor(accent).catch(() => {});
    // the next window opens in this background straight away, with no white flash
    const bg = getComputedStyle(document.body).backgroundColor.match(/\d+/g);
    if (bg && bg.length >= 3 && (bg.length < 4 || bg[3] !== "0")) {
      void api.windowBg("#" + bg.slice(0, 3).map((n) => (+n).toString(16).padStart(2, "0")).join("")).catch(() => {});
    }
    document.documentElement.dataset.motion = settings.animations ? "on" : "off";
    // Mini has no glass: the same solid panels as with glass turned off
    document.documentElement.classList.toggle("no-glass", !settings.glass || !!settings.mini);
    document.documentElement.classList.toggle("is-mini", !!settings.mini);
    setSoundsEnabled(settings.sounds);
    document.documentElement.lang = lang;
    void api.trayLang(lang).catch(() => {});
  }, [settings, lang]);

  // ---- undo: every change the player makes can be taken back (the toast's button, or Ctrl+Z) ----
  const settingsRef = useRef<Settings | null>(null);
  settingsRef.current = settings;
  type Step = { label: string; undo: () => Promise<unknown> | void; redo?: () => Promise<unknown> | void; sig?: string; at?: number; after?: Partial<Settings> };
  const undoStack = useRef<Step[]>([]);
  // what was undone, to bring back (Ctrl+Y / Ctrl+Shift+Z / Ctrl+X); a new change clears it
  const redoStack = useRef<Step[]>([]);
  const langRef = useRef(lang);
  langRef.current = lang;
  const redoRef = useRef<() => Promise<void>>(async () => {});
  const undoLast = useCallback(async () => {
    const last = undoStack.current.pop();
    if (!last) return;
    setToasts((x) => x.map((y) => (y.action ? { ...y, leaving: true } : y)));
    try {
      await last.undo();
      sfx.tab();
      const ru = langRef.current === "ru";
      if (last.redo) {
        redoStack.current.push(last);
        toast(ru ? `Отменено: ${last.label}` : `Undone: ${last.label}`, "info", { label: ru ? "Вернуть" : "Redo", hint: "Ctrl+Y", run: () => void redoRef.current() });
      } else toast(ru ? `Отменено: ${last.label}` : `Undone: ${last.label}`, "info");
    } catch (e) {
      fail(e);
    }
  }, [toast, fail]);
  const push = useCallback((step: Step) => {
    undoStack.current.push(step);
    if (undoStack.current.length > 40) undoStack.current.shift();
    toast(step.label, "ok", { label: langRef.current === "ru" ? "Отменить" : "Undo", hint: "Ctrl+Z", run: () => void undoLast() });
  }, [toast, undoLast]);
  const redoLast = useCallback(async () => {
    const step = redoStack.current.pop();
    if (!step?.redo) return;
    setToasts((x) => x.map((y) => (y.action ? { ...y, leaving: true } : y)));
    try {
      await step.redo();
      sfx.tab();
      // back on the undo list, so it can be undone again
      push(step);
    } catch (e) {
      fail(e);
    }
  }, [push, fail]);
  redoRef.current = redoLast;
  const remember = useCallback((label: string, undo: () => Promise<unknown> | void, redo?: () => Promise<unknown> | void) => {
    redoStack.current = [];
    push({ label, undo, redo });
  }, [push]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const undo = e.code === "KeyZ" && !e.shiftKey;
      const redo = (e.code === "KeyY" && !e.shiftKey) || (e.code === "KeyZ" && e.shiftKey) || (e.code === "KeyX" && !e.shiftKey);
      if (!undo && !redo) return;
      // in a text field these keys are that field's own (undo, cut…)
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (undo && undoStack.current.length) {
        e.preventDefault();
        void undoLast();
      } else if (redo && redoStack.current.length) {
        e.preventDefault();
        void redoLast();
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [undoLast, redoLast]);

  const update = useCallback(
    async (patch: Partial<Settings>, opts?: { label?: string; silent?: boolean }) => {
      const before = settingsRef.current;
      const keys = Object.keys(patch) as (keyof Settings)[];
      try {
        const next = await api.setSettings(patch);
        setSettings(next);
        if (opts?.silent || !before || !keys.length) return;
        const prev = Object.fromEntries(keys.map((k) => [k, (before as unknown as Record<string, unknown>)[k] ?? null])) as Partial<Settings>;
        if (keys.every((k) => JSON.stringify(prev[k]) === JSON.stringify(next[k]))) return;
        const label = opts?.label ?? describeChange(keys, before, next, langRef.current);
        // a slider or colour picker sends many changes in a row: one undo takes them all back
        const sig = keys.join(",") + "|" + label;
        const after = Object.fromEntries(keys.map((k) => [k, (next as unknown as Record<string, unknown>)[k] ?? null])) as Partial<Settings>;
        const last = undoStack.current[undoStack.current.length - 1];
        if (last?.sig === sig && Date.now() - (last.at ?? 0) < 1500) {
          last.at = Date.now();
          last.after = after;
          return;
        }
        const step: Step = { label, sig, at: Date.now(), after, undo: async () => setSettings(await api.setSettings(prev)) };
        step.redo = async () => setSettings(await api.setSettings(step.after!));
        redoStack.current = [];
        push(step);
      } catch (e) {
        fail(e);
      }
    },
    [fail, push],
  );

  const isFavorite = useCallback((placeId: number) => !!settings?.favorites.some((f) => f.placeId === placeId), [settings]);
  const toggleFavorite = useCallback(
    (g: FavGame) => {
      if (!settings) return;
      const has = settings.favorites.some((f) => f.placeId === g.placeId);
      const name = g.name || `Place ${g.placeId}`;
      void update({ favorites: has ? settings.favorites.filter((f) => f.placeId !== g.placeId) : [g, ...settings.favorites] }, {
        label: lang === "ru" ? (has ? `«${name}» убрана из избранного` : `«${name}» в избранном`) : has ? `"${name}" removed from favourites` : `"${name}" added to favourites`,
      });
    },
    [settings, update, lang],
  );

  const confirm = useCallback((text: string) => new Promise<boolean>((resolve) => setConfirmReq({ text, resolve })), []);
  const closeConfirm = useCallback(
    (ok: boolean) => {
      confirmReq?.resolve(ok);
      setConfirmReq(null);
    },
    [confirmReq],
  );

  const mode: Mode = settings?.mode === "studio" ? "studio" : "play";
  // the page always belongs to the current mode (settings are shared)
  useEffect(() => {
    if (!settings) return;
    const pages: Page[] = mode === "studio" ? STUDIO_PAGES : PLAY_PAGES;
    if (pageRef.current !== "settings" && !pages.includes(pageRef.current)) {
      setPrevPage(pageRef.current);
      pageRef.current = pages[0];
      setPage(pages[0]);
    }
  }, [mode, settings]);

  const switchMode = useCallback(async (m: Mode) => {
    if (m === "studio") {
      const st = await studio.status().catch(() => null);
      if (st && !st.installed) {
        const ok = await new Promise<boolean>((resolve) =>
          setConfirmReq({
            text: lang === "ru"
              ? "Roblox Studio не установлена. Установить? Скачается около 1 ГБ, установку проведёт официальный установщик Roblox."
              : "Roblox Studio isn't installed. Install it? About 1 GB will download; Roblox's official installer does the setup.",
            resolve,
          }),
        );
        if (!ok) return;
        setStudioInstall(true);
        return; // the install window switches the mode once Studio is there
      }
    }
    sfx.tab();
    await update({ mode: m }, { silent: true });
  }, [lang, update]);

  const value: Store = {
    settings, lang, t, L, update, status, refreshStatus, launch, page, prevPage, go, openGame, showGame, focusMod, setFocusMod, sharedSet, setSharedSet, account, setAccount,
    remember, menu, openMenu, closeMenu, isFavorite, toggleFavorite, appUpdate, heroImage, splashImage, refreshImages,
    toasts, toast, fail, confirm, confirmReq, closeConfirm, mode, switchMode, studioInstall, setStudioInstall, people, openPeople, closePeople, avatar, openAvatar, closeAvatar,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error("useStore outside StoreProvider");
  return s;
}

export function phaseText(t: Store["t"], l: LaunchState): string {
  if (!l.phase || l.phase === "idle" || l.phase === "cancelled") return "";
  const key = `phase.${l.phase}` as Key;
  const pct = l.progress != null && (l.phase === "download" || l.phase === "extract") ? ` ${Math.round(l.progress * 100)}%` : "";
  return t(key) + pct;
}

export function isBusy(l: LaunchState): boolean {
  return ["check", "download", "extract", "flags", "theme", "mods", "avatar", "start"].includes(l.phase);
}
