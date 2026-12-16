import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import type { FavGame } from "./api";
import { Icon } from "./components/Icon";
import { sfx } from "./sfx";
import { api } from "./api";
import { clearSelection } from "./selection";
import { useStore, type Page } from "./store";

/**
 * Dragging games and folders around the whole launcher.
 *
 * Hold a game (or a folder) anywhere, and it follows the mouse with a little springy sway.
 * Hold it over a tab and that page opens, so a game found in search can be carried to Home.
 * Places that take a drop mark themselves with `data-drop="key"` and register what to do with
 * `useDropTarget(key, …)`. Targets that allow it ask "replace or merge?": a quick drop replaces,
 * holding still over it for a moment turns it into a folder (like on a phone).
 */

export type DragItem =
  /** `more`: the other games picked with Ctrl, carried along */
  | { kind: "game"; game: FavGame; from?: string; more?: FavGame[] }
  | { kind: "folder"; id: string; icons: string[]; name: string; from?: string };

export interface DragState {
  item: DragItem;
  /** the target under the mouse (its data-drop key), or "" */
  over: string;
  /** held long enough over a target that merges: drop makes / fills a folder */
  merge: boolean;
  /** the last flight: into the target, or back home */
  end: "" | "drop" | "back";
}

export interface DropTarget {
  accepts: (it: DragItem) => boolean;
  onDrop: (it: DragItem, merge: boolean) => void;
  /** holding still over it for a moment switches to "merge" */
  merges?: boolean;
  /** only a merge is handled here: a quick drop goes to the place around it (the page) */
  onlyMerge?: boolean;
}

// ---- a small store outside React, so the drag lives on while pages change under it ----
let state: DragState | null = null;
const subs = new Set<() => void>();
const set = (s: DragState | null) => {
  state = s;
  subs.forEach((f) => f());
};
const targets = new Map<string, DropTarget>();
let navigate: (p: Page) => void = () => {};
let currentPage: Page = "home";

export function useDragState(): DragState | null {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    () => state,
  );
}

/** Registers a drop target for as long as the component is mounted (handlers stay fresh). */
export function useDropTarget(key: string, target: DropTarget | null) {
  const ref = useRef(target);
  ref.current = target;
  useEffect(() => {
    if (!ref.current) return;
    const proxy: DropTarget = {
      accepts: (it) => !!ref.current?.accepts(it),
      onDrop: (it, m) => ref.current?.onDrop(it, m),
      get merges() {
        return !!ref.current?.merges;
      },
      get onlyMerge() {
        return !!ref.current?.onlyMerge;
      },
    };
    targets.set(key, proxy);
    return () => {
      if (targets.get(key) === proxy) targets.delete(key);
    };
  }, [key, !!target]);
}

const MERGE_MS = 650;
const TAB_MS = 480;

