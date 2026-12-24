import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type ModSettings, type ThemeSettings, type ThemeStatus } from "../api";
import { Icon } from "./Icon";
import { ColorPick } from "./ColorPick";
import { Toggle } from "../pages/SettingsParts";
import { useStore } from "../store";

/** Ready gradients (the colours of well-known launcher themes). */
const PRESETS: { name: string; colors: string[]; angle: number }[] = [
  { name: "Kliko", colors: ["990000", "FF006E"], angle: 45 },
  { name: "Froststrap", colors: ["0BBAFB", "4285EC"], angle: 315 },
  { name: "Fishstrap", colors: ["0A2A3F", "1A699C"], angle: 315 },
  { name: "24K", colors: ["BF953F", "FCF6BA", "B38728"], angle: 45 },
  { name: "Network", colors: ["FF1A1A", "7A0000"], angle: 90 },
  { name: "Blue Star", colors: ["1E3C72", "4FC3F7"], angle: 45 },
  { name: "Aurora", colors: ["00F5A0", "00D9F5"], angle: 90 },
  { name: "Violet", colors: ["7F00FF", "E100FF"], angle: 45 },
  { name: "Sunset", colors: ["FF5F6D", "FFC371"], angle: 90 },
  { name: "Mono", colors: ["FFFFFF"], angle: 0 },
];
const ANGLES = [0, 45, 90, 135, 180, 225, 270, 315];
const PREVIEW = ["home", "users", "games", "settings", "search", "bell", "star", "heart", "smile", "close"];

const hex = (c: string) => `#${c}`;
const css = (t: Pick<ThemeSettings, "colors" | "angle">) =>
  t.colors.length === 1 ? hex(t.colors[0]) : `linear-gradient(${90 - t.angle}deg, ${t.colors.map(hex).join(", ")})`;
const same = (a: ThemeSettings, b: Pick<ThemeSettings, "colors" | "angle">) =>
  a.angle === b.angle && a.colors.join() === b.colors.join();

