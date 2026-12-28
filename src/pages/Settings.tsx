import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { open, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { api, bytes, type CacheInfo, verText } from "../api";
import { Icon } from "../components/Icon";
import { isBusy, phaseText, useStore } from "../store";
import { themes } from "../themes";
import { DiscordHooks } from "./DiscordHooks";
import { Hotkeys, NetCheck, Notifications, Pictures, RobloxExtras, RobloxGraphics, ThemeEditor, Toggle, Updates } from "./SettingsParts";
import { SiteProfile } from "../components/SiteProfile";
import { OverlaySettingsTile } from "../components/OverlaySettings";
import { VoiceSettings } from "../components/VoiceSettings";
import { SecondScreen } from "../components/SecondScreen";
import { ImportRow } from "../components/ImportAsk";

export type SettingsTab = "look" | "profile" | "overlay" | "voice" | "graphics" | "roblox" | "notify" | "discord" | "keys" | "cache" | "net" | "updates" | "about";
let pendingTab: SettingsTab | null = null;
/** Opens a section of the settings (the page may not be open yet: it picks it up when it mounts). */
export function openSettingsTab(tab: SettingsTab) {
  pendingTab = tab;
  window.dispatchEvent(new CustomEvent("aniblox:settings-tab", { detail: tab }));
}

export function SettingsPage() {
  const { t, L, settings, update, status, refreshStatus, fail, toast, confirm, lang, launch, remember, mode, switchMode } = useStore();
  // Mini on or off: the window rearranges itself in one animated step (View Transitions)
  // the panels Mini drops fold away first, then the window settles; turning it off, they pop back
  const toggleMini = async (on: boolean) => {
    const root = document.documentElement;
    const motion = settings?.animations !== false;
    if (motion && on) {
      root.classList.add("mini-leave");
      await new Promise((r) => setTimeout(r, 170));
    }
    if (on && mode === "studio") await switchMode("play");
    await update({ mini: on }, { label: "AniBlox Mini" });
    root.classList.remove("mini-leave");
    if (!motion) return;
    root.classList.add("mini-in");
    setTimeout(() => root.classList.remove("mini-in"), 450);
  };
  const [cache, setCache] = useState<CacheInfo | null>(null);
  const [moving, setMoving] = useState(false);
  const [tab, setTab] = useState<SettingsTab>(() => pendingTab ?? "look");
  // the quick search (Ctrl+K) opens a section
  useEffect(() => {
    pendingTab = null;
    const on = (e: Event) => { setTab((e as CustomEvent<SettingsTab>).detail); pendingTab = null; };
    window.addEventListener("aniblox:settings-tab", on);
    return () => window.removeEventListener("aniblox:settings-tab", on);
  }, []);

  // the line under the active tab slides to it, like on the site
  const nav = useRef<HTMLElement | null>(null);
  const [ink, setInk] = useState({ left: 0, width: 0 });
  useLayoutEffect(() => {
    const move = () => {
      const on = nav.current?.querySelector<HTMLElement>(".subtab--on");
      if (on) setInk({ left: on.offsetLeft, width: on.offsetWidth });
    };
    move();
    const ro = new ResizeObserver(move);
    if (nav.current) ro.observe(nav.current);
    return () => ro.disconnect();
  }, [tab, lang]);

  const loadCache = () => void api.cacheInfo().then(setCache).catch(() => {});
  useEffect(loadCache, []);
  if (!settings) return null;

  const changeFolder = async () => {
    const picked = await open({ directory: true, title: t("set.folder") });
    if (typeof picked !== "string") return;
    setMoving(true);
    try {
      await api.moveInstallDir(picked);
      toast(t("set.folderMoved"), "ok");
      await update({});
      await refreshStatus();
    } catch (e) {
      fail(e);
    } finally {
      setMoving(false);
    }
  };

  const setLinks = async (on: boolean, undoing = false) => {
    try {
      await api.setLinkHandler(on);
      await update({ handleLinks: on, linksAsked: true }, { silent: true });
      await refreshStatus();
      // undo has to give the links back too, not only flip the switch
      if (!undoing) remember(L(`Запуск Roblox через AniBlox: ${on ? "вкл" : "выкл"}`, `Run Roblox through AniBlox: ${on ? "on" : "off"}`), () => setLinks(!on, true), () => setLinks(on, true));
    } catch (e) {
      fail(e);
    }
  };

  const reinstall = async () => {
    if (!(await confirm(t("set.reinstallConfirm")))) return;
    try {
      const v = await api.reinstall();
      toast(t("set.reinstalled", { v }), "ok");
      await refreshStatus();
    } catch (e) {
      fail(e);
    }
  };

  const backupSave = async () => {
    const path = await saveDialog({ defaultPath: "AniBlox.aniblox", filters: [{ name: "AniBlox", extensions: ["aniblox"] }] });
    if (!path) return;
    try {
      await api.backupExport(path);
      toast(L("Копия сохранена", "Backup saved"), "ok");
    } catch (e) {
      fail(e);
    }
  };
  const backupLoad = async () => {
    const path = await open({ filters: [{ name: "AniBlox", extensions: ["aniblox"] }] });
    if (typeof path !== "string") return;
    if (!(await confirm(L("Заменить текущие настройки, флаги и моды теми, что в копии?", "Replace the current settings, flags and mods with the backup?")))) return;
    try {
      await api.backupImport(path);
      window.location.reload();
    } catch (e) {
      fail(e);
    }
  };

  const clear = async (kind: keyof CacheInfo) => {
    try {
      const freed = await api.clearCache([kind]);
      toast(t("set.cleared", { n: bytes(freed, lang) }), "ok");
      loadCache();
    } catch (e) {
      fail(e);
    }
  };

  const setMulti = async (on: boolean) => {
    if (on && !(await confirm(t("set.multiWarn")))) return;
    try {
      await api.setMulti(on);
      await update({});
    } catch (e) {
      fail(e);
    }
  };

  const busy = isBusy(launch);

  return (
    <div className="page">
      <div className="headline"><h1>{t("set.title")}</h1></div>
      <nav className="subtabs" ref={nav}>
        {([["look", t("set.look")], ["profile", L("Профиль", "Profile")], ["overlay", L("Оверлей", "Overlay")], ["voice", L("Голос", "Voice")], ["graphics", L("Графика", "Graphics")], ["roblox", t("set.roblox")], ["notify", L("Уведомления", "Notifications")], ["discord", "Discord"], ["keys", L("Клавиши", "Hotkeys")], ["cache", t("set.cache")], ["net", L("Сеть", "Network")], ["updates", L("Обновления", "Updates")], ["about", t("set.about")]] as const).map(([id, label]) => (
          <button key={id} className={`subtab ${tab === id ? "subtab--on" : ""}`} onClick={(e) => { setTab(id); e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" }); }}>{label}</button>
        ))}
        <span className="subtabs__ink" style={{ transform: `translateX(${ink.left}px)`, width: ink.width }} />
      </nav>

      {tab === "look" && <section className="tile">
        <div className="setting setting--col">
          <div className="setting__text">
            <span className="strong">{t("set.theme")}</span>
          </div>
          <div className="swatches">
            {themes.map((th) => (
              <button key={th.id} className={`swatch ${settings.theme === th.id ? "swatch--on" : ""}`} onClick={() => void update({ theme: th.id })}
                style={{ background: th.vars["--bg"], color: th.vars["--text"], borderColor: settings.theme === th.id ? th.vars["--accent"] : th.vars["--line"] }}>
                <span className="swatch__cube" style={{ background: `linear-gradient(135deg, ${th.vars["--accent-hi"]}, ${th.vars["--accent"]})`, boxShadow: `0 6px 18px -4px ${th.vars["--glow"]}` }} />
                <span className="swatch__name">{lang === "ru" ? th.name.ru : th.name.en}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="setting">
          <div className="setting__text">
            <span className="strong">AniBlox Mini</span>
            <span className="muted small">{L("Лёгкий режим для слабых ПК: только Главная, Игры и Моды, без размытого стекла, живого фона и лишних плашек. Настройки и данные сохраняются. Выключается здесь же.", "A light mode for weak PCs: only Home, Games and Mods, no blurred glass, moving background or extra panels. Settings and data stay. Turned off here.")}</span>
          </div>
          <Toggle on={!!settings.mini} label="mini" onChange={(v) => void toggleMini(v)} />
        </div>

        <div className="setting mini-x">
          <div className="setting__text">
            <span className="strong">{L("Стеклянные меню и окна", "Glass menus and windows")}</span>
            <span className="muted small">{L("Размытый полупрозрачный фон", "Blurred see-through background")}</span>
          </div>
          <Toggle on={settings.glass} label="glass" onChange={(v) => void update({ glass: v })} />
        </div>

        <ThemeEditor />
        <Pictures />

        <div className="setting">
          <span className="strong">{t("set.lang")}</span>
          <div className="seg">
            {(["auto", "ru", "en"] as const).map((l) => (
              <button key={l} className={`seg__btn ${settings.lang === l ? "seg__btn--on" : ""}`} onClick={() => void update({ lang: l })}>
                {l === "auto" ? t("set.langAuto") : l === "ru" ? "Русский" : "English"}
              </button>
            ))}
          </div>
        </div>

        <div className="setting">
          <span className="strong">{t("set.splash")}</span>
          <div className="row">
            <div className="seg">
              {(["cover", "minimal"] as const).map((s) => (
                <button key={s} className={`seg__btn ${settings.splashStyle === s ? "seg__btn--on" : ""}`} onClick={() => void update({ splashStyle: s })}>
                  {s === "cover" ? t("set.splashCover") : t("set.splashMinimal")}
                </button>
              ))}
            </div>
            <button className="btn btn--ghost" onClick={() => void api.splashDemo()}>{t("set.splashPreview")}</button>
          </div>
        </div>

        <div className="setting">
          <span className="strong">{L("Звуки интерфейса", "Interface sounds")}</span>
          <Toggle on={settings.sounds} label="sounds" onChange={(v) => void update({ sounds: v })} />
        </div>

        <div className="setting">
          <span className="strong">{t("set.anim")}</span>
          <Toggle on={settings.animations} label={t("set.anim")} onChange={(v) => void update({ animations: v })} />
        </div>

        <div className="setting">
          <span className="strong">{L("Крестик сворачивает в трей", "X hides to the tray")}</span>
          <Toggle on={settings.closeToTray} label="tray" onChange={(v) => void update({ closeToTray: v })} />
        </div>

        <div className="setting">
          <span className="strong">{L("Запускать вместе с Windows (в трей)", "Start with Windows (in the tray)")}</span>
          <Toggle on={settings.autostart} label="autostart" onChange={(v) => void update({ autostart: v })} />
        </div>
      </section>}

      {tab === "profile" && <SiteProfile />}
      {tab === "overlay" && <><OverlaySettingsTile /><SecondScreen /></>}
      {tab === "voice" && <VoiceSettings />}
      {tab === "notify" && <Notifications />}
      {tab === "discord" && <DiscordHooks />}
      {tab === "keys" && <Hotkeys />}

      {tab === "graphics" && <RobloxGraphics />}

      {tab === "updates" && <Updates />}

      {tab === "net" && <NetCheck />}

      {tab === "roblox" && <section className="tile">
        <ImportRow />
        <div className="setting">
          <div className="setting__text">
            <span className="strong">{t("set.folder")}</span>
            <span className="mono small ellipsis" title={status?.installRoot}>{status?.installRoot}</span>
          </div>
          <div className="row">
            <button className="btn btn--ghost" onClick={() => void api.openFolder("roblox").catch(fail)}><Icon name="folder" size={16} /></button>
            <button className="btn" disabled={moving || busy || status?.robloxRunning} onClick={() => void changeFolder()}>
              {moving ? t("set.folderMoving") : t("set.folderChange")}
            </button>
          </div>
        </div>

        <div className="setting">
          <div className="setting__text">
            <span className="strong">{t("set.links")}</span>
          </div>
          <Toggle on={settings.handleLinks && !!status?.linksHandled} label={t("set.links")} onChange={(v) => void setLinks(v)} />
        </div>

        <div className="setting">
          <div className="setting__text">
            <span className="strong">{L("Закрывать Roblox полностью", "Close Roblox completely")}</span>
            <span className="muted small">{L("Без иконки в трее после выхода из игры", "No tray icon left after leaving the game")}</span>
          </div>
          <Toggle on={settings.closeRobloxFully ?? true} label="close-roblox" onChange={(v) => void update({ closeRobloxFully: v })} />
        </div>

        <RobloxExtras />

        <div className="setting">
          <div className="setting__text">
            <span className="strong">{t("set.reinstall")}</span>
            {busy && <span className="muted small">{phaseText(t, launch)}</span>}
          </div>
          <button className="btn btn--ghost" disabled={busy || status?.robloxRunning} onClick={() => void reinstall()}>
            <Icon name="refresh" size={16} /> {t("set.reinstall")}
          </button>
        </div>

        <div className="setting">
          <div className="setting__text">
            <span className="strong">{t("set.multi")}</span>
          </div>
          <Toggle on={settings.multiInstance} label={t("set.multi")} onChange={(v) => void setMulti(v)} />
        </div>
      </section>}

      {tab === "cache" && <section className="tile">
        <div className="setting">
          <span className="strong">{L("Чистить раз в неделю сам", "Clean up weekly by itself")}</span>
          <Toggle on={settings.autoClean} label="auto clean" onChange={(v) => void update({ autoClean: v })} />
        </div>
        {([
          ["downloads", t("set.cacheDownloads")],
          ["robloxTemp", t("set.cacheTemp")],
          ["logs", t("set.cacheLogs")],
        ] as Array<[keyof CacheInfo, string]>).map(([k, label]) => (
          <div className="setting" key={k}>
            <div className="setting__text">
              <span className="strong">{label}</span>
              <span className="muted small">{cache ? bytes(cache[k], lang) : "…"}</span>
            </div>
            <button className="btn btn--ghost" disabled={!cache || cache[k] === 0} onClick={() => void clear(k)}>{t("set.clear")}</button>
          </div>
        ))}
      </section>}

      {tab === "about" && <section className="tile">
        <p className="muted">AniBlox {verText(status?.appVersion, lang === "ru")} · {L("лаунчер Roblox от Anidius", "a Roblox launcher by Anidius")}</p>
        <div className="row">
          <button className="btn btn--ghost" onClick={() => void api.openFolder("data").catch(fail)}><Icon name="folder" size={16} /> {t("set.data")}</button>
        </div>
      </section>}

      {tab === "about" && <section className="tile">
        <div className="setting">
          <div className="setting__text">
            <span className="strong">{L("Копия настроек", "Settings backup")}</span>
            <span className="muted small">{L("Флаги и их игры, моды, тема, картинки, избранное и история. Без аккаунтов.", "Flags and their games, mods, theme, pictures, favorites and history. No accounts.")}</span>
          </div>
          <div className="row">
            <button className="btn btn--ghost" onClick={() => void backupSave()}>{L("Сохранить", "Save")}</button>
            <button className="btn btn--ghost" onClick={() => void backupLoad()}>{L("Загрузить", "Load")}</button>
          </div>
        </div>
      </section>}

      {tab === "about" && <section className="tile">
        <div className="setting">
          <div className="setting__text">
            <span className="strong">{L("Удалить AniBlox", "Uninstall AniBlox")}</span>
            <span className="muted small">{L("Ссылки и ярлыки Roblox возвращаются стандартному клиенту", "Roblox links and shortcuts are returned to the standard client")}</span>
          </div>
          <button className="btn btn--danger" onClick={() => void api.openUninstaller().catch(fail)}><Icon name="trash" size={16} /> {L("Удалить", "Uninstall")}</button>
        </div>
      </section>}
    </div>
  );
}
