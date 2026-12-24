import type { CatalogMod, ModSettings } from "./api";

/** Kinds of catalog files, in filter order (see catalog.rs kind_of). */
export const KINDS = ["icons", "sky", "cursor", "shiftlock", "death", "font", "sound", "other"] as const;
export type Kind = (typeof KINDS)[number];
export type Filter = "all" | "packs" | Kind;

/** Kinds where only one thing can be in place at a time. */
const SINGLE: Kind[] = ["sky", "cursor", "shiftlock", "death", "font"];

export const kindName = (k: string, ru: boolean): string =>
  (({
    icons: ["Значки", "Icons"],
    sky: ["Небо", "Sky"],
    cursor: ["Курсор", "Cursor"],
    shiftlock: ["Shift-lock", "Shift-lock"],
    death: ["Звук смерти", "Death sound"],
    font: ["Шрифт", "Font"],
    sound: ["Звуки", "Sounds"],
    other: ["Прочее", "Other"],
  }) as Record<string, [string, string]>)[k]?.[ru ? 0 : 1] ?? k;

export const filterName = (f: Filter, ru: boolean) =>
  f === "all" ? (ru ? "Все" : "All") : f === "packs" ? (ru ? "Паки" : "Packs") : kindName(f, ru);

/** One card: a whole mod, or one kind of files from a pack. */
export interface Entry {
  key: string;
  mod: CatalogMod;
  /** kinds this card installs */
  kinds: string[];
  /** a part of a bigger pack */
  partOf: boolean;
}

/** The kinds a mod offers (its outdated parts left out). */
export const kindsOf = (m: CatalogMod) => (m.allow?.length ? m.allow : Object.keys(m.parts || {}));

export function entries(mods: CatalogMod[], filter: Filter): Entry[] {
  const out: Entry[] = [];
  for (const m of mods) {
    const kinds = kindsOf(m);
    if (filter === "all" || filter === "packs") {
      if (filter === "packs" && kinds.length < 2) continue;
      out.push({ key: m.id, mod: m, kinds: kinds.length ? kinds : ["other"], partOf: false });
    } else if (kinds.includes(filter)) {
      const whole = kinds.length === 1;
      out.push({ key: whole ? m.id : `${m.id}#${filter}`, mod: m, kinds: [filter], partOf: !whole });
    }
  }
  return out;
}

/** The entry behind a key ("<id>" or "<id>#<kind>"), whatever filter is on. */
export function entryOf(key: string, mods: CatalogMod[]): Entry | null {
  const [id, part] = key.split("#");
  const m = mods.find((x) => x.id === id);
  if (!m) return null;
  const kinds = kindsOf(m);
  if (part) return kinds.includes(part) ? { key, mod: m, kinds: [part], partOf: kinds.length > 1 } : null;
  return { key, mod: m, kinds: kinds.length ? kinds : ["other"], partOf: false };
}

/** Filters that have something in them. */
export function filtersFor(mods: CatalogMod[]): Filter[] {
  const have = new Set(mods.flatMap(kindsOf));
  const packs = mods.some((m) => kindsOf(m).length > 1);
  return ["all", ...(packs ? (["packs"] as Filter[]) : []), ...KINDS.filter((k) => have.has(k))];
}

/** Kinds of an entry key (for entries not shown in the current filter). */
export function kindsOfKey(key: string, mods: CatalogMod[]): string[] {
  const [id, part] = key.split("#");
  if (part) return [part];
  const m = mods.find((x) => x.id === id);
  return m ? kindsOf(m) : [];
}

/** Turning an entry on: what else to turn off (one sky, one cursor…) and which slot picks to set
 *  back to "default" so the catalog's file is the one Roblox shows. */
export function turnOn(key: string, kinds: string[], m: ModSettings, mods: CatalogMod[]): Partial<ModSettings> {
  const single = kinds.filter((k) => (SINGLE as string[]).includes(k));
  const catalog = m.catalog.filter((other) => {
    if (other === key) return false;
    const ok = kindsOfKey(other, mods);
    // a single-kind entry of the same kind goes off; packs stay (they may carry more)
    return !(ok.length === 1 && single.includes(ok[0]));
  });
  const patch: Partial<ModSettings> = { catalog: [...catalog, key] };
  if (single.includes("cursor") && m.cursor !== "default") patch.cursor = "default";
  if (single.includes("shiftlock") && m.shiftLock !== "default") patch.shiftLock = "default";
  if (single.includes("death") && m.deathSound !== "default") patch.deathSound = "default";
  if (single.includes("font") && m.font !== "default") patch.font = "default";
  return patch;
}
