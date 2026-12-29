import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type ModSet, type ModSets, type ModSettings, type ModsInfo } from "../api";
import { Icon } from "../components/Icon";
import { useStore } from "../store";
import { GuideWindow } from "../components/GuideWindow";
import { ModCatalog } from "../components/ModCatalog";
import { ThemeMod } from "../components/ThemeMod";
import { VisualMods } from "../components/VisualMods";
import { getCurrentWebview } from "@tauri-apps/api/webview";

type Kind = "death" | "cursor" | "font" | "shiftlock" | "emoji" | `snd-${string}`;
/** What the crop window cuts a picture for, and the size it comes out at. */
type CropKind = "cursor" | "shiftlock" | "shortcut";
const CROP: Record<CropKind, { size: number; fit: boolean; round: boolean }> = {
  // cursors: the whole picture fits in at first (they're mostly on a transparent background), the tip is the centre
  cursor: { size: 64, fit: true, round: false },
  shiftlock: { size: 32, fit: true, round: false },
  // the shortcut icon: the picture covers the square
  shortcut: { size: 256, fit: false, round: true },
};
const IMAGES = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];
const extOf = (p: string) => (p.split(".").pop() ?? "").toLowerCase();
async function bitmapOf(b64: string) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return createImageBitmap(new Blob([bytes]));
}

/**
 * Files dragged in from Explorer: whatever slot (an element with data-filedrop) is under the pointer
 * lights up, and gets the file on drop. The window takes file drops itself, so it tells us where.
 */
function useFileDrop(onFile: (kind: string, path: string) => void) {
  const cb = useRef(onFile);
  cb.current = onFile;
  useEffect(() => {
    let lit: Element | null = null;
    const light = (el: Element | null) => {
      if (el === lit) return;
      lit?.classList.remove("filedrop--over");
      el?.classList.add("filedrop--over");
      lit = el;
    };
    const slotAt = (x: number, y: number) => {
      const k = window.devicePixelRatio || 1;
      return document.elementFromPoint(x / k, y / k)?.closest("[data-filedrop]") ?? null;
    };
    let off: Promise<() => void>;
    try {
      off = getCurrentWebview().onDragDropEvent((e) => {
      const p = e.payload;
      if (p.type === "enter" || p.type === "over") {
        document.body.classList.add("filedrop");
        light(slotAt(p.position.x, p.position.y));
      } else if (p.type === "drop") {
        const slot = slotAt(p.position.x, p.position.y);
        light(null);
        document.body.classList.remove("filedrop");
        const kind = slot?.getAttribute("data-filedrop");
        if (kind && p.paths[0]) cb.current(kind, p.paths[0]);
      } else {
        light(null);
        document.body.classList.remove("filedrop");
      }
      });
    } catch {
      off = Promise.resolve(() => {});
    }
    return () => {
      light(null);
      document.body.classList.remove("filedrop");
      void off.then((f) => f());
    };
  }, []);
}

