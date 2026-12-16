import { useSyncExternalStore } from "react";
import type { FavGame } from "./api";

/**
 * Games picked with Ctrl+click: dragged together (into a folder, onto Home, onto the Games page)
 * or handled from the bar at the bottom. Esc or a click elsewhere lets them go.
 */
let picked = new Map<number, FavGame>();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export function toggleSelect(g: FavGame) {
  const next = new Map(picked);
  if (next.has(g.placeId)) next.delete(g.placeId);
  else next.set(g.placeId, { placeId: g.placeId, name: g.name, icon: g.icon });
  picked = next;
  emit();
}

export function clearSelection() {
  if (!picked.size) return;
  picked = new Map();
  emit();
}

export const selectedGames = () => [...picked.values()];
export const isSelected = (id: number) => picked.has(id);

export function useSelection(): Map<number, FavGame> {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => picked,
  );
}
