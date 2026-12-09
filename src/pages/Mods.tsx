import { useCallback, useEffect, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type ModSettings, type ModsInfo } from "../api";
import { Icon } from "../components/Icon";
import { useStore } from "../store";

type Kind = "death" | "cursor" | "font" | "shiftlock";

export function Mods() {
  const { L, settings, update, fail, toast } = useStore();
  const [info, setInfo] = useState<ModsInfo | null>(null);
  const load = useCallback(() => void api.modsInfo().then(setInfo).catch(fail), [fail]);
  useEffect(load, [load]);
  if (!settings) return null;
  const m = settings.mods;

  const set = (patch: Partial<ModSettings>) => void update({ mods: { ...m, ...patch } });

  const pick = async (kind: Kind) => {
    const filters = {
      death: [{ name: L("Звук", "Sound"), extensions: ["ogg", "mp3", "wav"] }],
      cursor: [{ name: "PNG", extensions: ["png"] }],
      shiftlock: [{ name: "PNG", extensions: ["png"] }],
      font: [{ name: L("Шрифт", "Font"), extensions: ["ttf", "otf"] }],
    }[kind];
    const file = await open({ multiple: false, filters });
    if (typeof file !== "string") return;
    try {
      await api.modsImport(kind, file);
      await update({});
      load();
      toast(L("Готово — применится при следующем запуске Roblox", "Done — applies on the next Roblox launch"), "ok");
    } catch (e) {
      fail(e);
    }
  };

  const customName = (k: Kind) =>
    k === "death" ? info?.customDeath : k === "cursor" ? info?.customCursor : k === "shiftlock" ? info?.customShiftLock : info?.customFont;
  const customBtn = (k: Kind, on: boolean) => (
    <button className={`seg__btn ${on ? "seg__btn--on" : ""}`} onClick={() => (customName(k) && !on ? set({ [k === "death" ? "deathSound" : k]: "custom" } as Partial<ModSettings>) : void pick(k))}>
      {customName(k) ? L("Свой файл", "Custom file") : L("Выбрать файл…", "Pick a file…")}
    </button>
  );

  return (
    <div className="page">
      <div className="headline">
        <h1>{L("Моды", "Mods")}</h1>
      </div>

      <div className="mgrid">
        <section className="mod">
          <div className="mod__icon"><Icon name="sound" size={22} /></div>
          <h2 className="mod__title">{L("Звук смерти", "Death sound")}</h2>
          <div className="seg">
            <button className={`seg__btn ${m.deathSound === "default" ? "seg__btn--on" : ""}`} onClick={() => set({ deathSound: "default" })}>{L("Как в Roblox", "Roblox default")}</button>
            <button className={`seg__btn ${m.deathSound === "oof" ? "seg__btn--on" : ""}`} onClick={() => set({ deathSound: "oof" })}>{L("Классический oof", "Classic oof")}</button>
            {customBtn("death", m.deathSound === "custom")}
          </div>
          {info?.customDeath && <span className="mod__file"><Icon name="file" size={14} /> {info.customDeath} <button className="linkbtn" onClick={() => void pick("death")}>{L("заменить", "replace")}</button></span>}
        </section>

        <section className="mod">
          <div className="mod__icon"><Icon name="cursor" size={22} /></div>
          <h2 className="mod__title">{L("Курсор", "Cursor")}</h2>
          <div className="cursors">
            {([
              ["default", L("Как в Roblox", "Roblox default"), null],
              ["blocks", "AniBlox", "/cursors/blocks.png"],
              ["arrow", L("Стрелка", "Arrow"), "/cursors/arrow.png"],
              ["dot", L("Точка", "Dot"), "/cursors/dot.png"],
            ] as const).map(([id, label, img]) => (
              <button key={id} className={`cur ${m.cursor === id ? "cur--on" : ""}`} onClick={() => set({ cursor: id })}>
                <span className="cur__view">{img ? <img src={img} alt="" /> : <span className="muted small">—</span>}</span>
                <span className="small strong">{label}</span>
              </button>
            ))}
            <button className={`cur ${m.cursor === "custom" ? "cur--on" : ""}`} onClick={() => (info?.customCursor && m.cursor !== "custom" ? set({ cursor: "custom" }) : void pick("cursor"))}>
              <span className="cur__view"><Icon name="plus" size={18} /></span>
              <span className="small strong">{info?.customCursor ? L("Свой PNG", "Custom PNG") : L("Выбрать PNG…", "Pick PNG…")}</span>
            </button>
          </div>
          <p className="muted small">{L("Свой: PNG 64×64, остриё в центре", "Custom: 64×64 PNG, tip in the centre")}</p>
        </section>

        <section className="mod">
          <div className="mod__icon"><Icon name="lock" size={22} /></div>
          <h2 className="mod__title">{L("Курсор шифт-лока", "Shift-lock cursor")}</h2>
          <div className="cursors">
            {([
              ["default", L("Как в Roblox", "Roblox default"), null],
              ["blocks", "AniBlox", "/cursors/lock-blocks.png"],
              ["ring", L("Кольцо", "Ring"), "/cursors/lock-ring.png"],
              ["plus", L("Прицел", "Crosshair"), "/cursors/lock-plus.png"],
            ] as const).map(([id, label, img]) => (
              <button key={id} className={`cur ${m.shiftLock === id ? "cur--on" : ""}`} onClick={() => set({ shiftLock: id })}>
                <span className="cur__view">{img ? <img src={img} alt="" style={{ width: 32, height: 32 }} /> : <span className="muted small">—</span>}</span>
                <span className="small strong">{label}</span>
              </button>
            ))}
            <button className={`cur ${m.shiftLock === "custom" ? "cur--on" : ""}`} onClick={() => (info?.customShiftLock && m.shiftLock !== "custom" ? set({ shiftLock: "custom" }) : void pick("shiftlock"))}>
              <span className="cur__view"><Icon name="plus" size={18} /></span>
              <span className="small strong">{info?.customShiftLock ? L("Свой PNG", "Custom PNG") : L("Выбрать PNG…", "Pick PNG…")}</span>
            </button>
          </div>
          <p className="muted small">{L("Свой: PNG 32×32", "Custom: 32×32 PNG")}</p>
        </section>

        <section className="mod">
          <div className="mod__icon"><Icon name="font" size={22} /></div>
          <h2 className="mod__title">{L("Шрифт", "Font")}</h2>
          <div className="fonts">
            {([
              ["default", L("Как в Roblox", "Roblox default"), ""],
              ["aniblox", "AniBlock", "AB AniBlox"],
              ["comfortaa", "Comfortaa", "AB Comfortaa"],
              ["unbounded", "Unbounded", "AB Unbounded"],
              ["nunito", "Nunito", "AB Nunito"],
              ["pixel", L("Пиксели", "Pixel"), "AB Pixel"],
              ["rubikmono", "Rubik Mono", "AB RubikMono"],
            ] as const).map(([id, label, family]) => (
              <button key={id} className={`fontopt ${m.font === id ? "fontopt--on" : ""}`} onClick={() => set({ font: id })}>
                <span className="fontopt__sample" style={family ? { fontFamily: `"${family}"` } : undefined}>Аа Bb</span>
                <span className="small strong">{label}</span>
              </button>
            ))}
            <button className={`fontopt ${m.font === "custom" ? "fontopt--on" : ""}`} onClick={() => (info?.customFont && m.font !== "custom" ? set({ font: "custom" }) : void pick("font"))}>
              <span className="fontopt__sample"><Icon name="plus" size={18} /></span>
              <span className="small strong">{info?.customFont ? L("Свой", "Custom") : L("Свой .ttf…", "Own .ttf…")}</span>
            </button>
          </div>
          {info?.customFont && <span className="mod__file"><Icon name="file" size={14} /> {info.customFont} <button className="linkbtn" onClick={() => void pick("font")}>{L("заменить", "replace")}</button></span>}
        </section>

        <section className="mod mod--wide">
          <div className="mod__icon"><Icon name="folder" size={22} /></div>
          <div className="tile__head">
            <h2 className="mod__title">{L("Свои файлы", "Your own files")}</h2>
            <button className="btn btn--ghost" onClick={() => void api.openModsFolder().then(load).catch(fail)}><Icon name="folder" size={16} /> {L("Открыть папку модов", "Open mods folder")}</button>
          </div>
          <p className="muted small">{L("Файлы из папки модов заменяют такие же файлы игры. Программы и скрипты не подменяются.", "Files in the mods folder replace the same game files. Programs and scripts are never swapped.")}</p>
          {info && info.files.length > 0 && (
            <ul className="modfiles">
              {info.files.map((f) => <li key={f} className="mono small">{f}</li>)}
            </ul>
          )}
          {info && info.rejected.length > 0 && (
            <p className="warn small">⚠ {L("Пропущены (не данные игры или запрещённый тип):", "Skipped (not game data or a blocked type):")} {info.rejected.join(", ")}</p>
          )}
          <button className="linkbtn" onClick={load}>{L("Обновить список", "Refresh list")}</button>
        </section>
      </div>
    </div>
  );
}
