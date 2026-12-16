import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { GameCard, type RecentGame } from "./Games";
import { Icon } from "../components/Icon";
import { grab, useDragState, useDropTarget } from "../drag";
import { deleteFolder, folderIcons, folders, merge, pinnedAt, pinToHome, removeFromFolder, renameFolder, unpin, type Folder } from "../library";
import type { MenuItem } from "../store";
import { usePresence } from "../presence";
import { sfx } from "../sfx";
import { useStore } from "../store";

// which folder is open, and where its card was (the window grows out of it)
let open: { id: string; x: number; y: number; rename?: boolean } | null = null;
const subs = new Set<() => void>();
const setOpen = (v: typeof open) => {
  open = v;
  subs.forEach((f) => f());
};
const useOpen = () => useSyncExternalStore((f) => (subs.add(f), () => void subs.delete(f)), () => open);

export function openFolder(id: string, el: HTMLElement, rename = false) {
  const r = el.getBoundingClientRect();
  sfx.tab();
  setOpen({ id, x: r.left + r.width / 2, y: r.top + r.height / 2, rename });
}

/** Opens a folder growing from the middle of the window (from the quick search). */
export function openFolderCentered(id: string) {
  sfx.tab();
  setOpen({ id, x: innerWidth / 2, y: innerHeight / 2 });
}

/** Right-click menu of a folder (the same on Home and in Games). */
export function useFolderMenu() {
  const { L, settings, update, toast } = useStore();
  return (f: Folder, el: HTMLElement): MenuItem[] => {
    if (!settings) return [];
    const at = pinnedAt(settings, { folder: f.id });
    return [
      { label: L("Открыть", "Open"), icon: "folder", onClick: () => openFolder(f.id, el) },
      { label: L("Переименовать", "Rename"), icon: "pen", onClick: () => openFolder(f.id, el, true) },
      at >= 0
        ? { label: L("Открепить с главной", "Unpin from Home"), icon: "pin", onClick: () => void update(unpin(settings, at), { label: L(`«${f.name}» откреплена с главной`, `"${f.name}" unpinned from Home`) }) }
        : {
            label: L("Закрепить на главной", "Pin to Home"), icon: "pin",
            onClick: () => {
              const p = pinToHome(settings, { folder: f.id });
              if (!p) return toast(L("На главной нет свободного места — открепи что-нибудь", "No free place on Home: unpin something first"), "error");
              void update(p, { label: L(`«${f.name}» на главной`, `"${f.name}" is on Home`) });
            },
          },
      {
        label: L("Расформировать", "Ungroup"), icon: "trash", danger: true,
        // undoable now: no "are you sure"
        onClick: () => void update(deleteFolder(settings, f.id), { label: L(`Папка «${f.name}» расформирована`, `Folder "${f.name}" ungrouped`) }),
      },
    ];
  };
}

/** A folder: up to four game pictures in a 2×2, its name and how many games. */
export function FolderCard({ f, i = 0, from, drop = true }: { f: Folder; i?: number; from?: string; drop?: boolean }) {
  const { L, settings, update, openMenu } = useStore();
  const menu = useFolderMenu();
  const drag = useDragState();
  const key = `folder:${f.id}:${from ?? "grid"}`;
  // on the Games page a folder takes games straight away (Home places decide that themselves)
  useDropTarget(key, drop ? {
    accepts: (it) => it.kind === "game" && !f.games.some((g) => g.placeId === it.game.placeId),
    onDrop: (it) => {
      if (!settings) return;
      const p = merge(settings, { folder: f.id }, it, L);
      if (p.folders) {
        sfx.play();
        void update(p, { label: it.kind === "game" ? L(`«${it.game.name}» в папке «${f.name}»`, `"${it.game.name}" is in "${f.name}"`) : undefined });
      }
    },
  } : null);
  const over = drop && drag?.over === key;
  return (
    <div className={`gcard fcard pop hover-sfx ${over ? "fcard--over" : ""}`} style={{ ["--i" as string]: i }} role="button" tabIndex={0}
      data-drop={drop ? key : undefined}
      onClick={(e) => openFolder(f.id, e.currentTarget)}
      onPointerDown={(e) => grab(e, { kind: "folder", id: f.id, icons: folderIcons(f), name: f.name, from })}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => openMenu(e, menu(f, e.currentTarget))}>
      <div className="fcard__art">
        <span className="fmini">
          {Array.from({ length: 4 }, (_, k) => <i key={k}>{f.games[k]?.icon ? <img src={f.games[k].icon} alt="" draggable={false} /> : null}</i>)}
        </span>
      </div>
      <span className="gcard__name ellipsis">{f.name}</span>
      <span className="gcard__meta muted">{f.games.length} {L(plural(f.games.length), f.games.length === 1 ? "game" : "games")}</span>
    </div>
  );
}

