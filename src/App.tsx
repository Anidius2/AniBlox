import { lazy, Suspense, useCallback, useEffect, useMemo, useLayoutEffect, useRef, useState } from "react";
import { DragGhost } from "./drag";
import { FolderView } from "./pages/Folders";
import { openPalette, Palette } from "./components/Palette";
import { WhatsNew } from "./components/WhatsNew";
import { SessionSummary } from "./components/SessionReport";
import { LinksAsk } from "./components/LinksAsk";
import { ImportAsk } from "./components/ImportAsk";
import { Bell } from "./components/Bell";
import { SelectionBar } from "./components/SelectionBar";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { api, errText, studio, type Accounts, type StudioInstallProgress, type StudioStatus, verText } from "./api";
import { isBusy, phaseText, PAGE_ORDER, PLAY_PAGES, STUDIO_PAGES, useStore, type Page } from "./store";
import { Icon } from "./components/Icon";
import { Blocks, Brandmark } from "./components/Blocks";
import type { Key } from "./i18n";
import { Home } from "./pages/Home";
// the start page comes with the launcher; the rest load just after it, while nobody is clicking yet
const parts = {
  games: () => import("./pages/Games"),
  flags: () => import("./pages/FastFlags"),
  settings: () => import("./pages/Settings"),
  mods: () => import("./pages/Mods"),
  activity: () => import("./pages/Activity"),
  projects: () => import("./pages/StudioProjects"),
  more: () => import("./pages/StudioMore"),
  people: () => import("./pages/People"),
  avatar: () => import("./pages/Avatar"),
};
const Games = lazy(() => parts.games().then((m) => ({ default: m.Games })));
const FastFlags = lazy(() => parts.flags().then((m) => ({ default: m.FastFlags })));
const SettingsPage = lazy(() => parts.settings().then((m) => ({ default: m.SettingsPage })));
const Mods = lazy(() => parts.mods().then((m) => ({ default: m.Mods })));
const Activity = lazy(() => parts.activity().then((m) => ({ default: m.Activity })));
const Projects = lazy(() => parts.projects().then((m) => ({ default: m.Projects })));
const Plugins = lazy(() => parts.more().then((m) => ({ default: m.Plugins })));
const Safety = lazy(() => parts.more().then((m) => ({ default: m.Safety })));
const Tools = lazy(() => parts.more().then((m) => ({ default: m.Tools })));
const StudioActivity = lazy(() => parts.more().then((m) => ({ default: m.StudioActivity })));
const People = lazy(() => parts.people().then((m) => ({ default: m.People })));
const AvatarEditor = lazy(() => parts.avatar().then((m) => ({ default: m.AvatarEditor })));

/** After the first frame, the other pages are read in the background, so opening one is instant. */
function usePreload() {
  useEffect(() => {
    const idle = (window as { requestIdleCallback?: (f: () => void) => number }).requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 1200));
    // AniBlox Mini reads only its own pages; the rest wait until they're opened
    const mini = () => document.documentElement.classList.contains("is-mini");
    const pick = () => (mini() ? [parts.games, parts.mods, parts.settings] : Object.values(parts));
    const id = window.setTimeout(() => idle(() => pick().forEach((p) => void p().catch(() => {}))), 600);
    return () => window.clearTimeout(id);
  }, []);
}
import { useOutsideClose, usePresence } from "./presence";

const tabs: Array<{ page: Page; icon: string; key: Key }> = [
  { page: "home", icon: "home", key: "nav.home" },
  { page: "games", icon: "games", key: "nav.games" },
  { page: "flags", icon: "flags", key: "nav.flags" },
  { page: "mods", icon: "mods", key: "nav.mods" },
  { page: "activity", icon: "activity", key: "nav.activity" },
];

/** Pages AniBlox Mini keeps. */
export const MINI_PAGES: Page[] = ["home", "games", "mods"];

const studioTabs: Array<{ page: Page; icon: string; ru: string; en: string }> = [
  { page: "projects", icon: "box", ru: "Проекты", en: "Projects" },
  { page: "plugins", icon: "plug", ru: "Плагины", en: "Plugins" },
  { page: "safety", icon: "shield", ru: "Защита", en: "Safety" },
  { page: "tools", icon: "wrench", ru: "Инструменты", en: "Tools" },
  { page: "sactivity", icon: "activity", ru: "Активность", en: "Activity" },
];

