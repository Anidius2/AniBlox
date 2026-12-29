import { useCallback, useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { api, type ModSettings, type VisualItem } from "../api";
import { useStore } from "../store";
import { ColorPick } from "./ColorPick";
import { Icon } from "./Icon";

const IMAGES = ["png", "jpg", "jpeg", "webp", "gif", "bmp"];

/** A picture file → PNG (base64): the webview reads every format the dialog lets through. */
async function pngOf(path: string): Promise<string> {
  const b64 = await api.modsReadImage(path);
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const bmp = await createImageBitmap(new Blob([bytes]));
  const c = document.createElement("canvas");
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext("2d")?.drawImage(bmp, 0, 0);
  return c.toDataURL("image/png").split(",")[1] ?? "";
}

type Cat = "all" | "loading" | "sky" | "effects";

/** Jumps to the other tiles of the page: they are part of the constructor too. */
function jump(sel: string) {
  const el = document.querySelector(sel);
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
  el?.classList.add("mod--flash");
  window.setTimeout(() => el?.classList.remove("mod--flash"), 1200);
}

/**
 * Mods → Constructor: the loading screen, the sky and the effects — each recoloured, replaced
 * with your own picture or set back; plus "recolour everything" (menu icons included).
 */
export function VisualMods({ m }: { m: ModSettings }) {
  const { L, fail, remember, update } = useStore();
  // the latest picks, for undo steps that run later
  const mods = useRef(m);
  mods.current = m;
  const setTheme = (theme: ModSettings["theme"]) => void update({ mods: { ...mods.current, theme } }, { silent: true });
  const [items, setItems] = useState<VisualItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [cat, setCat] = useState<Cat>("all");
  const [busy, setBusy] = useState<string | null>(null);
  const [all, setAll] = useState("#3A86FF");

  const load = useCallback(() => void api.visualItems().then((v) => { setItems(v); setErr(null); }).catch((e) => setErr(String(e))), []);
  useEffect(load, [load]);

  /** Runs a change that returns an undo token; puts it on the undo list (toast + Ctrl+Z / Ctrl+Y). */
  const run = async (key: string, f: () => Promise<string>, label: string, after?: { undo: () => void; redo: () => void }) => {
    setBusy(key);
    try {
      let token = await f();
      load();
      const flip = async () => {
        token = await api.visualRestore(token);
        load();
      };
      remember(`${label} · ${L("применится при запуске Roblox", "applies on the next launch")}`, async () => { await flip(); after?.undo(); }, async () => { await flip(); after?.redo(); });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };
  const nameOf = (id: string) => items?.find((i) => i.id === id)?.name ?? "";

  const recolor = (id: string, color: string) => void run(id, () => api.visualRecolor([id], color.replace("#", "")), L(`«${nameOf(id)}» перекрашено`, `"${nameOf(id)}" recoloured`));

  const replace = async (it: VisualItem) => {
    const files = await open({ multiple: it.faces > 1, filters: [{ name: L("Картинка", "Picture"), extensions: IMAGES }] });
    const list = (Array.isArray(files) ? files : files ? [files] : []) as string[];
    if (!list.length) return;
    if (it.faces > 1 && list.length !== 6) {
      fail(L("Для неба выберите сразу 6 картинок — по одной на сторону (в именах: bk, dn, ft, lf, rt, up или back, down, front, left, right, up)", "For the sky pick 6 pictures at once — one per side (named bk, dn, ft, lf, rt, up or back, down, front, left, right, up)"));
      return;
    }
    await run(it.id, async () => {
      let ordered = list;
      if (it.faces > 1) {
        // by the names when they tell the side, else in the order picked
        const faces = await Promise.all(list.map((f) => api.visualSkyFace(f)));
        if (faces.every((f) => f != null) && new Set(faces).size === 6) {
          ordered = Array(6).fill("");
          list.forEach((f, i) => { ordered[faces[i] as number] = f; });
        }
      }
      return api.visualReplace(it.id, await Promise.all(ordered.map(pngOf)));
    }, L(`«${it.name}»: своя картинка`, `"${it.name}": own picture`));
  };

  const recolorAll = () => {
    const before = m.theme;
    const after = { ...m.theme, on: true, colors: [all.replace("#", "").toUpperCase()] };
    void run("all", async () => {
      const t = await api.visualRecolor([], all.replace("#", ""));
      // the menu icons: the colour theme in one colour (its own undo step would split the action in two)
      setTheme(after);
      return t;
    }, L("Всё перекрашено", "Everything recoloured"), { undo: () => setTheme(before), redo: () => setTheme(after) });
  };

  const resetAll = () => void run("reset", () => api.visualReset([]), L("Конструктор: всё как в Roblox", "Constructor: all back to Roblox's own"));

  const cats: Array<[Cat, string]> = [["all", L("Всё", "All")], ["loading", L("Экран загрузки", "Loading screen")], ["sky", L("Небо", "Sky")], ["effects", L("Эффекты", "Effects")]];
  const shown = (items ?? []).filter((i) => cat === "all" || i.cat === cat);
  const changed = (items ?? []).filter((i) => i.changed).length;

  return (
    <section className="mod mod--wide vmod">
      <div className="mod__icon"><Icon name="mods" size={22} /></div>
      <div className="tile__head">
        <h2 className="mod__title">{L("Конструктор", "Constructor")} {changed > 0 && <span className="muted">· {L(`изменено: ${changed}`, `changed: ${changed}`)}</span>}</h2>
        <div className="row vmod__all">
          <ColorPick className="vmod__swatch" title={L("Цвет для всего", "Colour for everything")} value={all} onChange={setAll}><span style={{ background: all }} /></ColorPick>
          <button className="btn" disabled={!!busy || !items} onClick={recolorAll}><Icon name="drop" size={15} /> {busy === "all" ? L("Перекрашиваю…", "Recolouring…") : L("Перекрасить всё разом", "Recolour everything")}</button>
          {changed > 0 && <button className="btn btn--ghost" disabled={!!busy} onClick={resetAll}>{L("Вернуть всё", "Reset all")}</button>}
        </div>
      </div>
      <div className="vmod__cats">
        {cats.map(([id, label]) => (
          <button key={id} className={`vchip ${cat === id ? "vchip--on" : ""}`} onClick={() => setCat(id)}>{label}</button>
        ))}
        <span className="vmod__sep" />
        <button className="vchip vchip--link" onClick={() => jump(".thm")}>{L("Иконки меню", "Menu icons")} ↓</button>
        <button className="vchip vchip--link" onClick={() => jump('[data-filedrop="cursor"]')}>{L("Курсоры", "Cursors")} ↓</button>
        <button className="vchip vchip--link" onClick={() => jump('[data-filedrop="font"]')}>{L("Шрифт", "Font")} ↓</button>
        <button className="vchip vchip--link" onClick={() => jump(".snd")}>{L("Звуки", "Sounds")} ↓</button>
      </div>
      {err ? <p className="muted small">{err}</p> : !items ? (
        <div className="vmod__grid">{Array.from({ length: 6 }, (_, i) => <span key={i} className="shimmer vmod__ph" />)}</div>
      ) : (
        <div className="vmod__grid" key={cat}>
          {shown.map((it, i) => (
            <div key={it.id} className={`vitem ${it.changed ? "vitem--changed" : ""} ${busy === it.id ? "vitem--busy" : ""}`} style={{ ["--i" as string]: i }}>
              <div className="vitem__view">{it.preview ? <img key={it.preview.length + it.preview.slice(-24)} className="vitem__img" src={`data:image/png;base64,${it.preview}`} alt="" /> : null}{it.changed && <span className="vitem__badge">{L("своё", "custom")}</span>}</div>
              <span className="vitem__name strong small">{it.name}</span>
              <div className="vitem__acts">
                <ColorPick className="btn btn--ghost btn--icon" title={L("Перекрасить", "Recolour")} value={all} onChange={(c) => recolor(it.id, c)}><Icon name="drop" size={15} /></ColorPick>
                <button className="btn btn--ghost btn--icon" title={it.faces > 1 ? L("Свои 6 картинок", "Your own 6 pictures") : L("Своя картинка", "Your own picture")} disabled={!!busy} onClick={() => void replace(it)}><Icon name="plus" size={15} /></button>
                {it.changed && <button className="btn btn--ghost btn--icon" title={L("Как в Roblox", "Roblox default")} disabled={!!busy} onClick={() => void run(it.id, () => api.visualReset([it.id]), L(`«${it.name}» как в Roblox`, `"${it.name}" back to Roblox's own`))}><Icon name="undo" size={15} /></button>}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="muted small">{L(
        "Меняются только картинки, которые Roblox берёт из своих файлов. Что-то он рисует в коде, а игра может поставить своё небо и эффекты — тогда изменения не видны. Сохранить всё вместе можно как набор модов (вверху).",
        "Only the pictures Roblox takes from its files change. Some things it draws in code, and a game can set its own sky and effects — then the changes don't show. Save everything together as a mod set (at the top).",
      )}</p>
    </section>
  );
}
