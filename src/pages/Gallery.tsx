import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { convertFileSrc } from "@tauri-apps/api/core";
import { api, type HistoryEntry, type Shot } from "../api";
import { Icon } from "../components/Icon";
import { usePresence } from "../presence";
import { sfx } from "../sfx";
import { useStore, type MenuItem } from "../store";

/**
 * Roblox screenshots (Pictures\Roblox), sorted by the game they were taken in — matched with
 * the play history by time. Click: a big view; drag a picture out of the window straight into
 * Discord or an editor; right click: copy, show in the folder, delete (undoable).
 */

interface Group { key: string; name: string; icon: string; shots: Shot[] }

const src = (s: Shot) => convertFileSrc(s.path);

/** The PNG of a screenshot, for the clipboard (it only takes PNG). */
async function pngOf(s: Shot): Promise<Blob> {
  const blob = await (await fetch(src(s))).blob();
  if (blob.type === "image/png") return blob;
  const bmp = await createImageBitmap(blob);
  const c = document.createElement("canvas");
  c.width = bmp.width;
  c.height = bmp.height;
  c.getContext("2d")!.drawImage(bmp, 0, 0);
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("png"))), "image/png"));
}

export function Gallery({ history }: { history: HistoryEntry[] }) {
  const { L, lang, fail, toast, remember, openMenu } = useStore();
  const [shots, setShots] = useState<Shot[] | null>(null);
  const [view, setView] = useState<number | null>(null);

  const load = useCallback(() => void api.shotsList().then(setShots).catch(() => setShots([])), []);
  useEffect(() => {
    load();
    // a screenshot taken in Roblox shows up when you come back to the launcher
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);

  const groups = useMemo<Group[]>(() => {
    if (!shots) return [];
    const out = new Map<string, Group>();
    for (const s of shots) {
      // the session it was taken in (a minute of slack on both sides)
      const h = history.find((x) => s.at >= x.start - 60 && s.at <= (x.end || x.start) + 60);
      const key = h ? String(h.universeId || h.rootPlaceId || h.placeId) : "none";
      const g = out.get(key) ?? { key, name: h ? h.name || `Place ${h.placeId}` : L("Без игры", "No game"), icon: h?.icon ?? "", shots: [] };
      g.shots.push(s);
      out.set(key, g);
    }
    return [...out.values()];
  }, [shots, history, L]);
  const flat = useMemo(() => groups.flatMap((g) => g.shots), [groups]);

  const copy = async (s: Shot) => {
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngOf(s) })]);
      toast(L("Скриншот скопирован", "Screenshot copied"), "ok");
    } catch (e) {
      fail(e);
    }
  };
  const remove = async (s: Shot) => {
    try {
      await api.shotsDelete(s.path);
      setShots((x) => x?.filter((y) => y.path !== s.path) ?? null);
      remember(L("Скриншот удалён", "Screenshot deleted"), async () => { await api.shotsRestore(s.file); load(); }, async () => { await api.shotsDelete(s.path); load(); });
    } catch (e) {
      fail(e);
    }
  };
  const menu = (s: Shot): MenuItem[] => [
    { label: L("Открыть", "Open"), icon: "external", onClick: () => setView(flat.indexOf(s)) },
    { label: L("Копировать", "Copy"), icon: "copy", onClick: () => void copy(s) },
    { label: L("Показать в папке", "Show in folder"), icon: "folder", onClick: () => void api.shotsReveal(s.path).catch(fail) },
    { label: L("Удалить", "Delete"), icon: "trash", danger: true, onClick: () => void remove(s) },
  ];

  // press and move: the picture leaves the window as a file (Discord, an editor, a folder)
  const press = (e: React.PointerEvent, s: Shot) => {
    if (e.button !== 0) return;
    const x0 = e.clientX, y0 = e.clientY;
    const move = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 8) return;
      stop();
      dragged.current = true;
      void api.shotsDrag(s.path).then((ok) => ok && sfx.ok()).catch(() => {});
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
  };
  const dragged = useRef(false);

  const day = (at: number) => new Date(at * 1000).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "long" });

  if (shots === null) return <div className="shots" />;
  return (
    <div className="shots">
      <div className="shots__bar">
        <span className="muted">{shots.length ? L(`${shots.length} шт. · можно перетащить прямо в Discord`, `${shots.length} · drag one straight into Discord`) : ""}</span>
        <button className="btn btn--ghost" onClick={() => void api.shotsFolder().catch(fail)}><Icon name="folder" size={15} /> {L("Папка скриншотов", "Screenshots folder")}</button>
      </div>
      {shots.length === 0 && (
        <div className="tile shots__empty">
          <Icon name="star" size={28} />
          <span className="strong">{L("Скриншотов пока нет", "No screenshots yet")}</span>
          <span className="muted small">{L("Всё, что ты снимешь в Roblox, появится здесь — разложенное по играм.", "Everything you capture in Roblox lands here, sorted by game.")}</span>
        </div>
      )}
      {groups.map((g, gi) => (
        <section key={g.key} className="shots__group" style={{ animationDelay: `${Math.min(gi, 6) * 50}ms` }}>
          <div className="shots__head">
            <span className="shots__icon">{g.icon ? <img src={g.icon} alt="" /> : <Icon name="games" size={16} />}</span>
            <b className="ellipsis">{g.name}</b>
            <span className="muted small">{g.shots.length} · {day(g.shots[0].at)}</span>
          </div>
          <div className="shots__grid">
            {g.shots.map((s) => (
              <button key={s.path} className="shot" onPointerDown={(e) => { dragged.current = false; press(e, s); }}
                onClick={() => { if (!dragged.current) setView(flat.indexOf(s)); }}
                onContextMenu={(e) => openMenu(e, menu(s))}>
                <img src={src(s)} alt="" loading="lazy" decoding="async" draggable={false} />
              </button>
            ))}
          </div>
        </section>
      ))}
      <Lightbox shots={flat} at={view} setAt={setView} copy={copy} remove={remove} />
    </div>
  );
}

