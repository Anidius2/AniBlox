import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, type Accounts } from "./api";
import { isBusy, phaseText, PAGE_ORDER, useStore, type Page } from "./store";
import { Icon } from "./components/Icon";
import { Blocks, Brandmark } from "./components/Blocks";
import type { Key } from "./i18n";
import { Home } from "./pages/Home";
import { Games } from "./pages/Games";
import { FastFlags } from "./pages/FastFlags";
import { SettingsPage } from "./pages/Settings";
import { Mods } from "./pages/Mods";
import { Activity } from "./pages/Activity";

const tabs: Array<{ page: Page; icon: string; key: Key }> = [
  { page: "home", icon: "home", key: "nav.home" },
  { page: "games", icon: "games", key: "nav.games" },
  { page: "flags", icon: "flags", key: "nav.flags" },
  { page: "mods", icon: "mods", key: "nav.mods" },
  { page: "activity", icon: "activity", key: "nav.activity" },
];

/** Page tabs with a highlight that slides from tab to tab. */
function Tabs() {
  const { t, page, go } = useStore();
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
  }, [page, t]);
  return (
    <nav className="tabs" ref={wrap} aria-label="AniBlox">
      <span className={`tabs__pill ${pill ? "" : "tabs__pill--off"}`} style={pill ? { transform: `translateX(${pill.x}px)`, width: pill.w } : undefined} />
      {tabs.map((n) => (
        <button key={n.page} data-page={n.page} className={`tab ${page === n.page ? "tab--on" : ""}`} onClick={() => go(n.page)} aria-current={page === n.page ? "page" : undefined}>
          <Icon name={n.icon} size={17} />
          <span>{t(n.key)}</span>
        </button>
      ))}
    </nav>
  );
}

function AccountChip() {
  const { account, L, fail, confirm } = useStore();
  const [menu, setMenu] = useState(false);
  const [all, setAll] = useState<Accounts | null>(null);
  useEffect(() => {
    if (!menu) return;
    void api.accounts().then(setAll).catch(() => {});
    const close = () => setMenu(false);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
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
    <div className="acct">
      <button className="acct__btn" onClick={(e) => { e.stopPropagation(); setMenu((m) => !m); }} title={`@${account.name}`}>
        {account.avatar ? <img src={account.avatar} alt="" /> : <span className="acct__ph" />}
        <span className="acct__name ellipsis">{account.displayName || account.name}</span>
      </button>
      {menu && (
        <div className="menu menu--acct" onClick={(e) => e.stopPropagation()}>
          <div className="menu__head">
            {account.avatar ? <img src={account.avatar} alt="" /> : <span className="acct__ph" />}
            <div className="grow">
              <div className="strong">{account.displayName}</div>
              <div className="muted small">@{account.name}</div>
            </div>
            <Icon name="check" size={16} />
          </div>
          {others.map((a) => (
            <button key={a.id} className="menu__item menu__acc" onClick={() => void api.switchAccount(a.id).then(() => setMenu(false)).catch(fail)}>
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

/** Right-click menu, drawn where the click was. */
function ContextMenu() {
  const { menu, closeMenu } = useStore();
  useEffect(() => {
    if (!menu) return;
    const close = () => closeMenu();
    window.addEventListener("click", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", close);
    };
  }, [menu, closeMenu]);
  if (!menu) return null;
  const x = Math.min(menu.x, window.innerWidth - 240);
  const y = Math.min(menu.y, window.innerHeight - menu.items.length * 40 - 20);
  return (
    <div className="menu ctx" style={{ left: x, top: y }} onContextMenu={(e) => e.preventDefault()}>
      {menu.items.map((it) => (
        <button key={it.label} className={`menu__item ${it.danger ? "menu__item--danger" : ""}`} onClick={() => { closeMenu(); it.onClick(); }}>
          {it.icon && <Icon name={it.icon} size={16} />} {it.label}
        </button>
      ))}
    </div>
  );
}

function TopBar() {
  const { t, page, go } = useStore();
  const win = getCurrentWindow();
  return (
    <header className="top" data-tauri-drag-region>
      <div className="top__brand" data-tauri-drag-region>
        <Brandmark />
        <span>AniBlox</span>
      </div>
      <Tabs />
      <div className="top__right">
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
function StatusBar() {
  const { t, L, status, launch, appUpdate, fail } = useStore();
  const busy = isBusy(launch);
  const pct = launch.progress != null ? Math.round(launch.progress * 100) : null;
  return (
    <footer className="status">
      <span className={`status__dot ${status?.robloxRunning ? "status__dot--live" : ""}`} />
      <span className="status__item">
        {status?.robloxRunning ? t("home.running") : status?.installed ? `Roblox ${status.version}` : L("Roblox скачается при первом запуске", "Roblox downloads on first launch")}
      </span>
      <span className="grow" />
      {busy && (
        <span className="status__launch">
          <span>{phaseText(t, launch)}</span>
          <span className="minibar"><i style={{ width: `${pct ?? 100}%` }} className={pct == null ? "minibar--busy" : ""} /></span>
        </span>
      )}
      {appUpdate && appUpdate.url && (
        <button className="status__update" onClick={() => void api.openUpdateWindow().catch(fail)}>
          <Icon name="refresh" size={13} /> {L(`Обновить AniBlox до ${appUpdate.version}`, `Update AniBlox to ${appUpdate.version}`)}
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
        <div key={x.id} className={`toast toast--${x.kind}`}>{x.text}</div>
      ))}
    </div>
  );
}

function Confirm() {
  const { confirmReq, closeConfirm, t } = useStore();
  if (!confirmReq) return null;
  return (
    <div className="modal" role="dialog" aria-modal="true" onClick={() => closeConfirm(false)}>
      <div className="modal__box" onClick={(e) => e.stopPropagation()}>
        <p>{confirmReq.text}</p>
        <div className="modal__btns">
          <button className="btn btn--ghost" onClick={() => closeConfirm(false)}>{t("confirm.cancel")}</button>
          <button className="btn" autoFocus onClick={() => closeConfirm(true)}>{t("confirm.ok")}</button>
        </div>
      </div>
    </div>
  );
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
      frame = requestAnimationFrame(() => {
        frame = 0;
        document.documentElement.style.setProperty("--px", x.toFixed(3));
        document.documentElement.style.setProperty("--py", y.toFixed(3));
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => window.removeEventListener("pointermove", onMove);
  }, []);
}

export function App() {
  const { page, prevPage, settings } = useStore();
  usePointerVars();
  if (!settings) return <div className="shell" />;
  // pages slide in from the side of the tab you came from
  const dir = PAGE_ORDER.indexOf(page) >= PAGE_ORDER.indexOf(prevPage) ? "right" : "left";
  return (
    <div className="shell">
      <TopBar />
      <Blocks className="stage__blocks" live page={PAGE_ORDER.indexOf(page)} />
      <main className={`stage stage--from-${dir}`} key={page}>
        {page === "home" && <Home />}
        {page === "games" && <Games />}
        {page === "flags" && <FastFlags />}
        {page === "mods" && <Mods />}
        {page === "activity" && <Activity />}
        {page === "settings" && <SettingsPage />}
      </main>
      <StatusBar />
      <Confirm />
      <ContextMenu />
      <Toasts />
    </div>
  );
}