/** Page tabs with a highlight that slides from tab to tab. */
function Tabs() {
  const { t, L, page, go, mode, settings } = useStore();
  const mini = !!settings?.mini && mode !== "studio";
  const list = mode === "studio" ? studioTabs.map((x) => ({ ...x, label: L(x.ru, x.en) })) : tabs.filter((x) => !mini || MINI_PAGES.includes(x.page)).map((x) => ({ ...x, label: t(x.key) }));
  const wrap = useRef<HTMLElement | null>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const el = wrap.current?.querySelector<HTMLElement>(`[data-page="${page}"]`);
      setPill(el ? { x: el.offsetLeft, w: el.offsetWidth } : null);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [page, t, mode, mini]);
  return (
    <nav className="tabs" ref={wrap} aria-label="AniBlox" key={mode}>
      <span className={`tabs__pill ${pill ? "" : "tabs__pill--off"}`} style={pill ? { transform: `translateX(${pill.x}px)`, width: pill.w } : undefined} />
      {list.map((n, i) => (
        <button key={n.page} data-page={n.page} style={{ ["--i" as string]: i }} className={`tab ${page === n.page ? "tab--on" : ""}`} onClick={() => go(n.page)} aria-current={page === n.page ? "page" : undefined}>
          <Icon name={n.icon} size={17} />
          <span>{n.label}</span>
        </button>
      ))}
    </nav>
  );
}

function AccountChip() {
  const { account, L, fail, confirm, openPeople, openAvatar } = useStore();
  const [menu, setMenu] = useState(false);
  const [all, setAll] = useState<Accounts | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const pop = usePresence(menu, 160);
  const close = useCallback(() => setMenu(false), []);
  useOutsideClose(menu, box, close);
  useEffect(() => {
    if (menu) void api.accounts().then(setAll).catch(() => {});
  }, [menu]);
  if (!account) {
    return (
      <button className="signin" onClick={() => void api.login().catch(fail)}>
        <Icon name="user" size={16} /> {L("Войти", "Sign in")}
      </button>
    );
  }
  const others = all?.list.filter((a) => a.id !== account.id) ?? [];
  return (
    <div className="acct" ref={box}>
      <button key={account.id} className="acct__btn acct__btn--in" onClick={() => setMenu((m) => !m)} title={`@${account.name}`}>
        {account.avatar ? <img src={account.avatar} alt="" /> : <span className="acct__ph" />}
        <span className="acct__name ellipsis">{account.displayName || account.name}</span>
      </button>
      {pop.shown && (
        <div className={`menu menu--acct ${pop.leaving ? "is-leaving" : ""}`}>
          <div className="menu__head">
            {account.avatar ? <img src={account.avatar} alt="" /> : <span className="acct__ph" />}
            <div className="grow">
              <div className="strong">{account.displayName}</div>
              <div className="muted small">@{account.name}</div>
            </div>
            <Icon name="check" size={16} />
          </div>
          <button className="menu__item" onClick={() => { setMenu(false); openPeople(account.id); }}>
            <Icon name="user" size={16} /> {L("Мой профиль", "My profile")}
          </button>
          <button className="menu__item" onClick={() => { setMenu(false); openPeople(); }}>
            <Icon name="users" size={16} /> {L("Друзья", "Friends")}
          </button>
          <button className="menu__item" onClick={() => { setMenu(false); openAvatar(); }}>
            <Icon name="smile" size={16} /> {L("Аватар", "Avatar")}
          </button>
          <div className="menu__sep" />
          {others.map((a) => (
            <button key={a.id} className="menu__item menu__acc" onClick={() => { setMenu(false); void api.switchAccount(a.id).catch(fail); }}>
              {a.avatar ? <img src={a.avatar} alt="" /> : <span className="acct__ph" />}
              <span className="grow ellipsis">{a.displayName || a.name}</span>
            </button>
          ))}
          <button className="menu__item" onClick={() => { setMenu(false); void api.login().catch(fail); }}>
            <Icon name="plus" size={16} /> {L("Добавить аккаунт", "Add account")}
          </button>
          <div className="menu__sep" />
          <button className="menu__item menu__item--danger" onClick={async () => {
            setMenu(false);
            if (await confirm(L(`Выйти из аккаунта ${account.displayName}?`, `Sign out of ${account.displayName}?`))) void api.logout().catch(fail);
          }}>
            <Icon name="logout" size={16} /> {L("Выйти из этого аккаунта", "Sign out of this account")}
          </button>
        </div>
      )}
    </div>
  );
}