function plural(n: number) {
  const a = n % 10;
  const b = n % 100;
  return a === 1 && b !== 11 ? "игра" : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? "игры" : "игр";
}

/** The open folder: grows out of its card, glass behind. Games inside can be dragged out. */
export function FolderView() {
  const { L, settings, update } = useStore();
  const o = useOpen();
  const drag = useDragState();
  const f = o && settings ? folders(settings).find((x) => x.id === o.id) : undefined;
  // a game picked up inside closes the folder, so it can be carried anywhere
  useEffect(() => {
    if (drag && open) setOpen(null);
  }, [drag]);
  useEffect(() => {
    if (o && settings && !f) setOpen(null);
  }, [o, settings, f]);
  const last = useRef(o);
  if (o) last.current = o;
  const pres = usePresence(o ? o.id : null, 260);
  const [name, setName] = useState("");
  useEffect(() => setName(f?.name ?? ""), [f?.id, f?.name]);
  const nameInput = useRef<HTMLInputElement | null>(null);
  // "Rename" from the menu: the folder opens with its name ready to type over
  useEffect(() => {
    if (!o?.rename) return;
    const t = window.setTimeout(() => { nameInput.current?.focus(); nameInput.current?.select(); }, 120);
    return () => clearTimeout(t);
  }, [o]);
  useEffect(() => {
    if (!o) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [o]);
  const shown = settings && pres.shown ? folders(settings).find((x) => x.id === pres.shown) : undefined;
  if (!shown || !last.current || !settings) return null;
  const at = last.current;
  const saveName = () => {
    if (name.trim() && name.trim() !== shown.name) void update(renameFolder(settings, shown.id, name), { label: L(`Папка переименована: «${name.trim()}»`, `Folder renamed: "${name.trim()}"`) });
  };
  const games: RecentGame[] = shown.games.map((g) => ({ placeId: g.placeId, name: g.name, icon: g.icon, creator: "", last: 0, total: 0 }));
  return createPortal(
    <div className={`folder ${pres.leaving ? "folder--out" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && setOpen(null)}
      style={{ ["--ox" as string]: `${at.x}px`, ["--oy" as string]: `${at.y}px` }}>
      <div className="folder__box" style={{ transformOrigin: `calc(var(--ox) - 50vw + 50%) calc(var(--oy) - 50vh + 50%)` }}>
        <div className="folder__head">
          <input ref={nameInput} className="folder__name" value={name} onChange={(e) => setName(e.target.value)} onBlur={saveName}
            onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} spellCheck={false} maxLength={40} aria-label={L("Название папки", "Folder name")} />
          <button className="btn btn--ghost btn--icon" title={L("Расформировать папку", "Ungroup the folder")} aria-label={L("Расформировать папку", "Ungroup the folder")}
            onClick={() => {
              setOpen(null);
              void update(deleteFolder(settings, shown.id), { label: L(`Папка «${shown.name}» расформирована`, `Folder "${shown.name}" ungrouped`) });
            }}><Icon name="trash" size={16} /></button>
          <button className="btn btn--ghost btn--icon" onClick={() => setOpen(null)} aria-label={L("Закрыть", "Close")}><Icon name="close" size={17} /></button>
        </div>
        <div className="folder__grid">
          {games.map((g, i) => (
            <div key={g.placeId} className="folder__item">
              <GameCard g={g} i={i} from={`folder:${shown.id}`} extraMenu={[{
                label: L("Убрать из папки", "Remove from the folder"), icon: "close",
                onClick: () => void update(removeFromFolder(settings, shown.id, g.placeId), { label: L(`«${g.name}» вынута из папки`, `"${g.name}" is out of the folder`) }),
              }]} />
              <button className="folder__x" title={L("Убрать из папки", "Remove from the folder")} aria-label={L("Убрать из папки", "Remove from the folder")}
                onClick={() => { sfx.tab(); void update(removeFromFolder(settings, shown.id, g.placeId), { label: L(`«${g.name}» вынута из папки`, `"${g.name}" is out of the folder`) }); }}><Icon name="close" size={12} /></button>
            </div>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  );
}