/** A screenshot big, with ← → between them. */
function Lightbox({ shots, at, setAt, copy, remove }: { shots: Shot[]; at: number | null; setAt: (i: number | null) => void; copy: (s: Shot) => void; remove: (s: Shot) => void }) {
  const { L, lang, fail } = useStore();
  const open = at !== null && !!shots[at];
  const pres = usePresence(open, 220);
  const last = useRef<Shot | null>(null);
  if (open) last.current = shots[at!];
  const s = last.current;

  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAt(null);
      else if (e.key === "ArrowRight") setAt(Math.min(shots.length - 1, at! + 1));
      else if (e.key === "ArrowLeft") setAt(Math.max(0, at! - 1));
      else if (e.key === "Delete") { const cur = shots[at!]; remove(cur); setAt(shots.length > 1 ? Math.min(at!, shots.length - 2) : null); }
      else if ((e.ctrlKey || e.metaKey) && e.code === "KeyC") copy(shots[at!]);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, at, shots, setAt, copy, remove]);

  if (!pres.shown || !s) return null;
  return createPortal(
    <div className={`lbox ${pres.leaving ? "lbox--out" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && setAt(null)}>
      <img key={s.path} className="lbox__img" src={src(s)} alt="" />
      {at! > 0 && <button className="lbox__nav lbox__nav--l" aria-label={L("Предыдущий", "Previous")} onClick={() => setAt(at! - 1)}><Icon name="back" size={20} /></button>}
      {at! < shots.length - 1 && <button className="lbox__nav lbox__nav--r" aria-label={L("Следующий", "Next")} onClick={() => setAt(at! + 1)}><Icon name="back" size={20} /></button>}
      <div className="lbox__bar">
        <span className="muted small">{new Date(s.at * 1000).toLocaleString(lang === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })} · {at! + 1}/{shots.length}</span>
        <button className="btn btn--ghost btn--small" onClick={() => copy(s)}><Icon name="copy" size={14} /> {L("Копировать", "Copy")}</button>
        <button className="btn btn--ghost btn--small" onClick={() => void api.shotsReveal(s.path).catch(fail)}><Icon name="folder" size={14} /> {L("В папке", "In folder")}</button>
        <button className="btn btn--ghost btn--small" onClick={() => { remove(s); setAt(shots.length > 1 ? Math.min(at!, shots.length - 2) : null); }}><Icon name="trash" size={14} /> {L("Удалить", "Delete")}</button>
        <button className="btn btn--ghost btn--icon" aria-label={L("Закрыть", "Close")} onClick={() => setAt(null)}><Icon name="close" size={16} /></button>
      </div>
    </div>,
    document.body,
  );
}