/** Right-click menu, drawn where the click was. Closes on any press elsewhere (a drag too). */
function ContextMenu() {
  const { menu, closeMenu } = useStore();
  const { shown, leaving } = usePresence(menu, 150);
  const ref = useRef<HTMLDivElement | null>(null);
  useOutsideClose(!!menu, ref, closeMenu);
  if (!shown) return null;
  const x = Math.min(shown.x, window.innerWidth - 240);
  const y = Math.min(shown.y, window.innerHeight - shown.items.length * 40 - 20);
  return (
    <div ref={ref} key={`${shown.x},${shown.y}`} className={`menu ctx ${leaving ? "is-leaving" : ""}`} style={{ left: x, top: y }} onContextMenu={(e) => e.preventDefault()}>
      {shown.items.map((it, i) => (
        <button key={it.label} className={`menu__item ${it.danger ? "menu__item--danger" : ""}`} style={{ ["--i" as string]: i }} onClick={() => { closeMenu(); it.onClick(); }}>
          {it.icon && <Icon name={it.icon} size={16} />} {it.label}
        </button>
      ))}
    </div>
  );
}

/** Top-left switch: play mode ↔ Studio mode. Dark like the theme; lights up in Studio mode. */
function ModeSwitch() {
  const { mode, switchMode, L, fail } = useStore();
  const on = mode === "studio";
  const label = on ? L("Режим Studio. Клик — вернуться к играм", "Studio mode. Click to return to games") : L("Режим Studio", "Studio mode");
  return (
    <button className={`modesw ${on ? "modesw--on" : ""}`} role="switch" aria-checked={on} aria-label={label} title={label}
      onClick={() => void switchMode(on ? "play" : "studio").catch(fail)}>
      <span className="modesw__knob" />
    </button>
  );
}

/** "Studio" under the name; slides in and out with the mode. */
function StudioWord() {
  const { mode } = useStore();
  return <span className={`brand__studio ${mode === "studio" ? "brand__studio--on" : ""}`} aria-hidden={mode !== "studio"}>Studio</span>;
}

/** Moving the window by the top bar. Windows' own drag starts on a plain click too and
 *  hides the cursor for a moment, so here the drag starts only once the mouse really moves. */
function useWindowDrag() {
  const win = getCurrentWindow();
  const interactive = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.("button, a, input, select, textarea, [role=switch]");
  return {
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button !== 0 || e.detail > 1 || interactive(e.target)) return;
      const x = e.clientX, y = e.clientY;
      const move = (m: MouseEvent) => {
        if (Math.abs(m.clientX - x) + Math.abs(m.clientY - y) < 4) return;
        stop();
        void win.startDragging().catch(() => {});
      };
      const stop = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", stop); };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", stop);
    },
    onDoubleClick: (e: React.MouseEvent) => {
      if (!interactive(e.target)) void win.toggleMaximize().catch(() => {});
    },
  };
}

function TopBar() {
  const { t, L, page, go, status, settings } = useStore();
  const mini = !!settings?.mini;
  const win = getCurrentWindow();
  const drag = useWindowDrag();
  return (
    <header className="top" onMouseDown={drag.onMouseDown} onDoubleClick={drag.onDoubleClick}>
      <div className="top__brand">
        <div className="brand__col">
          <Brandmark />
          <span className="mini-x"><ModeSwitch /></span>
        </div>
        <div className="brand__col brand__col--text">
          <span>AniBlox{(mini || status?.test) && (
            // Mini and the test build can both be on: two marks side by side, Mini filled, Test outlined
            <span className="brand__tags">
              {mini && <b className="brand__test brand__test--mini">MINI</b>}
              {status?.test && <b className={`brand__test ${mini ? "brand__test--line" : ""}`}>TEST</b>}
            </span>
          )}</span>
          <StudioWord />
        </div>
      </div>
      <Tabs />
      <div className="top__right">
        <span className="mini-x"><Bell /></span>
        <button className="gear" aria-label={L("Быстрый поиск", "Quick search")} title={L("Быстрый поиск (Ctrl+K)", "Quick search (Ctrl+K)")} onClick={openPalette}><Icon name="search" size={18} /></button>
        <AccountChip />
        <button className={`gear ${page === "settings" ? "gear--on" : ""}`} aria-label={t("nav.settings")} title={t("nav.settings")} onClick={() => go("settings")}>
          <Icon name="settings" size={18} />
        </button>
        <span className="top__sep" />
        <button className="winbtn" aria-label={t("win.min")} title={t("win.min")} onClick={() => void win.minimize()}>
          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M1 6h10" stroke="currentColor" strokeWidth="1.5" /></svg>
        </button>
        <button className="winbtn" aria-label={t("win.max")} title={t("win.max")} onClick={() => void win.toggleMaximize()}>
          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><rect x="1.5" y="1.5" width="9" height="9" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" /></svg>
        </button>
        <button className="winbtn winbtn--close" aria-label={t("win.close")} title={t("win.close")} onClick={() => void win.close()}>
          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 1.5l9 9M10.5 1.5l-9 9" stroke="currentColor" strokeWidth="1.5" /></svg>
        </button>
      </div>
    </header>
  );
}

