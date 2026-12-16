import type { FavGame, Settings } from "./api";
import type { DragItem } from "./drag";

/**
 * The player's own arrangement: folders of games, and what's pinned to the Home row.
 * Both live in the settings (the settings file keeps fields it doesn't know about).
 */

export interface Folder {
  id: string;
  name: string;
  games: FavGame[];
}

/** One of the eight places on the Home row; empty places show recent games. */
export type Slot = { game: FavGame } | { folder: string } | null;

export const SLOTS = 8;

export const folders = (s: Settings | null): Folder[] => ((s as unknown as { folders?: Folder[] })?.folders ?? []);
export function slots(s: Settings | null): Slot[] {
  const raw = (s as unknown as { homeSlots?: Slot[] })?.homeSlots ?? [];
  return Array.from({ length: SLOTS }, (_, i) => raw[i] ?? null);
}

type Patch = { folders?: Folder[]; homeSlots?: Slot[] };

const plain = (g: FavGame): FavGame => ({ placeId: g.placeId, name: g.name, icon: g.icon });
const newId = () => Math.random().toString(36).slice(2, 10);

export const folderIcons = (f: Folder) => f.games.map((g) => g.icon);

/** Puts a dragged game or folder into a Home place. From another place: the two swap. */
export function placeAt(s: Settings, i: number, it: DragItem): Patch {
  const list = slots(s);
  const value: Slot = it.kind === "game" ? { game: plain(it.game) } : { folder: it.id };
  const from = it.from?.startsWith("slot:") ? Number(it.from.slice(5)) : -1;
  if (from >= 0) list[from] = list[i];
  // the same game or folder can't sit in two places
  for (let k = 0; k < list.length; k++) if (k !== i && same(list[k], value)) list[k] = null;
  list[i] = value;
  // the other picked games take the free places after it
  if (it.kind === "game") {
    for (const g of it.more ?? []) {
      if (list.some((x) => same(x, { game: g }))) continue;
      const free = list.findIndex((x) => !x);
      if (free < 0) break;
      list[free] = { game: plain(g) };
    }
  }
  return { homeSlots: list };
}

export function unpin(s: Settings, i: number): Patch {
  const list = slots(s);
  list[i] = null;
  return { homeSlots: list };
}

function same(a: Slot, b: Slot): boolean {
  if (!a || !b) return false;
  if ("game" in a && "game" in b) return a.game.placeId === b.game.placeId;
  if ("folder" in a && "folder" in b) return a.folder === b.folder;
  return false;
}

/**
 * A game was held over another game: both go into a new folder, which takes the place of the
 * one under it (on Home). Over a folder: the game joins it.
 */
export function merge(s: Settings, target: { game: FavGame; slot?: number } | { folder: string }, it: DragItem, L: (ru: string, en: string) => string): Patch & { folder?: Folder } {
  if (it.kind !== "game") return {};
  const fs = folders(s).map((f) => ({ ...f, games: [...f.games] }));
  if ("folder" in target) {
    const f = fs.find((x) => x.id === target.folder);
    const add = [it.game, ...(it.more ?? [])].filter((g) => !f?.games.some((x) => x.placeId === g.placeId));
    if (!f || !add.length) return {};
    f.games.push(...add.map(plain));
    return { folders: fs, ...dropFromSlot(s, it), folder: f };
  }
  const rest = [it.game, ...(it.more ?? [])].filter((g, i, a) => g.placeId !== target.game.placeId && a.findIndex((x) => x.placeId === g.placeId) === i);
  if (!rest.length) return {};
  const f: Folder = { id: newId(), name: L("Папка", "Folder"), games: [plain(target.game), ...rest.map(plain)] };
  fs.unshift(f);
  const patch: Patch = { folders: fs };
  const list = dropFromSlot(s, it).homeSlots ?? slots(s);
  if (target.slot != null) list[target.slot] = { folder: f.id };
  patch.homeSlots = list;
  return { ...patch, folder: f };
}

/** A game dragged out of its Home place into a folder leaves that place. */
function dropFromSlot(s: Settings, it: DragItem): Patch {
  if (!it.from?.startsWith("slot:")) return {};
  const list = slots(s);
  list[Number(it.from.slice(5))] = null;
  return { homeSlots: list };
}

export function renameFolder(s: Settings, id: string, name: string): Patch {
  return { folders: folders(s).map((f) => (f.id === id ? { ...f, name: name.trim().slice(0, 40) || f.name } : f)) };
}

export function removeFromFolder(s: Settings, id: string, placeId: number): Patch {
  const fs = folders(s).map((f) => (f.id === id ? { ...f, games: f.games.filter((g) => g.placeId !== placeId) } : f));
  const f = fs.find((x) => x.id === id);
  // a folder with one game left stops being a folder: the game takes its place
  if (f && f.games.length <= 1) {
    const list = slots(s).map((x) => (x && "folder" in x && x.folder === id ? (f.games[0] ? { game: f.games[0] } : null) : x));
    return { folders: fs.filter((x) => x.id !== id), homeSlots: list };
  }
  return { folders: fs };
}

export function deleteFolder(s: Settings, id: string): Patch {
  return {
    folders: folders(s).filter((f) => f.id !== id),
    homeSlots: slots(s).map((x) => (x && "folder" in x && x.folder === id ? null : x)),
  };
}

/** Where on the Home row this game or folder sits (-1: not pinned). */
export function pinnedAt(s: Settings, what: { game: number } | { folder: string }): number {
  return slots(s).findIndex((x) => !!x && ("game" in what ? "game" in x && x.game.placeId === what.game : "folder" in x && x.folder === what.folder));
}

/** Pins to the first free place on the Home row; null when all eight are taken. */
export function pinToHome(s: Settings, what: { game: FavGame } | { folder: string }): Patch | null {
  const list = slots(s);
  const free = list.findIndex((x) => !x);
  if (free < 0) return null;
  list[free] = "game" in what ? { game: plain(what.game) } : { folder: what.folder };
  return { homeSlots: list };
}

/** Games put on the Games page by hand (dragged there): they stay listed even before the first play. */
export const addedGames = (s: Settings | null): FavGame[] => ((s as unknown as { addedGames?: FavGame[] })?.addedGames ?? []);

export function addGame(s: Settings, g: FavGame): { addedGames: FavGame[] } {
  const list = addedGames(s).filter((x) => x.placeId !== g.placeId);
  return { addedGames: [plain(g), ...list] };
}

export function removeAdded(s: Settings, placeId: number): { addedGames: FavGame[] } {
  return { addedGames: addedGames(s).filter((x) => x.placeId !== placeId) };
}

/** A new folder of the given games (picked with Ctrl), on top of the Games page. */
export function folderOf(s: Settings, games: FavGame[], L: (ru: string, en: string) => string): Patch & { folder: Folder } {
  const f: Folder = { id: newId(), name: L("Папка", "Folder"), games: games.map(plain) };
  return { folders: [f, ...folders(s)], folder: f };
}

/** Pins the games to the free places on Home; how many fit. */
export function pinAll(s: Settings, games: FavGame[]): Patch & { fit: number } {
  const list = slots(s);
  let fit = 0;
  for (const g of games) {
    if (list.some((x) => x && "game" in x && x.game.placeId === g.placeId)) continue;
    const free = list.findIndex((x) => !x);
    if (free < 0) break;
    list[free] = { game: plain(g) };
    fit++;
  }
  return { homeSlots: list, fit };
}