/** Colour theme: Roblox's own current icons recoloured with a gradient, made again after each Roblox update. */
export function ThemeMod({ m, set }: { m: ModSettings; set: (patch: Partial<ModSettings>) => void }) {
  const { L, fail, toast } = useStore();
  const t = m.theme;
  const [status, setStatus] = useState<ThemeStatus | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const first = useRef(true);

  useEffect(() => void api.themeStatus().then(setStatus).catch(() => {}), []);
  useEffect(() => {
    const off = listen<number>("theme:progress", (e) => setBusy(e.payload >= 1 ? null : e.payload));
    return () => void off.then((f) => f());
  }, []);

  // the theme is made shortly after the last change (fast: a second or two)
  const key = JSON.stringify(t);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!t.on) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      setBusy(0);
      api.themeApply()
        .then((s) => { setStatus(s); toast(L("Применится при следующем запуске Roblox", "Applies on the next Roblox launch"), "ok"); })
        .catch(fail)
        .finally(() => setBusy(null));
    }, 900);
    return () => window.clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const put = (patch: Partial<ThemeSettings>) => set({ theme: { ...t, ...patch } });
  const setColor = (i: number, v: string) => put({ colors: t.colors.map((c, j) => (j === i ? v.replace("#", "").toUpperCase() : c)) });
  const sample = (i: number, n: number) => {
    // colour of the gradient at this point of the preview row (enough for a hint)
    if (t.colors.length === 1) return hex(t.colors[0]);
    const pos = (i / Math.max(1, n - 1)) * (t.colors.length - 1);
    const a = Math.floor(pos), b = Math.min(t.colors.length - 1, a + 1), f = pos - a;
    const ch = (c: string, k: number) => parseInt(c.slice(k, k + 2), 16);
    const mix = (k: number) => Math.round(ch(t.colors[a], k) * (1 - f) + ch(t.colors[b], k) * f).toString(16).padStart(2, "0");
    return `#${mix(0)}${mix(2)}${mix(4)}`;
  };
  const coveredCursor = t.cursors && m.cursor !== "default";
  const coveredLock = t.shiftlock && m.shiftLock !== "default";

  return (
    <section className={`mod mod--wide thm ${t.on ? "thm--on" : ""}`}>
      <div className="mod__icon"><Icon name="star" size={22} /></div>
      <div className="tile__head">
        <h2 className="mod__title">{L("Цветная тема", "Colour theme")}</h2>
        <Toggle on={t.on} onChange={(on) => put({ on })} label={L("Цветная тема", "Colour theme")} />
      </div>
      <p className="muted small">{L(
        "Значки меню, верхней панели и списка игроков перекрашиваются градиентом. Тема собирается из файлов установленной версии Roblox и пересобирается после каждого его обновления.",
        "Icons of the menu, top bar and player list are recoloured with a gradient. The theme is made from the installed Roblox's files and made again after each Roblox update.",
      )}</p>

      <div className="thm__preview" style={{ ["--thm" as string]: css(t) }}>
        <span className="thm__bar" />
        <div className="thm__icons">
          {PREVIEW.map((n, i) => <span key={n} className="thm__ic" style={{ color: sample(i, PREVIEW.length), animationDelay: `${i * 40}ms` }}><Icon name={n} size={22} /></span>)}
        </div>
      </div>

      <div className="thm__row">
        <span className="small strong">{L("Готовые", "Presets")}</span>
        <div className="thm__presets">
          {PRESETS.map((p) => (
            <button key={p.name} className={`thm__preset ${same(t, p) ? "thm__preset--on" : ""}`} onClick={() => put({ colors: p.colors, angle: p.angle })}>
              <span className="thm__sw" style={{ background: css(p) }} />{p.name}
            </button>
          ))}
        </div>
      </div>

      <div className="thm__row">
        <span className="small strong">{L("Цвета", "Colours")}</span>
        <div className="row">
          {t.colors.map((c, i) => (
            <span key={i} className="thm__color">
              <ColorPick className="dotc" title={hex(c)} value={hex(c)} onChange={(v) => setColor(i, v)}><span className="thm__dot" style={{ background: hex(c) }} /></ColorPick>
              {t.colors.length > 1 && <button className="thm__x" aria-label={L("Убрать цвет", "Remove colour")} onClick={() => put({ colors: t.colors.filter((_, j) => j !== i) })}>×</button>}
            </span>
          ))}
          {t.colors.length < 4 && (
            <button className="dotc dotc--custom" title={L("Добавить цвет", "Add a colour")} aria-label={L("Добавить цвет", "Add a colour")} onClick={() => put({ colors: [...t.colors, t.colors[t.colors.length - 1]] })}><Icon name="plus" size={14} /></button>
          )}
        </div>
      </div>

      {t.colors.length > 1 && (
        <div className="thm__row">
          <span className="small strong">{L("Направление", "Direction")}</span>
          <div className="seg">
            {ANGLES.map((a) => (
              <button key={a} className={`seg__btn thm__ang ${t.angle === a ? "seg__btn--on" : ""}`} onClick={() => put({ angle: a })} aria-label={`${a}°`}>
                <span style={{ transform: `rotate(${-a}deg)` }}>→</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="thm__row">
        <span className="small strong">{L("Также", "Also")}</span>
        <div className="row thm__checks">
          <label className="check"><input type="checkbox" checked={t.cursors} onChange={(e) => put({ cursors: e.target.checked })} /> {L("Курсоры", "Cursors")}</label>
          <label className="check"><input type="checkbox" checked={t.shiftlock} onChange={(e) => put({ shiftlock: e.target.checked })} /> Shift-lock</label>
          <label className="check"><input type="checkbox" checked={t.emoteWheel} onChange={(e) => put({ emoteWheel: e.target.checked })} /> {L("Колесо эмоций", "Emote wheel")}</label>
          <label className="check" title={L("Блик на заглушках при загрузке, фон страницы игры, экрана входа и колеса эмоций. Остальные фоны рисует код Roblox, файлами они не меняются.", "The glare on loading placeholders, the game page, sign-in and emote wheel backgrounds. Other backgrounds are drawn by Roblox's code and can't be changed by files.")}><input type="checkbox" checked={t.backgrounds} onChange={(e) => put({ backgrounds: e.target.checked })} /> {L("Блик загрузки и фоны-картинки", "Loading glare and picture backgrounds")}</label>
        </div>
      </div>
      {(coveredCursor || coveredLock) && (
        <p className="warn small">⚠ {L(
          `${coveredCursor ? "Курсор" : ""}${coveredCursor && coveredLock ? " и " : ""}${coveredLock ? "shift-lock" : ""} выбран ниже и перекрывает тему.`,
          `The ${coveredCursor ? "cursor" : ""}${coveredCursor && coveredLock ? " and " : ""}${coveredLock ? "shift-lock" : ""} picked below covers the theme. Set it to "Default" to see the theme's.`,
        )} <button className="linkbtn" onClick={() => set({ ...(coveredCursor ? { cursor: "default" as const } : {}), ...(coveredLock ? { shiftLock: "default" as const } : {}) })}>{L("Сделать «Обычный»", "Set to Default")}</button></p>
      )}

      {busy !== null ? (
        <div className="thm__busy"><div className="bar"><div className="bar__fill" style={{ width: `${Math.max(4, busy * 100)}%` }} /></div><span className="muted small">{L("Сборка темы", "Making the theme")}</span></div>
      ) : t.on && status && (
        <span className="muted small">{status.ready ? L(`Собрана для Roblox ${status.version}`, `Made for Roblox ${status.version}`) : L("Будет собрана при запуске Roblox", "Will be made on the Roblox launch")}</span>
      )}
    </section>
  );
}