/** Thin bottom strip: only what's happening right now. */
/** Studio's state for the status bar and the Studio pages. */
export function useStudioStatus(): StudioStatus | null {
  const [st, setSt] = useState<StudioStatus | null>(null);
  useEffect(() => {
    void studio.status().then(setSt).catch(() => {});
    const off = listen<StudioStatus>("studio", (e) => setSt(e.payload));
    const timer = setInterval(() => { if (!document.hidden) void studio.status().then(setSt).catch(() => {}); }, 10000);
    return () => { void off.then((f) => f()); clearInterval(timer); };
  }, []);
  return st;
}

function StatusBar() {
  const { t, L, status, launch, appUpdate, fail, mode } = useStore();
  const st = useStudioStatus();
  const busy = isBusy(launch);
  const pct = launch.progress != null ? Math.round(launch.progress * 100) : null;
  const studioText = !st ? "" : st.session?.name ? `${L("В Studio:", "In Studio:")} ${st.session.name}` : st.running ? L("Studio открыта", "Studio is open") : st.installed ? L("Studio готова", "Studio is ready") : L("Studio не установлена", "Studio isn't installed");
  return (
    <footer className="status">
      <span className={`status__dot ${(mode === "studio" ? st?.running : status?.robloxRunning) ? "status__dot--live" : ""}`} />
      <span className="status__item">
        {mode === "studio" ? studioText : status?.robloxRunning ? t("home.running") : status?.installed ? `Roblox ${status.version}` : L("Roblox скачается при первом запуске", "Roblox downloads on first launch")}
      </span>
      <span className="grow" />
      {busy && (
        <span className="status__launch">
          <span>{phaseText(t, launch)}</span>
          <span className="minibar"><i style={{ width: `${pct ?? 100}%` }} className={pct == null ? "minibar--busy" : ""} /></span>
          <button className="status__cancel" title={L("Отменить запуск", "Cancel the launch")} aria-label={L("Отменить запуск", "Cancel the launch")} onClick={() => void api.launchCancel()}>×</button>
        </span>
      )}
      {appUpdate && appUpdate.url && (
        <button className="status__update" onClick={() => void api.openUpdateWindow().catch(fail)}>
          <Icon name="refresh" size={13} /> {appUpdate.beta ? L(`Есть бета AniBlox ${verText(appUpdate.version, true)}`, `AniBlox ${verText(appUpdate.version, false)} is available`) : L(`Обновить AniBlox до ${appUpdate.version}`, `Update AniBlox to ${appUpdate.version}`)}
        </button>
      )}
    </footer>
  );
}

function Toasts() {
  const { toasts } = useStore();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((x) => (
        <div key={x.id} className={`toast toast--${x.kind} ${x.action ? "toast--undo" : ""} ${x.leaving ? "is-leaving" : ""}`}>
          <span>{x.text}</span>
          {x.action && <button className="toast__act" onClick={x.action.run}>{x.action.label}{x.action.hint && <kbd>{x.action.hint}</kbd>}</button>}
        </div>
      ))}
    </div>
  );
}

