import { useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type AppUpdate, type Companion, type NetReport, type RobloxSettings, verText } from "../api";
import { ColorPick } from "../components/ColorPick";
import { Icon } from "../components/Icon";
import { NumStep } from "../components/NumStep";
import { useStore } from "../store";
import { sfx } from "../sfx";

export function Toggle({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button role="switch" aria-checked={on} aria-label={label} className={`toggle ${on ? "toggle--on" : ""}`} onClick={() => { sfx.toggle(!on); onChange(!on); }}>
      <span className="toggle__knob" />
    </button>
  );
}

const PALETTE = ["#22c55e", "#0ea5e9", "#facc15", "#f97316", "#ef4444", "#ec4899", "#a855f7", "#14b8a6", "#ffffff"];

/** Own colours on top of the chosen theme. */
export function ThemeEditor() {
  const { L, settings, update } = useStore();
  if (!settings) return null;
  const c = settings.customTheme;
  const set = (patch: Partial<typeof c>) => void update({ customTheme: { ...c, ...patch } });
  return (
    <div className="setting setting--col">
      <div className="row">
        <span className="strong grow">{L("Свои цвета", "Own colours")}</span>
        <Toggle on={c.enabled} label="custom theme" onChange={(v) => set({ enabled: v, accent: c.accent || "#a855f7" })} />
      </div>
      {c.enabled && (
        <div className="themeed pop">
          <div className="themeed__row">
            <span className="small strong">{L("Акцент", "Accent")}</span>
            <div className="dots-pick">
              {PALETTE.map((p) => (
                <button key={p} className={`dotc ${c.accent.toLowerCase() === p ? "dotc--on" : ""}`} style={{ background: p }} aria-label={p} onClick={() => set({ accent: p })} />
              ))}
              <ColorPick className="dotc dotc--custom" title={L("Любой цвет", "Any colour")} value={c.accent || "#a855f7"} onChange={(v) => set({ accent: v })}>
                <Icon name="plus" size={14} />
              </ColorPick>
            </div>
          </div>
          <div className="themeed__row">
            <span className="small strong">{L("Фон", "Background")}</span>
            <div className="dots-pick">
              {["", "#000000", "#0b0f1a", "#120b16", "#0d1410", "#161616"].map((p) => (
                <button key={p || "def"} className={`dotc ${c.bg === p ? "dotc--on" : ""}`} style={{ background: p || "var(--bg)" }} aria-label={p || "default"} onClick={() => set({ bg: p })}>
                  {!p && <span className="small muted">A</span>}
                </button>
              ))}
              <ColorPick className="dotc dotc--custom" title={L("Любой цвет", "Any colour")} value={c.bg || "#000000"} onChange={(v) => set({ bg: v })}>
                <Icon name="plus" size={14} />
              </ColorPick>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/** Own pictures on the play panel and in the loading window. */
export function Pictures() {
  const { L, heroImage, splashImage, refreshImages, fail } = useStore();
  const pick = async (kind: "hero" | "splash") => {
    const file = await open({ multiple: false, filters: [{ name: L("Картинка", "Picture"), extensions: ["png", "jpg", "jpeg", "webp", "gif"] }] });
    if (typeof file !== "string") return;
    try {
      await api.setImage(kind, file);
      refreshImages();
    } catch (e) {
      fail(e);
    }
  };
  const remove = (kind: "hero" | "splash") => void api.removeImage(kind).then(refreshImages);
  const slot = (kind: "hero" | "splash", img: string | null, label: string) => (
    <div className="pic">
      <button className="pic__view" onClick={() => void pick(kind)} style={img ? { backgroundImage: `url(${img})` } : undefined}>
        {!img && <Icon name="plus" size={20} />}
      </button>
      <div className="row">
        <span className="small strong grow">{label}</span>
        {img && <button className="linkbtn" onClick={() => remove(kind)}>{L("убрать", "remove")}</button>}
      </div>
    </div>
  );
  return (
    <div className="setting setting--col">
      <span className="strong">{L("Свои картинки", "Own pictures")}</span>
      <div className="pics">
        {slot("hero", heroImage, L("Панель «Погнали»", "Play panel"))}
        {slot("splash", splashImage, L("Окно загрузки", "Loading window"))}
      </div>
    </div>
  );
}

const QUALITY = ["Авто", "1", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
const FPS = [60, 120, 144, 165, 240, 360, 500, 1000];

/** Roblox's own settings, edited without starting the game. */
export function RobloxGraphics() {
  const { L, fail, toast, status } = useStore();
  const [s, setS] = useState<RobloxSettings | null>(null);
  useEffect(() => void api.robloxSettings().then(setS).catch(fail), [fail]);
  if (!s) return <div className="loading"><span /><span /><span /></div>;
  if (!s.found) return <p className="empty">{L("Файл настроек Roblox появится после первого запуска игры.", "Roblox creates its settings file on the first game launch.")}</p>;
  const save = async (patch: Partial<RobloxSettings>) => {
    const next = { ...s, ...patch };
    setS(next);
    try {
      setS(await api.setRobloxSettings(next));
    } catch (e) {
      fail(e);
      setS(await api.robloxSettings());
    }
  };
  const locked = status?.robloxRunning;
  return (
    <section className="tile">
      {locked && <p className="warn small">{L("Для изменения этих настроек закройте Roblox.", "Close Roblox to change these.")}</p>}
      {s.quality != null && (
        <div className="setting setting--col">
          <span className="strong">{L("Качество графики", "Graphics quality")}</span>
          <div className="seg">
            {QUALITY.map((q, i) => (
              <button key={q} disabled={locked} className={`seg__btn ${s.quality === i ? "seg__btn--on" : ""}`} onClick={() => void save({ quality: i })}>
                {i === 0 ? L("Авто", "Auto") : q}
              </button>
            ))}
          </div>
        </div>
      )}
      {s.fpsCap != null && (
        <div className="setting">
          <span className="strong">{L("Лимит FPS", "FPS cap")}</span>
          <div className="row">
            <div className="seg">
              {FPS.map((f) => (
                <button key={f} disabled={locked} className={`seg__btn ${s.fpsCap === f ? "seg__btn--on" : ""}`} onClick={() => void save({ fpsCap: f })}>{f}</button>
              ))}
            </div>
            <NumStep lazy value={s.fpsCap > 0 ? s.fpsCap : 60} min={30} max={1000} step={10} disabled={locked} onChange={(v) => void save({ fpsCap: v })} />
          </div>
        </div>
      )}
      {s.volume != null && (
        <div className="setting">
          <span className="strong">{L("Громкость", "Volume")}</span>
          <div className="row">
            <input type="range" className="range" min={0} max={100} step={10} disabled={locked} value={Math.round(s.volume * 100)}
              onChange={(e) => setS({ ...s, volume: Number(e.target.value) / 100 })}
              onPointerUp={(e) => void save({ volume: Number((e.target as HTMLInputElement).value) / 100 })} />
            <span className="small strong" style={{ width: 36 }}>{Math.round(s.volume * 100)}%</span>
          </div>
        </div>
      )}
      {s.sensitivity != null && (
        <div className="setting">
          <span className="strong">{L("Чувствительность мыши", "Mouse sensitivity")}</span>
          <div className="row">
            <input type="range" className="range" min={0.1} max={4} step={0.05} disabled={locked} value={s.sensitivity}
              onChange={(e) => setS({ ...s, sensitivity: Number(e.target.value) })}
              onPointerUp={(e) => void save({ sensitivity: Number((e.target as HTMLInputElement).value) })} />
            <span className="small strong" style={{ width: 36 }}>{s.sensitivity.toFixed(2)}</span>
          </div>
        </div>
      )}
      {s.fullscreen != null && (
        <div className="setting">
          <span className="strong">{L("Полный экран", "Fullscreen")}</span>
          <Toggle on={s.fullscreen} label="fullscreen" onChange={(v) => !locked && void save({ fullscreen: v }).then(() => toast(L("Сохранено", "Saved"), "ok"))} />
        </div>
      )}
    </section>
  );
}

/** AniBlox updates (GitHub Releases of the built-in repo). */
export function Updates() {
  const { L, lang, settings, update, fail, toast, status } = useStore();
  const [found, setFound] = useState<AppUpdate | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  if (!settings) return null;
  const check = async () => {
    setBusy(true);
    try {
      const u = await api.checkAppUpdate();
      setFound(u);
      if (!u) toast(L("Установлена последняя версия", "Up to date"), "ok");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="tile">
      <div className="setting">
        <span className="strong">{L("Проверять обновления при запуске", "Check for updates on start")}</span>
        <Toggle on={settings.autoUpdate} label="auto update" onChange={(v) => void update({ autoUpdate: v })} />
      </div>
      <div className="setting setting--col">
        <div className="setting__text">
          <span className="strong">{L("Небольшие обновления в фоне", "Small updates in the background")}</span>
          <span className="muted small">{L("Между версиями AniBlox может сам подтягивать небольшие поправки, не переустанавливаясь. Загружается только то, что подписано ключом AniBlox; остальное игнорируется.", "Between releases AniBlox can pull small fixes on its own, without reinstalling. Only what is signed with AniBlox's key is taken; anything else is ignored.")}</span>
        </div>
        <div className="subset">
          <label className="check"><input type="checkbox" checked={settings.patchData ?? true} onChange={(e) => void update({ patchData: e.target.checked })} /> {L("Данные (списки, тексты)", "Data (lists, texts)")}</label>
          <label className="check"><input type="checkbox" checked={settings.patchCode ?? true} onChange={(e) => void update({ patchCode: e.target.checked })} /> {L("Код (исправления)", "Code (fixes)")}</label>
        </div>
      </div>
      <div className="setting">
        <span className="muted">AniBlox {verText(status?.appVersion, lang === "ru")}</span>
        <div className="row">
          <button className="btn btn--ghost" disabled={busy} onClick={() => void check()}><Icon name="refresh" size={16} /> {L("Проверить сейчас", "Check now")}</button>
          {found && (
            <button className="btn" onClick={() => void api.openUpdateWindow().catch(fail)} disabled={!found.url}>
              {found.beta ? L(`Бета ${verText(found.version, true)}`, `Beta ${verText(found.version, false)}`) : L(`Обновить до ${found.version}`, `Update to ${found.version}`)}
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/** Pop-ups: a friend started playing, a favourite game got an update. */
export function Notifications() {
  const { L, settings, update, account, fail } = useStore();
  if (!settings) return null;
  const n = settings.notify;
  const set = (patch: Partial<typeof n>) => void update({ notify: { ...n, ...patch } });
  return (
    <section className="tile">
      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Друг зашёл в игру", "A friend started playing")}</span>
          {!account && <span className="muted small">{L("Нужен вход в аккаунт Roblox", "Needs a Roblox sign-in")}</span>}
        </div>
        <Toggle on={n.friends} label="friends" onChange={(v) => set({ friends: v })} />
      </div>
      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Игра из избранного обновилась", "A favourite game got an update")}</span>
          <span className="muted small">{L("Не чаще раза в 12 часов на игру", "At most once every 12 hours per game")}</span>
        </div>
        <Toggle on={n.gameUpdates} label="game updates" onChange={(v) => set({ gameUpdates: v })} />
      </div>
      <div className="setting">
        <span className="strong">{L("Спрашивать перед заходом к другу", "Ask before joining a friend")}</span>
        <Toggle on={n.confirmJoin} label="confirm" onChange={(v) => set({ confirmJoin: v })} />
      </div>
      <div className="setting">
        <span className="strong">{L("Звук", "Sound")}</span>
        <Toggle on={n.sound} label="sound" onChange={(v) => set({ sound: v })} />
      </div>
      <div className="setting">
        <button className="btn btn--ghost" onClick={() => void api.notifyTest().catch(fail)}><Icon name="bell" size={16} /> {L("Показать пример", "Show a sample")}</button>
      </div>
    </section>
  );
}

const HOTKEYS: Array<[string, string, string]> = [
  ["rejoin", "Перезайти на этот сервер (или на последний)", "Rejoin this server (or the last one)"],
  ["hop", "Другой сервер этой игры", "Another server of this game"],
  ["friend", "Зайти к другу из последнего уведомления", "Join the friend from the latest pop-up"],
  ["copy", "Скопировать приглашение на сервер", "Copy a server invite"],
  ["mute", "Выключить / включить звук Roblox", "Mute / unmute Roblox"],
  ["window", "Открыть / скрыть AniBlox", "Show / hide AniBlox"],
  ["kill", "Закрыть Roblox", "Close Roblox"],
  ["studio", "Открыть последний проект в Studio", "Open the last project in Studio"],
  ["overlay", "Двигать оверлей в игре", "Move the overlay in the game"],
  ["voice", "Голосовой помощник (держать, пока говорите)", "Voice assistant (hold while speaking)"],
];

/** "Ctrl+Alt+R" from a key press; null while only modifiers are held. */
function comboOf(e: KeyboardEvent): string | null {
  const k = e.key.length === 1 ? e.key.toUpperCase() : e.key;
  const ok = /^[A-Z0-9]$/.test(k) || /^F([1-9]|1[0-2])$/.test(k);
  const code = e.code.startsWith("Key") ? e.code.slice(3) : e.code.startsWith("Digit") ? e.code.slice(5) : k;
  if (!ok && !/^[A-Z0-9]$/.test(code)) return null;
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win"].filter(Boolean);
  if (!mods.length) return null;
  return [...mods, /^[A-Z0-9]$/.test(code) ? code : k].join("+");
}

/** Global hotkeys: click a key, press the new combination; Esc cancels, Backspace turns it off. */
export function Hotkeys() {
  const { L, settings, fail, update } = useStore();
  const [wait, setWait] = useState<string | null>(null);
  const keys = settings?.hotkeys ?? {};

  useEffect(() => {
    if (!wait) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      if (e.key === "Escape") return setWait(null);
      const next = e.key === "Backspace" || e.key === "Delete" ? "" : comboOf(e);
      if (next === null) return;
      const taken = Object.entries(keys).find(([a, k]) => a !== wait && k && k === next);
      const all = { ...keys, [wait]: next, ...(taken ? { [taken[0]]: "" } : {}) };
      setWait(null);
      api.setHotkeys(all).then(() => update({})).catch(fail);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [wait, keys, fail, update]);

  if (!settings) return null;
  return (
    <section className="tile">
      {HOTKEYS.map(([id, ru, en]) => (
        <div className="setting" key={id}>
          <span className="strong">{L(ru, en)}</span>
          <button className={`btn btn--ghost keycap ${wait === id ? "keycap--wait" : ""}`} onClick={() => setWait(wait === id ? null : id)}>
            {wait === id ? L("Нажмите сочетание…", "Press the keys…") : keys[id] || L("Выключено", "Off")}
          </button>
        </div>
      ))}
      <p className="muted small">{L("Работают и в Roblox. Esc — отмена, Backspace — выключить.", "Work in Roblox too. Esc cancels, Backspace turns a key off.")}</p>
    </section>
  );
}

const DPI_TOOLS = ["GoodbyeDPI", "zapret", "ByeDPI"];

type Finding = { level: "ok" | "info" | "warn"; title: string; tip?: string; action?: { label: string; run: () => void } };

/** What on this PC slows Roblox down: VPN routes, proxy, DPI tools, slow answers. */
export function NetCheck() {
  const { L, fail } = useStore();
  const [r, setR] = useState<NetReport | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      setR(await api.netCheck(true));
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => void run(), []);

  const found: Finding[] = [];
  if (r) {
    if (r.robloxVia) {
      found.push({
        level: "warn",
        title: L(`Roblox идёт через VPN «${r.robloxVia}»`, `Roblox goes through the VPN "${r.robloxVia}"`),
        tip: L("Добавьте RobloxPlayerBeta.exe в исключения VPN (раздельное туннелирование) — пинг снизится.", "Add RobloxPlayerBeta.exe to the VPN's exclusions (split tunneling) to lower the ping."),
      });
    } else if (r.vpns.length) {
      found.push({ level: "ok", title: L(`VPN включён (${r.vpns.join(", ")}), но Roblox идёт напрямую`, `A VPN is on (${r.vpns.join(", ")}), but Roblox goes direct`) });
    }
    // several VPNs only matter when one of them carries Roblox: LAN ones (Radmin, Tailscale) don't
    if (r.robloxVia && r.vpns.length > 1) {
      found.push({
        level: "warn",
        title: L(`Включено несколько VPN: ${r.vpns.join(", ")}`, `Several VPNs are on: ${r.vpns.join(", ")}`),
        tip: L("Лишние лучше выключить — они мешают друг другу.", "Turn off the ones you don't need — they get in each other's way."),
      });
    }
    if (r.proxy) {
      found.push({
        level: "warn",
        title: L("Включён системный прокси", "A system proxy is on"),
        tip: L(`${r.proxy} — через него идут загрузки Roblox. Если он не нужен, отключите его.`, `${r.proxy} — Roblox downloads go through it. Turn it off if not needed.`),
        action: { label: L("Настройки прокси", "Proxy settings"), run: () => void api.netOpenSettings("proxy").catch(fail) },
      });
    }
    const dpi = r.tools.filter((t) => DPI_TOOLS.includes(t));
    const other = r.tools.filter((t) => !DPI_TOOLS.includes(t));
    if (dpi.length) {
      found.push({
        level: "info",
        title: L(`Запущен ${dpi.join(", ")}`, `${dpi.join(", ")} is running`),
        tip: L("Включай его только для нужных сайтов, а не на весь трафик.", "Use it only for the sites that need it, not for all traffic."),
      });
    }
    if (other.length) {
      found.push({
        level: "info",
        title: L(`Запущено: ${other.join(", ")}`, `Running: ${other.join(", ")}`),
        tip: L("При задержках в Roblox добавьте его в исключения этих программ.", "If Roblox lags, add it to these programs' exclusions."),
      });
    }
    if (r.httpMs == null) {
      found.push({
        level: "warn",
        title: L("Roblox не ответил", "Roblox didn't answer"),
        tip: L("Проверьте подключение. Если Roblox открывается только с VPN, доступ ограничен провайдером.", "Check the connection. If Roblox only opens with a VPN, the provider is blocking it."),
      });
    } else {
      const ms = r.httpMs;
      found.push({
        level: ms < 450 ? "ok" : ms < 1100 ? "info" : "warn",
        title: ms < 450 ? L(`Roblox отвечает быстро · ${ms} мс`, `Roblox answers fast · ${ms} ms`)
          : ms < 1100 ? L(`Roblox отвечает средне · ${ms} мс`, `Roblox answers so-so · ${ms} ms`)
          : L(`Roblox отвечает медленно · ${ms} мс`, `Roblox answers slowly · ${ms} ms`),
      });
    }
  }
  const clean = r && !found.some((f) => f.level === "warn");

  return (
    <section className="tile">
      <div className="setting">
        <span className="strong">
          {!r ? L("Проверяю сеть…", "Checking the network…") : clean ? L("Всё чисто", "All clear") : L("Есть что поправить", "Something to fix")}
        </span>
        <button className="btn btn--ghost" disabled={busy} onClick={() => void run()}>
          <Icon name="refresh" size={16} /> {L("Проверить", "Check")}
        </button>
      </div>
      {busy && !r && <div className="loading"><span /><span /><span /></div>}
      {found.map((f, i) => (
        <div className="setting netrow pop" key={f.title} style={{ ["--i" as string]: i }}>
          <span className={`netrow__dot netrow__dot--${f.level}`} />
          <div className="setting__text grow">
            <span className="strong">{f.title}</span>
            {f.tip && <span className="muted small">{f.tip}</span>}
          </div>
          {f.action && <button className="btn btn--ghost" onClick={f.action.run}>{f.action.label}</button>}
        </div>
      ))}
    </section>
  );
}


/** Settings → Roblox: auto-rejoin, process priority, memory trim, own programs next to Roblox. */
export function RobloxExtras() {
  const { L, settings, update, fail } = useStore();
  if (!settings) return null;
  const comps = settings.companions ?? [];
  const setComps = (c: Companion[]) => void update({ companions: c }).catch(fail);
  const add = async () => {
    const file = await open({ multiple: false, filters: [{ name: L("Программы", "Programs"), extensions: ["exe", "bat", "cmd", "lnk"] }] });
    if (typeof file === "string") setComps([...comps, { path: file, args: "", on: true, closeWith: true }]);
  };
  const name = (p: string) => p.split(/[\\/]/).pop() ?? p;
  return (
    <>
      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Автоперезаход", "Auto-rejoin")}</span>
          <span className="muted small">{L("При потере связи или кике за бездействие — повторный вход на тот же сервер", "On a lost connection or an idle kick — joins the same server again")}</span>
        </div>
        <Toggle on={settings.autoRejoin ?? false} label="auto-rejoin" onChange={(v) => void update({ autoRejoin: v })} />
      </div>

      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Итог сессии", "Session summary")}</span>
          <span className="muted small">{L("После закрытия Roblox — окно с играми, FPS, пингом и обрывами. Все сессии есть в «Активности»", "After Roblox closes — a window with the games, FPS, ping and drops. All sessions are in Activity")}</span>
        </div>
        <Toggle on={settings.sessionReport ?? true} label="session-report" onChange={(v) => void update({ sessionReport: v })} />
      </div>

      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Приоритет Roblox", "Roblox priority")}</span>
          <span className="muted small">{L("Высокий приоритет даёт Roblox больше процессорного времени и может замедлить другие программы", "A higher priority gives Roblox more CPU time and can slow other programs down")}</span>
        </div>
        <div className="seg">
          {([["normal", L("Обычный", "Normal")], ["above", L("Выше обычного", "Above normal")], ["high", L("Высокий", "High")]] as const).map(([id, label]) => (
            <button key={id} className={`seg__btn ${(settings.robloxPriority ?? "normal") === id ? "seg__btn--on" : ""}`} onClick={() => void update({ robloxPriority: id })}>{label}</button>
          ))}
        </div>
      </div>

      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Очистка памяти Roblox", "Trim Roblox's memory")}</span>
          <span className="muted small">{L("Освобождает оперативную память. Возможны кратковременные подлагивания сразу после очистки", "Frees RAM. Short stutters are possible right after a trim")}</span>
        </div>
        <div className="seg">
          {[0, 5, 15, 30].map((m) => (
            <button key={m} className={`seg__btn ${(settings.trimMemoryMin ?? 0) === m ? "seg__btn--on" : ""}`} onClick={() => void update({ trimMemoryMin: m })}>
              {m === 0 ? L("Выкл", "Off") : L(`${m} мин`, `${m} min`)}
            </button>
          ))}
        </div>
      </div>

      <div className="setting setting--col">
        <div className="row">
          <div className="setting__text grow">
            <span className="strong">{L("Программы вместе с Roblox", "Programs with Roblox")}</span>
            <span className="muted small">{L("Запускаются при старте Roblox", "Started when Roblox starts")}</span>
          </div>
          <button className="btn btn--ghost" onClick={() => void add()}><Icon name="plus" size={16} /> {L("Добавить", "Add")}</button>
        </div>
        {comps.length > 0 && (
          <div className="comps">
            {comps.map((c, i) => (
              <div className="comp" key={c.path + i}>
                <Toggle on={c.on} label={name(c.path)} onChange={(v) => setComps(comps.map((x, j) => (j === i ? { ...x, on: v } : x)))} />
                <div className="comp__main">
                  <span className="strong ellipsis" title={c.path}>{name(c.path)}</span>
                  <input className="input input--small" value={c.args} placeholder={L("Аргументы", "Arguments")}
                    onChange={(e) => setComps(comps.map((x, j) => (j === i ? { ...x, args: e.target.value } : x)))} />
                </div>
                <label className="check" title={L("Закрывать вместе с Roblox", "Close together with Roblox")}>
                  <input type="checkbox" checked={c.closeWith} onChange={(e) => setComps(comps.map((x, j) => (j === i ? { ...x, closeWith: e.target.checked } : x)))} />
                  {L("Закрывать с Roblox", "Close with Roblox")}
                </label>
                <button className="icon-btn icon-btn--danger" aria-label={L("Убрать", "Remove")} title={L("Убрать", "Remove")} onClick={() => setComps(comps.filter((_, j) => j !== i))}><Icon name="trash" size={16} /></button>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