export function Mods() {
  const { L, settings, update, fail, toast } = useStore();
  const [info, setInfo] = useState<ModsInfo | null>(null);
  const load = useCallback(() => void api.modsInfo().then(setInfo).catch(fail), [fail]);
  useEffect(load, [load]);
  const [crop, setCrop] = useState<{ kind: CropKind; img: ImageBitmap } | null>(null);
  const [shortcut, setShortcut] = useState<string | null>(null);
  useEffect(() => void api.shortcutIconGet().then(setShortcut).catch(() => {}), []);
  const takeRef = useRef<(kind: Kind | "shortcut", file: string) => Promise<void>>(async () => {});
  useFileDrop((kind, file) => void takeRef.current(kind as Kind | "shortcut", file));
  if (!settings) return null;
  const m = settings.mods;

  const set = (patch: Partial<ModSettings>) => void update({ mods: { ...m, ...patch } });

  /** A file for a slot, picked in the dialog or dropped from Explorer. Pictures go through the crop window. */
  const take = async (kind: Kind | "shortcut", file: string) => {
    try {
      if (kind === "cursor" || kind === "shiftlock" || kind === "shortcut") {
        if (!IMAGES.includes(extOf(file))) throw new Error(L("Нужна картинка: png, jpg, webp или gif", "A picture is needed: png, jpg, webp or gif"));
        setCrop({ kind, img: await bitmapOf(await api.modsReadImage(file)) });
        return;
      }
      await api.modsImport(kind, file);
      await update({});
      load();
      toast(L("Применится при следующем запуске Roblox", "Applies on the next Roblox launch"), "ok");
    } catch (e) {
      fail(e);
    }
  };
  takeRef.current = take;

  const pick = async (kind: Kind | "shortcut") => {
    const sound = [{ name: L("Звук", "Sound"), extensions: ["ogg", "mp3", "wav"] }];
    const picture = [{ name: L("Картинка", "Picture"), extensions: IMAGES }];
    const filters = kind.startsWith("snd-") ? sound : {
      death: sound,
      cursor: picture,
      shiftlock: picture,
      shortcut: picture,
      font: [{ name: L("Шрифт", "Font"), extensions: ["ttf", "otf"] }],
      emoji: [{ name: L("Шрифт эмодзи", "Emoji font"), extensions: ["ttf", "otf"] }],
    }[kind as "death"];
    const file = await open({ multiple: false, filters });
    if (typeof file === "string") await take(kind, file);
  };

  const reset = async (kind: string) => {
    try {
      await api.modsReset(kind);
      await update({});
      load();
    } catch (e) {
      fail(e);
    }
  };

  const cropped = async (kind: CropKind, png: string) => {
    setCrop(null);
    try {
      if (kind === "shortcut") {
        setShortcut(await api.shortcutIconSet(png));
        toast(settings.handleLinks ? L("Ярлык Roblox обновлён", "Roblox shortcut updated") : L("Сохранено. Ярлык изменится после включения «Запускать Roblox через AniBlox»", "Saved. The shortcut changes once \"Run Roblox through AniBlox\" is on"), "ok");
        return;
      }
      await api.modsImportPng(kind, png);
      await update({});
      load();
      toast(L("Применится при следующем запуске Roblox", "Applies on the next Roblox launch"), "ok");
    } catch (e) {
      fail(e);
    }
  };

  return (
    <div className="page">
      <div className="headline">
        <h1>{L("Моды", "Mods")}</h1>
      </div>

      <ModSetsBar reload={load} />

      <div className="mgrid">
        {!settings.mini && <VisualMods m={m} />}

        <ThemeMod m={m} set={set} />

        <section className="mod" data-filedrop="cursor">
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
              <span className="small strong">{info?.customCursor ? L("Свой", "Own") : L("Своя картинка…", "Own picture…")}</span>
            </button>
          </div>
          <p className="muted small">{L("У своего курсора остриё — в центре картинки", "Your own cursor's tip is the picture's centre")}
            {info?.customCursor && <> · <button className="linkbtn" onClick={() => void pick("cursor")}>{L("заменить", "replace")}</button> · <button className="linkbtn" onClick={() => void reset("cursor")}>{L("убрать свой", "remove own")}</button></>}</p>
        </section>

        <section className="mod" data-filedrop="shiftlock">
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
              <span className="small strong">{info?.customShiftLock ? L("Свой", "Own") : L("Своя картинка…", "Own picture…")}</span>
            </button>
          </div>
          {info?.customShiftLock && <p className="muted small"><button className="linkbtn" onClick={() => void pick("shiftlock")}>{L("заменить свой", "replace own")}</button> · <button className="linkbtn" onClick={() => void reset("shiftlock")}>{L("убрать", "remove")}</button></p>}
        </section>

        <section className="mod" data-filedrop="font">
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
          {info?.customFont && <span className="mod__file"><Icon name="file" size={14} /> {info.customFont} <button className="linkbtn" onClick={() => void pick("font")}>{L("заменить", "replace")}</button> · <button className="linkbtn" onClick={() => void reset("font")}>{L("убрать", "remove")}</button></span>}
        </section>

        <ShortcutMod icon={shortcut} pick={() => void pick("shortcut")} reset={() => void api.shortcutIconSet(null).then(setShortcut).catch(fail)} />

        <EmojiMod m={m} set={set} info={info} pick={() => void pick("emoji")} reload={load} />

        <SoundsMod info={info} m={m} set={set} pick={(slot) => void pick(slot === "death" ? "death" : `snd-${slot}`)} reload={load} />

        <ModCatalog m={m} set={set} />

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
      <Cropper img={crop?.img ?? null} kind={crop?.kind ?? "shortcut"} onClose={() => setCrop(null)} onDone={(png) => { if (crop) void cropped(crop.kind, png); }} />
    </div>
  );
}

