import { useEffect, useState } from "react";
import { api, type CatItem, type Wish } from "./api";

// The wishlist, shared by the catalog tab, a friend's look and anything else that offers "♡".
let list: Wish[] | null = null;
const subs = new Set<() => void>();

export function setWishes(next: Wish[]) {
  list = next;
  subs.forEach((f) => f());
}

export function useWishes(): Wish[] | null {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((x) => x + 1);
    subs.add(f);
    if (!list) void api.wishGet().then(setWishes).catch(() => {});
    return () => void subs.delete(f);
  }, []);
  return list;
}

export const isWished = (w: Wish[] | null, it: { id: number; kind?: string }) => !!w?.some((x) => x.id === it.id && x.kind === (it.kind ?? "Asset"));

/** Puts a removed wish back (undo), with its target price. */
export async function restoreWish(w: { id: number; kind: string; name: string; icon: string; target?: number | null }) {
  let next = await api.wishAdd({ id: w.id, kind: w.kind, name: w.name, icon: w.icon });
  if (w.target != null) next = await api.wishTarget(w.id, w.kind, w.target);
  setWishes(next);
}

/** Adds or removes; returns true when it's now on the list. */
export async function toggleWish(it: Pick<CatItem, "id" | "name" | "icon"> & { kind?: string }): Promise<boolean> {
  const kind = it.kind ?? "Asset";
  if (isWished(list, { id: it.id, kind })) {
    setWishes(await api.wishRemove(it.id, kind));
    return false;
  }
  setWishes(await api.wishAdd({ id: it.id, kind, name: it.name, icon: it.icon }));
  return true;
}

/** "120 R$", "Бесплатно", "Нет в продаже". */
export function priceText(L: (ru: string, en: string) => string, it: Pick<CatItem, "price" | "resale" | "limited">): string {
  if (it.price != null) return it.price === 0 ? L("Бесплатно", "Free") : `${it.price.toLocaleString("ru-RU")} R$`;
  if (it.resale != null) return L(`от ${it.resale.toLocaleString("ru-RU")} R$`, `from ${it.resale.toLocaleString("en-US")} R$`);
  return L("Нет в продаже", "Off sale");
}

export const bestPrice = (it: Pick<CatItem, "price" | "resale">) =>
  it.price == null ? it.resale : it.resale == null ? it.price : Math.min(it.price, it.resale);