function Confirm() {
  const { confirmReq, closeConfirm, t, people } = useStore();
  const { shown, leaving } = usePresence(confirmReq, 200);
  if (!shown) return null;
  return (
    <div className={`modal modal--confirm ${leaving ? "is-leaving" : ""} ${people != null ? "over-people" : ""}`} role="dialog" aria-modal="true" onClick={() => !leaving && closeConfirm(false)}>
      <div className="modal__box" onClick={(e) => e.stopPropagation()}>
        <p>{shown.text}</p>
        <div className="modal__btns">
          <button className="btn btn--ghost" onClick={() => closeConfirm(false)}>{t("confirm.cancel")}</button>
          <button className="btn" autoFocus onClick={() => closeConfirm(true)}>{t("confirm.ok")}</button>
        </div>
      </div>
    </div>
  );
}

/** Installing Studio: Roblox's installer downloads here with the block logo as progress. */
function StudioInstall() {
  const { studioInstall, setStudioInstall, L, update, fail, toast } = useStore();
  const [p, setP] = useState<StudioInstallProgress>({ phase: "download", done: 0, total: 0, error: null });
  const started = useRef(false);
  const leavingInstall = usePresence(studioInstall, 220);
  useEffect(() => {
    if (!studioInstall) { started.current = false; return; }
    if (started.current) return;
    started.current = true;
    setP({ phase: "download", done: 0, total: 0, error: null });
    const off = listen<StudioInstallProgress>("studio:install", (e) => setP(e.payload));
    studio.install()
      .then(async () => {
        await update({ mode: "studio" }, { silent: true });
        toast(L("Roblox Studio установлена", "Roblox Studio is installed"), "ok");
        setStudioInstall(false);
      })
      .catch((e) => { setP((x) => ({ ...x, phase: "error", error: errText(e) })); fail(e); });
    return () => { void off.then((f) => f()); };
  }, [studioInstall, setStudioInstall, update, fail, toast, L]);
  if (!studioInstall && !leavingInstall.shown) return null;
  const pct = p.total > 0 ? Math.min(100, Math.round((p.done / p.total) * 100)) : null;
  const text = p.phase === "download" ? L("Скачиваю установщик Studio", "Downloading the Studio installer")
    : p.phase === "install" ? L("Устанавливается в окне Roblox — дождись конца", "Installing in Roblox's window — wait for it to finish")
    : p.phase === "error" ? (p.error ? errText(p.error) : L("Не получилось", "Something went wrong"))
    : L("Готово", "Done");
  return (
    <div className={`modal ${leavingInstall.leaving ? "is-leaving" : ""}`} role="dialog" aria-modal="true">
      <div className="modal__box sinst">
        <div className={`sinst__mark ${p.phase === "error" ? "" : "sinst__mark--busy"}`}><Brandmark big /></div>
        <h2>Roblox Studio</h2>
        <p className="muted">{text}{pct != null && p.phase === "download" ? ` · ${pct}%` : ""}</p>
        <span className="minibar sinst__bar"><i style={{ width: `${p.phase === "download" && pct != null ? pct : 100}%` }} className={p.phase === "install" || pct == null ? "minibar--busy" : ""} /></span>
        {p.phase === "error" && (
          <div className="modal__btns">
            <button className="btn btn--ghost" onClick={() => setStudioInstall(false)}>{L("Закрыть", "Close")}</button>
            <button className="btn" onClick={() => { setStudioInstall(false); setTimeout(() => setStudioInstall(true), 50); }}>{L("Ещё раз", "Try again")}</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** Background animations rest while the launcher isn't looked at, or while a game is open:
 *  Roblox gets the GPU, and nothing moves for nobody. */
function useCalm(playing: boolean) {
  useEffect(() => {
    const root = document.documentElement;
    let timer = 0;
    const set = () => {
      const away = document.hidden || !document.hasFocus();
      window.clearTimeout(timer);
      if (playing || document.hidden) root.classList.add("calm");
      else if (away) timer = window.setTimeout(() => root.classList.add("calm"), 8000);
      else root.classList.remove("calm");
    };
    set();
    window.addEventListener("focus", set);
    window.addEventListener("blur", set);
    document.addEventListener("visibilitychange", set);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", set);
      window.removeEventListener("blur", set);
      document.removeEventListener("visibilitychange", set);
    };
  }, [playing]);
}

/** The pointer position as --px/--py (-1…1) for the background and card tilt; one rAF per frame at most. */
function usePointerVars() {
  useEffect(() => {
    let frame = 0;
    let x = 0;
    let y = 0;
    const onMove = (e: PointerEvent) => {
      x = (e.clientX / window.innerWidth) * 2 - 1;
      y = (e.clientY / window.innerHeight) * 2 - 1;
      if (frame) return;
      // only the background layers read these: set on <html> they'd make the browser
      // re-check the style of the whole page on every mouse move
      // AniBlox Mini: nothing follows the pointer
      if (document.documentElement.classList.contains("is-mini")) return;
      const card = (e.target as HTMLElement | null)?.closest?.<HTMLElement>(".gcard");
      frame = requestAnimationFrame(() => {
        frame = 0;
        document.querySelectorAll<HTMLElement>(".blocks--live, .stage__blocks").forEach((el) => {
          el.style.setProperty("--px", x.toFixed(3));
          el.style.setProperty("--py", y.toFixed(3));
        });
        // the hovered card leans towards the pointer: its own position over the card
        if (card) {
          const r = card.getBoundingClientRect();
          card.style.setProperty("--px", (((e.clientX - r.left) / r.width) * 2 - 1).toFixed(3));
          card.style.setProperty("--py", (((e.clientY - r.top) / r.height) * 2 - 1).toFixed(3));
        }
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, []);
}

/** Switching modes: for a moment every color morphs instead of jumping, and the new mode's
 *  first page rises in. Returns true while that switch is playing. */
function useModeSwap(mode: string): boolean {
  const last = useRef(mode);
  const [swapping, setSwapping] = useState(false);
  useEffect(() => {
    if (last.current === mode) return;
    last.current = mode;
    const root = document.documentElement;
    root.classList.add("mode-anim");
    setSwapping(true);
    const t = setTimeout(() => { root.classList.remove("mode-anim"); setSwapping(false); }, 1100);
    return () => clearTimeout(t);
  }, [mode]);
  return swapping;
}

export function App() {
  const { page, prevPage, settings, mode, status, go } = useStore();
  usePointerVars();
  usePreload();
  // Mini keeps a few pages: leaving the others for Home
  useEffect(() => {
    if (settings?.mini && mode === "play" && page !== "settings" && !MINI_PAGES.includes(page)) go("home");
  }, [settings?.mini, mode, page, go]);
  useCalm(!!status?.robloxPlaying);
  const swapping = useModeSwap(mode);
  // pages slide in from the side of the tab you came from; a mode switch rises in instead.
  // Fixed per page: if the class changed later, the page's entrance would replay (a visible twitch).
  const dir = useMemo(
    () => (swapping ? "mode" : PAGE_ORDER.indexOf(page) >= PAGE_ORDER.indexOf(prevPage) ? "right" : "left"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [page],
  );
  // the frame between the mode flipping and its first page arriving: keep it under the veil
  const stale = page !== "settings" && !(mode === "studio" ? (STUDIO_PAGES as Page[]) : (PLAY_PAGES as Page[])).includes(page);
  if (!settings) return <div className="shell" />;
  return (
    <div className="shell">
      <TopBar />
      <Blocks className={`stage__blocks ${mode === "studio" ? "blocks--grid" : ""}`} live page={PAGE_ORDER.indexOf(page)} />
      {(swapping || stale) && <div className="modeveil" key={mode} aria-hidden="true" />}
      <main className={`stage stage--from-${dir}`} key={page}>
        <Suspense fallback={null}>
        {page === "home" && <Home />}
        {page === "games" && <Games />}
        {page === "flags" && <FastFlags />}
        {page === "mods" && <Mods />}
        {page === "activity" && <Activity />}
        {page === "projects" && <Projects />}
        {page === "plugins" && <Plugins />}
        {page === "safety" && <Safety />}
        {page === "tools" && <Tools />}
        {page === "sactivity" && <StudioActivity />}
        {page === "settings" && <SettingsPage />}
        </Suspense>
      </main>
      <StatusBar />
      <StudioInstall />
      <Suspense fallback={null}><People /></Suspense>
      <FolderView />
      <DragGhost />
      <Palette />
      <WhatsNew />
      <SessionSummary />
      <LinksAsk />
      <ImportAsk />
      <SelectionBar />
      <Suspense fallback={null}><AvatarEditor /></Suspense>
      <Confirm />
      <ContextMenu />
      <Toasts />
    </div>
  );
}