const EMOJI: [string, string, string][] = [
  ["default", "Как в Roblox", "Roblox default"],
  ["catmoji", "Котики", "Catmoji"],
  ["emojione", "EmojiOne", "EmojiOne"],
  ["win98", "Windows 98", "Windows 98"],
  ["t3ch", "Twemoji t3ch", "Twemoji t3ch"],
  ["mona", "Пиксельные", "Pixel"],
  ["noto", "Noto ч/б", "Noto mono"],
  ["openmoji", "OpenMoji ч/б", "OpenMoji mono"],
];
const SAMPLE = "😀😂🔥👍❤️🎮";

/** Chat emoji style: each option shows real emoji in its own font (fetched once). */
function EmojiMod({ m, set, info, pick, reload }: { m: ModSettings; set: (p: Partial<ModSettings>) => void; info: ModsInfo | null; pick: () => void; reload: () => void }) {
  const { L, fail, update } = useStore();
  const [ready, setReady] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState("");
  // previews: load each style's font into the page under its own name
  useEffect(() => {
    let live = true;
    for (const key of ["twemoji", ...EMOJI.slice(1).map(([k]) => k)]) {
      api.modsEmoji(key).then(async (b64) => {
        const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const face = new FontFace(`ABEmoji-${key}`, bytes);
        await face.load();
        document.fonts.add(face);
        if (live) setReady((r) => ({ ...r, [key]: true }));
      }).catch(() => {});
    }
    return () => { live = false; };
  }, []);
  const choose = async (key: string) => {
    setBusy(key);
    try {
      await api.modsEmoji(key);
      set({ emoji: key });
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  };
  return (
    <section className="mod mod--wide" data-filedrop="emoji">
      <div className="mod__icon"><Icon name="smile" size={22} /></div>
      <h2 className="mod__title">{L("Эмодзи в чате", "Chat emoji")}</h2>
      <div className="emojis">
        {EMOJI.map(([key, ru, en], i) => (
          <button key={key} className={`emo pop ${(m.emoji || "default") === key ? "emo--on" : ""}`} style={{ ["--i" as string]: i }} disabled={busy === key}
            onClick={() => (key === "default" ? set({ emoji: "default" }) : void choose(key))}>
            <span className={`emo__sample ${!ready[key === "default" ? "twemoji" : key] ? "emo__sample--wait" : ""}`} style={{ fontFamily: `"ABEmoji-${key === "default" ? "twemoji" : key}"` }}>{SAMPLE}</span>
            <span className="small strong">{L(ru, en)}</span>
          </button>
        ))}
        <button className={`emo pop ${m.emoji === "custom" ? "emo--on" : ""}`} style={{ ["--i" as string]: EMOJI.length }}
          onClick={() => (info?.customEmoji && m.emoji !== "custom" ? set({ emoji: "custom" }) : pick())}>
          <span className="emo__sample"><Icon name="plus" size={20} /></span>
          <span className="small strong">{info?.customEmoji ? L("Свой шрифт", "Own font") : L("Свой .ttf…", "Own .ttf…")}</span>
        </button>
      </div>
      <p className="muted small">{L("Свой шрифт: цветной COLRv0, как в наборе rbxcustom-fontemojis.", "Own font: colour COLRv0, like the rbxcustom-fontemojis set.")}
        {info?.customEmoji && <> <button className="linkbtn" onClick={() => void api.modsReset("emoji").then(() => { reload(); void update({}); }).catch(fail)}>{L("убрать свой", "remove own")}</button></>}
      </p>
    </section>
  );
}

type SoundDef = [slot: string, ru: string, en: string, icon: string];
const SOUND_GROUPS: { ru: string; en: string; items: SoundDef[] }[] = [
  { ru: "Персонаж", en: "Character", items: [
    ["jump", "Прыжок", "Jump", "upload"],
    ["land", "Приземление", "Landing", "download"],
    ["steps", "Шаги", "Footsteps", "activity"],
    ["fall", "Падение", "Falling", "download"],
    ["getup", "Подъём", "Getting up", "user"],
    ["swim", "Плавание", "Swimming", "wifi"],
  ] },
  { ru: "Смерть", en: "Death", items: [["death", "Звук смерти", "Death sound", "close"]] },
  { ru: "Мир", en: "World", items: [
    ["explosion", "Взрыв", "Explosion", "flags"],
    ["splash", "Всплеск воды", "Water splash", "wifi"],
  ] },
  { ru: "Интерфейс", en: "Interface", items: [["slider", "Ползунок громкости", "Volume slider", "sound"]] },
];

let playing: HTMLAudioElement | null = null;

/** Sounds by group: listen to what plays now, put your own file in, or go back. */
function SoundsMod({ info, m, set, pick, reload }: { info: ModsInfo | null; m: ModSettings; set: (p: Partial<ModSettings>) => void; pick: (slot: string) => void; reload: () => void }) {
  const { L, fail, toast } = useStore();
  const [now, setNow] = useState("");
  // leaving the page stops the sound being listened to
  useEffect(() => () => { if (playing) { playing.pause(); playing = null; } }, []);
  const own = new Set(info?.sounds ?? []);
  const isOwn = (slot: string) => (slot === "death" ? m.deathSound === "custom" : own.has(slot));
  const listen = async (slot: string) => {
    if (playing) { playing.pause(); playing = null; }
    if (now === slot) return setNow("");
    try {
      const [mime, b64] = (await api.modsSound(slot)).split(";");
      const a = new Audio(`data:${mime};base64,${b64}`);
      a.volume = 0.7;
      playing = a;
      setNow(slot);
      a.onended = () => setNow((x) => (x === slot ? "" : x));
      await a.play();
    } catch (e) {
      setNow("");
      fail(e);
    }
  };
  let n = 0;
  return (
    <section className="mod mod--wide snd">
      <div className="mod__icon"><Icon name="sound" size={22} /></div>
      <h2 className="mod__title">{L("Звуки", "Sounds")}</h2>
      <div className="sgroups">
        {SOUND_GROUPS.map((g) => (
          <div key={g.en} className="sgroup">
            <span className="eyebrow">{L(g.ru, g.en)}</span>
            {g.items.map(([slot, ru, en, icon]) => (
              <div key={slot} data-filedrop={slot === "death" ? "death" : `snd-${slot}`} className={`snd pop ${isOwn(slot) ? "snd--own" : ""} ${now === slot ? "snd--playing" : ""}`} style={{ ["--i" as string]: n++ }}>
                <button className="snd__play" onClick={() => void listen(slot)} aria-label={L("Послушать", "Listen")} title={L("Послушать", "Listen")}>
                  <Icon name={now === slot ? "close" : "play"} size={13} />
                  <span className="snd__wave" aria-hidden="true"><i /><i /><i /></span>
                </button>
                <span className="snd__text">
                  <span className="strong"><Icon name={icon} size={13} /> {L(ru, en)}</span>
                  {slot === "death" ? (
                    <span className="snd__seg">
                      {([["default", L("Roblox", "Roblox")], ["oof", "oof"], ["custom", L("свой", "own")]] as const).map(([k, label]) => (
                        <button key={k} className={`snd__chip ${m.deathSound === k ? "snd__chip--on" : ""}`}
                          onClick={() => (k === "custom" && !info?.customDeath ? pick("death") : set({ deathSound: k }))}>{label}</button>
                      ))}
                    </span>
                  ) : (
                    <span className="muted small">{isOwn(slot) ? L("свой файл", "own file") : L("как в Roblox", "Roblox default")}</span>
                  )}
                </span>
                <span className="snd__btns">
                  <button className="btn btn--ghost btn--small" onClick={() => pick(slot)}>{isOwn(slot) || (slot === "death" && info?.customDeath) ? L("Заменить", "Replace") : L("Свой…", "Own…")}</button>
                  {slot !== "death" && own.has(slot) && (
                    <button className="btn btn--ghost btn--icon btn--small" title={L("Вернуть как было", "Back to default")} aria-label={L("Вернуть как было", "Back to default")}
                      onClick={() => void api.modsReset(`snd-${slot}`).then(() => { reload(); toast(L("Вернётся при следующем запуске Roblox", "Back on the next Roblox launch"), "ok"); }).catch(fail)}>
                      <Icon name="undo" size={14} />
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
        ))}
      </div>
      <p className="muted small">{L("Свой звук: .ogg, .mp3 или .wav. Клики в меню Roblox берёт со своих серверов, их не заменить.", "Own sound: .ogg, .mp3 or .wav. Roblox menu clicks come from its servers and can't be swapped.")}</p>
    </section>
  );
}

/** The Roblox shortcut on the desktop: any picture, framed by the player. */
function ShortcutMod({ icon, pick, reset }: { icon: string | null; pick: () => void; reset: () => void }) {
  const { L } = useStore();
  // the usual Roblox icon, taken from the Roblox client, for the "default" preview
  const [stock, setStock] = useState<string | null>(null);
  useEffect(() => void api.shortcutDefaultIcon().then(setStock).catch(() => {}), []);
  return (
    <section className="mod" data-filedrop="shortcut">
      <div className="mod__icon"><Icon name="desktop" size={22} /></div>
      <h2 className="mod__title">{L("Иконка ярлыка Roblox", "Roblox shortcut icon")}</h2>
      <div className="scut">
        <span className="scut__view" title={icon ? undefined : L("Обычная иконка Roblox", "The usual Roblox icon")}>
          {icon ? <img key={icon.slice(-24)} className="pop" src={`data:image/png;base64,${icon}`} alt="" />
            : stock ? <img key="stock" className="pop" src={`data:image/png;base64,${stock}`} alt="" />
            : <span className="muted small">{L("обычная", "default")}</span>}
        </span>
        <div className="scut__btns">
          <button className="btn" onClick={pick}><Icon name="upload" size={15} /> {L("Своя картинка…", "Own picture…")}</button>
          {icon && <button className="btn btn--ghost" onClick={reset}>{L("Вернуть обычную", "Back to default")}</button>}
        </div>
      </div>
    </section>
  );
}

/** Pick the part of the picture for the icon: drag to move, wheel or slider to zoom. */
function Cropper({ img, kind, onClose, onDone }: { img: ImageBitmap | null; kind: CropKind; onClose: () => void; onDone: (png: string) => void }) {
  const { L } = useStore();
  const VIEW = 300;
  const { size: OUT, fit, round: canRound } = CROP[kind];
  const minZoom = fit ? 0.25 : 1;
  const [zoom, setZoom] = useState(1);
  const [pos, setPos] = useState({ x: 0, y: 0 });
  const [round, setRound] = useState(false);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const shown = img;
  // zoom 1: the picture covers the square (icon) or fits whole inside it (cursors)
  const base = shown ? VIEW / (fit ? Math.max(shown.width, shown.height) : Math.min(shown.width, shown.height)) : 1;
  const scale = base * zoom;
  const clamp = (p: { x: number; y: number }, z = zoom) => {
    if (!shown) return p;
    const w = shown.width * base * z;
    const h = shown.height * base * z;
    // bigger than the frame: no empty edge; smaller: it stays inside the frame
    const mx = Math.abs(w - VIEW) / 2;
    const my = Math.abs(h - VIEW) / 2;
    return { x: Math.max(-mx, Math.min(mx, p.x)), y: Math.max(-my, Math.min(my, p.y)) };
  };
  useEffect(() => { setZoom(1); setPos({ x: 0, y: 0 }); }, [img]);
  useEffect(() => {
    const c = canvas.current;
    if (!c || !shown) return;
    const g = c.getContext("2d")!;
    g.clearRect(0, 0, VIEW, VIEW);
    g.imageSmoothingQuality = "high";
    const w = shown.width * scale;
    const h = shown.height * scale;
    g.drawImage(shown, VIEW / 2 - w / 2 + pos.x, VIEW / 2 - h / 2 + pos.y, w, h);
  }, [shown, scale, pos]);
  const drag = (e: React.PointerEvent) => {
    const sx = e.clientX - pos.x;
    const sy = e.clientY - pos.y;
    const move = (ev: PointerEvent) => setPos(clamp({ x: ev.clientX - sx, y: ev.clientY - sy }));
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const setZ = (z: number) => {
    const nz = Math.max(minZoom, Math.min(5, z));
    setZoom(nz);
    setPos((p) => clamp({ x: (p.x * nz) / zoom, y: (p.y * nz) / zoom }, nz));
  };
  const done = () => {
    if (!shown) return;
    const out = document.createElement("canvas");
    out.width = out.height = OUT;
    const g = out.getContext("2d")!;
    g.imageSmoothingQuality = "high";
    if (round && canRound) {
      g.beginPath();
      g.roundRect(0, 0, OUT, OUT, OUT * 0.22);
      g.clip();
    }
    const k = OUT / VIEW;
    const w = shown.width * scale * k;
    const h = shown.height * scale * k;
    g.drawImage(shown, OUT / 2 - w / 2 + pos.x * k, OUT / 2 - h / 2 + pos.y * k, w, h);
    onDone(out.toDataURL("image/png").split(",")[1]);
  };
  return (
    <GuideWindow open={!!img} onClose={onClose} icon={kind === "shortcut" ? "desktop" : kind === "cursor" ? "cursor" : "lock"}
      title={kind === "shortcut" ? L("Иконка ярлыка", "Shortcut icon") : kind === "cursor" ? L("Свой курсор", "Own cursor") : L("Свой курсор шифт-лока", "Own shift-lock cursor")}>
      <div className="crop">
        <div className={`crop__frame ${round && canRound ? "crop__frame--round" : ""} ${fit ? "crop__frame--cursor" : ""}`} style={{ width: VIEW, height: VIEW }}
          onPointerDown={drag} onWheel={(e) => setZ(zoom * (e.deltaY < 0 ? 1.1 : 0.9))}>
          <canvas ref={canvas} width={VIEW} height={VIEW} />
        </div>
        <div className="crop__side">
          <label className="crop__zoom">
            <Icon name="search" size={14} />
            <input type="range" min={minZoom} max={5} step={0.01} value={zoom} onChange={(e) => setZ(Number(e.target.value))} />
          </label>
          {canRound && (
            <div className="seg">
              <button className={`seg__btn ${!round ? "seg__btn--on" : ""}`} onClick={() => setRound(false)}>{L("Квадрат", "Square")}</button>
              <button className={`seg__btn ${round ? "seg__btn--on" : ""}`} onClick={() => setRound(true)}>{L("Скруглить", "Rounded")}</button>
            </div>
          )}
          <span className="muted small">{L("Тяни картинку, колёсико — масштаб", "Drag to move, wheel to zoom")}</span>
          <button className="btn" onClick={done}><Icon name="check" size={15} /> {L("Готово", "Done")}</button>
        </div>
      </div>
    </GuideWindow>
  );
}


/**
 * Mod sets: the picks and own files of this page under a name, switched with one click.
 * What the page shows is always the active set; a new set starts as Roblox's own.
 */
function ModSetsBar({ reload }: { reload: () => void }) {
  const { L, fail, update, openMenu, remember } = useStore();
  const [sets, setSets] = useState<ModSets | null>(null);
  const [naming, setNaming] = useState<{ mode: "new" | "copy" | "rename"; id: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api.modSets().then(setSets).catch(fail), [fail]);
  if (!sets) return null;

  const label = (s: ModSet) => s.name || L("Основной", "Main");
  const active = sets.sets.find((s) => s.id === sets.active) ?? sets.sets[0];

  /** Runs a change of sets, then brings the page (picks and own files) up to date. */
  const run = async <T,>(job: () => Promise<T>): Promise<T | undefined> => {
    if (busy) return undefined;
    setBusy(true);
    try {
      const r = await job();
      await update({}, { silent: true });
      reload();
      return r;
    } catch (e) {
      fail(e);
      return undefined;
    } finally {
      setBusy(false);
    }
  };

  const switchTo = (id: string) => {
    if (id === sets.active) return;
    void run(async () => setSets((await api.modSetSwitch(id)).sets));
  };

  const finish = () => {
    if (!naming) return;
    const name = naming.value.trim();
    if (!name) return setNaming(null);
    const n = naming;
    setNaming(null);
    if (n.mode === "rename") return void api.modSetRename(n.id, name).then(setSets).catch(fail);
    void run(async () => {
      setSets((await api.modSetCreate(name, n.mode === "copy")).sets);
    });
  };

  const remove = (set: ModSet) => {
    if (sets.sets.length <= 1) return;
    const index = sets.sets.findIndex((s) => s.id === set.id);
    const wasActive = set.id === sets.active;
    void run(async () => {
      setSets((await api.modSetDelete(set.id)).sets);
      remember(L(`Набор «${label(set)}» удалён`, `Set "${label(set)}" deleted`), async () => {
        let back = await api.modSetRestore(set, index);
        if (wasActive) back = (await api.modSetSwitch(set.id)).sets;
        setSets(back);
        await update({}, { silent: true });
        reload();
      });
    });
  };

  const menu = (e: React.MouseEvent, set: ModSet) => openMenu(e, [
    { label: L("Переименовать", "Rename"), icon: "pen", onClick: () => setNaming({ mode: "rename", id: set.id, value: label(set) }) },
    ...(sets.sets.length > 1 ? [{ label: L("Удалить", "Delete"), icon: "trash", danger: true, onClick: () => remove(set) }] : []),
  ]);

  return (
    <section className="profilebar">
      {naming ? (
        <form className="row grow" onSubmit={(e) => { e.preventDefault(); finish(); }}>
          <input className="input grow" autoFocus value={naming.value} placeholder={L("Название набора", "Set name")} maxLength={40}
            onChange={(e) => setNaming({ ...naming, value: e.target.value })} onKeyDown={(e) => e.key === "Escape" && setNaming(null)} />
          <button className="btn">OK</button>
          <button type="button" className="btn btn--ghost" onClick={() => setNaming(null)}>{L("Отмена", "Cancel")}</button>
        </form>
      ) : (
        <>
          <div className="profiles grow">
            {sets.sets.map((s) => (
              <button key={s.id} className={`pchip ${s.id === sets.active ? "pchip--on" : ""}`} disabled={busy && s.id !== sets.active}
                onClick={() => switchTo(s.id)} onContextMenu={(e) => menu(e, s)}>
                {label(s)}
              </button>
            ))}
            <button className="pchip pchip--add" disabled={busy} onClick={() => setNaming({ mode: "new", id: "", value: "" })}><Icon name="plus" size={14} /> {L("Новый набор", "New set")}</button>
          </div>
          <div className="row">
            <button className="icon-btn" title={L("Копия набора", "Copy the set")} aria-label={L("Копия набора", "Copy the set")} disabled={busy}
              onClick={() => setNaming({ mode: "copy", id: active.id, value: `${label(active)} 2` })}><Icon name="copy" size={17} /></button>
            <button className="icon-btn" title={L("Переименовать", "Rename")} aria-label={L("Переименовать", "Rename")}
              onClick={() => setNaming({ mode: "rename", id: active.id, value: label(active) })}><Icon name="pen" size={17} /></button>
            <button className="icon-btn icon-btn--danger" title={L("Удалить набор", "Delete the set")} aria-label={L("Удалить набор", "Delete the set")}
              disabled={busy || sets.sets.length <= 1} onClick={() => remove(active)}><Icon name="trash" size={17} /></button>
          </div>
        </>
      )}
    </section>
  );
}