/** Starts a drag from a pointer-down (left button, not on a button inside the card). */
export function grab(e: React.PointerEvent, item: DragItem) {
  if (e.button !== 0 || (e.target as HTMLElement).closest("button, input, a")) return;
  const src = e.currentTarget as HTMLElement;
  const sx = e.clientX;
  const sy = e.clientY;
  const art = (src as HTMLElement).querySelector(".gcard__art, .fcard__art")?.getBoundingClientRect() ?? src.getBoundingClientRect();
  const home = { x: art.left + art.width / 2, y: art.top + art.height / 2 };
  let moving = false;
  let over = "";
  let merge = false;
  let mergeTimer = 0;
  let tab = "";
  let tabTimer = 0;
  const m = { x: sx, y: sy };
  const sp = { rot: 0, vrot: 0, tilt: 0, vtilt: 0, scale: 0.6, vscale: 0 };
  let last = { x: sx, y: sy };
  let frame = 0;

  const tick = () => {
    const dx = m.x - last.x;
    const dy = m.y - last.y;
    last = { x: m.x, y: m.y };
    const clamp = (v: number, a: number) => Math.max(-a, Math.min(a, v));
    const step = (v: number, vel: number, to: number, k: number, damp: number) => {
      vel = (vel + (to - v) * k) * damp;
      return [v + vel, vel];
    };
    [sp.rot, sp.vrot] = step(sp.rot, sp.vrot, clamp(dx * 1.6, 32), 0.16, 0.74);
    [sp.tilt, sp.vtilt] = step(sp.tilt, sp.vtilt, clamp(-dy * 1.8, 34), 0.16, 0.74);
    [sp.scale, sp.vscale] = step(sp.scale, sp.vscale, merge ? 0.82 : over ? 1.16 : 1, 0.2, 0.68);
    const el = document.getElementById("dragghost");
    if (el) el.style.transform = `translate(${m.x}px, ${m.y}px) perspective(420px) rotateX(${sp.tilt.toFixed(2)}deg) rotate(${sp.rot.toFixed(2)}deg) scale(${sp.scale.toFixed(3)})`;
    frame = requestAnimationFrame(tick);
  };

  const hit = (x: number, y: number) => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    const page = el?.closest<HTMLElement>(".tab[data-page]")?.dataset.page ?? "";
    // the nearest place that takes it: a card that doesn't may sit inside a page that does
    let drop = el?.closest<HTMLElement>("[data-drop]") ?? null;
    let found: { key: string; target: DropTarget } | null = null;
    while (drop) {
      const key = drop.dataset.drop ?? "";
      const t = targets.get(key);
      if (t && t.accepts(item)) {
        if (!found) found = { key, target: t };
        else return { ...found, page, outer: t };
      }
      if (found && !found.target.onlyMerge) break;
      drop = drop.parentElement?.closest<HTMLElement>("[data-drop]") ?? null;
    }
    return found ? { ...found, page, outer: undefined as DropTarget | undefined } : { key: "", target: undefined, page, outer: undefined as DropTarget | undefined };
  };

  const move = (ev: PointerEvent) => {
    m.x = ev.clientX;
    m.y = ev.clientY;
    if (!moving) {
      if (Math.hypot(m.x - sx, m.y - sy) < 6) return;
      moving = true;
      document.body.classList.add("dragging");
      frame = requestAnimationFrame(tick);
      set({ item, over: "", merge: false, end: "" });
    }
    const h = hit(m.x, m.y);
    if (h.key !== over) {
      over = h.key;
      merge = false;
      clearTimeout(mergeTimer);
      if (over && h.target?.merges) {
        mergeTimer = window.setTimeout(() => {
          merge = true;
          sfx.tab();
          set({ item, over, merge, end: "" });
        }, MERGE_MS);
      }
      set({ item, over, merge, end: "" });
    }
    // hold over a tab: that page opens, the game stays in the hand
    if (h.page !== tab) {
      tab = h.page;
      clearTimeout(tabTimer);
      document.querySelectorAll(".tab--spring").forEach((t) => t.classList.remove("tab--spring"));
      if (tab && tab !== currentPage) {
        document.querySelector(`.tab[data-page="${tab}"]`)?.classList.add("tab--spring");
        tabTimer = window.setTimeout(() => {
          document.querySelectorAll(".tab--spring").forEach((t) => t.classList.remove("tab--spring"));
          sfx.tab();
          navigate(tab as Page);
        }, TAB_MS);
      }
    }
  };

  const finish = (ev: PointerEvent) => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    window.removeEventListener("keydown", cancel, true);
    window.removeEventListener("blur", cancel);
    document.removeEventListener("mouseout", leave);
    document.body.classList.remove("dragging");
    document.querySelectorAll(".tab--spring").forEach((t) => t.classList.remove("tab--spring"));
    cancelAnimationFrame(frame);
    clearTimeout(mergeTimer);
    clearTimeout(tabTimer);
    if (!moving) return;
    // the click that follows a drag must not open the game
    const swallow = (c: MouseEvent) => {
      c.stopPropagation();
      c.preventDefault();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
    const h = ev.type === "pointerup" ? hit(ev.clientX, ev.clientY) : { key: "", target: undefined, outer: undefined };
    const dropped = !!h.key && !!h.target;
    // where it came from may be gone (another page): then it just fades out
    const back = document.body.contains(src) ? home : m;
    const el = document.getElementById("dragghost");
    if (el) {
      el.style.transition = "transform .32s cubic-bezier(.3,1.3,.5,1), opacity .32s ease";
      el.style.transform = dropped ? `translate(${m.x}px, ${m.y}px) rotate(12deg) scale(.2)` : `translate(${back.x}px, ${back.y}px) rotate(0deg) scale(.9)`;
      el.style.opacity = "0";
    }
    set({ item, over: "", merge: false, end: dropped ? "drop" : "back" });
    setTimeout(() => set(null), 330);
    if (dropped && item.kind === "game" && item.more?.length) clearSelection();
    if (dropped) {
      // a card that only makes folders hands a quick drop to the page around it
      if (h.target!.onlyMerge && !merge) h.outer?.onDrop(item, false);
      else h.target!.onDrop(item, h.target!.merges ? merge : false);
    }
  };

  // Esc, or the window losing focus mid-drag (Alt+Tab): the game flies back
  const cancel = (e: Event) => {
    if (e.type === "keydown" && (e as KeyboardEvent).key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation(); // Esc only drops the game, it doesn't also close a window
    finish(new PointerEvent("pointercancel"));
  };

  // carried out of the window: Windows takes the game over as a shortcut file (drop it on the desktop)
  const leave = (ev: MouseEvent) => {
    if (ev.relatedTarget || !moving || item.kind !== "game") return;
    const g = item.game;
    finish(new PointerEvent("pointercancel"));
    void api.dragOutGame(g.placeId, g.name, undefined).then((dropped) => dropped && sfx.ok()).catch(() => {});
  };

  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", finish);
  window.addEventListener("pointercancel", finish);
  window.addEventListener("keydown", cancel, true);
  window.addEventListener("blur", cancel);
  document.addEventListener("mouseout", leave);
}

/** The picture under the mouse; lives on <body> so no page or frame can shift it. */
export function DragGhost() {
  const { page, go } = useStore();
  const s = useDragState();
  navigate = go;
  currentPage = page;
  const [, force] = useState(0);
  useEffect(() => force((x) => x + 1), [page]);
  if (!s) return null;
  const it = s.item;
  return createPortal(
    <div id="dragghost" className={`dragghost ${s.over ? "dragghost--over" : ""} ${s.merge ? "dragghost--merge" : ""} ${it.kind === "folder" ? "dragghost--folder" : ""}`} aria-hidden="true">
      {it.kind === "game" ? (
        it.game.icon ? <img src={it.game.icon} alt="" draggable={false} /> : <Icon name="games" size={28} />
      ) : (
        <span className="fmini">{it.icons.slice(0, 4).map((src, i) => <i key={i}>{src ? <img src={src} alt="" draggable={false} /> : null}</i>)}</span>
      )}
      {it.kind === "game" && !!it.more?.length && <span className="dragghost__count">{it.more.length + 1}</span>}
    </div>,
    document.body,
  );
}
