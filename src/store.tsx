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
}

interface Toast {
  id: number;
  text: string;
  kind: "ok" | "info" | "error";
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
  update: (patch: Partial<Settings>) => Promise<void>;
  status: Status | null;
  refreshStatus: () => Promise<void>;
  launch: LaunchState;
  page: Page;
  prevPage: Page;
  go: (p: Page) => void;
  /** place opened in the Games tab (server list), null = list of games */
  openGame: number | null;
  showGame: (placeId: number | null) => void;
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
  toast: (text: string, kind?: Toast["kind"]) => void;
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

export function StoreProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [launch, setLaunch] = useState<LaunchState>(idle);
  const [page, setPage] = useState<Page>("home");
  const [prevPage, setPrevPage] = useState<Page>("home");
  const [openGame, setOpenGame] = useState<number | null>(null);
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
  const pageRef = useRef<Page>("home");
  const go = useCallback((p: Page) => {
    if (pageRef.current === p) return;
    setPrevPage(pageRef.current);
    pageRef.current = p;
    setPage(p);
    sfx.tab();
  }, []);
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
  const openPeople = useCallback((userId?: number) => setPeople(userId ?? 0), []);
  const closePeople = useCallback(() => setPeople(null), []);
  const nextId = useRef(1);

  const lang = resolveLang(settings?.lang ?? "auto");
  const t = useCallback((key: Key, vars?: Record<string, string | number>) => translate(lang, key, vars), [lang]);
  const L = useCallback((ru: string, en: string) => (lang === "ru" ? ru : en), [lang]);

  const toast = useCallback((text: string, kind: Toast["kind"] = "info") => {
    const id = nextId.current++;
    let dup = false;
    // the same message already on screen isn't stacked again
    setToasts((x) => {
      dup = x.some((y) => y.text === text && !y.leaving);
      return dup ? x : [...x, { id, text, kind }];
    });
    setTimeout(() => {
      setToasts((x) => x.map((y) => (y.id === id ? { ...y, leaving: true } : y)));
      setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 320);
    }, kind === "error" ? 7000 : 3500);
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
    void refreshStatus();
    const off = listen<LaunchState>("launch", (e) => {
      setLaunch(e.payload);
      if (e.payload.phase === "done" || e.payload.phase === "idle" || e.payload.phase === "error") void refreshStatus();
    });
    // Roblox may start or close on its own: keep the status fresh
    const timer = setInterval(() => void refreshStatus(), 8000);
    return () => {
      void off.then((f) => f());
      void offAcc.then((f) => f());
      void offMode.then((f) => f());
      clearInterval(timer);
    };
  }, [fail, refreshStatus, refreshImages]);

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

  useEffect(() => {
    if (!settings) return;
    applyTheme(settings.theme, settings.customTheme, settings.mode === "studio");
    document.documentElement.dataset.motion = settings.animations ? "on" : "off";
    document.documentElement.classList.toggle("no-glass", !settings.glass);
    setSoundsEnabled(settings.sounds);
    document.documentElement.lang = lang;
    void api.trayLang(lang).catch(() => {});
  }, [settings, lang]);

  const update = useCallback(
    async (patch: Partial<Settings>) => {
      try {
        setSettings(await api.setSettings(patch));
      } catch (e) {
        fail(e);
      }
    },
    [fail],
  );

  const isFavorite = useCallback((placeId: number) => !!settings?.favorites.some((f) => f.placeId === placeId), [settings]);
  const toggleFavorite = useCallback(
    (g: FavGame) => {
      if (!settings) return;
      const has = settings.favorites.some((f) => f.placeId === g.placeId);
      void update({ favorites: has ? settings.favorites.filter((f) => f.placeId !== g.placeId) : [g, ...settings.favorites] });
    },
    [settings, update],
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
    await update({ mode: m });
  }, [lang, update]);

  const value: Store = {
    settings, lang, t, L, update, status, refreshStatus, launch, page, prevPage, go, openGame, showGame, account, setAccount,
    menu, openMenu, closeMenu, isFavorite, toggleFavorite, appUpdate, heroImage, splashImage, refreshImages,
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
  if (!l.phase || l.phase === "idle") return "";
  const key = `phase.${l.phase}` as Key;
  const pct = l.progress != null && (l.phase === "download" || l.phase === "extract") ? ` ${Math.round(l.progress * 100)}%` : "";
  return t(key) + pct;
}

export function isBusy(l: LaunchState): boolean {
  return ["check", "download", "extract", "flags", "mods", "avatar", "start"].includes(l.phase);
}
