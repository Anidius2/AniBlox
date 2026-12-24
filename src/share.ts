// Links that carry their data inside: aniblox.pages.dev/<page>/#<data> on the web and
// aniblox://<kind>/<data> for the launcher. <data> is JSON in base64url, so nothing is stored.

const SITE = "https://aniblox.pages.dev";

export function pack(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unpack<T>(data: string): T | null {
  try {
    const b64 = data.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64 + "===".slice((b64.length + 3) % 4));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)))) as T;
  } catch {
    return null;
  }
}

/** A shared mod set: a name and catalog entry keys ("<id>" or "<id>#<kind>"). */
export interface SharedSet { v: 1; n: string; m: string[] }

export function readSet(data: string): SharedSet | null {
  const s = unpack<SharedSet>(data);
  if (!s || !Array.isArray(s.m)) return null;
  const m = [...new Set(s.m.filter((k) => typeof k === "string" && k.length <= 120))].slice(0, 40);
  return m.length ? { v: 1, n: typeof s.n === "string" ? s.n.slice(0, 60) : "", m } : null;
}

export const setLink = (name: string, keys: string[]) => `${SITE}/set/#${pack({ v: 1, n: name.slice(0, 60), m: keys.slice(0, 40) } satisfies SharedSet)}`;

/** A shared look: items [id, typeId, name], body colours, scales, rig, who wore it and a render. */
export interface SharedOutfit {
  v: 1;
  /** the author's display name and user id */
  by: string;
  u: number;
  /** a Roblox render of the look (rbxcdn, kept by Roblox for a while) */
  i: string;
  /** the same render kept on the site for 90 days (verified accounts) */
  r?: string;
  a: [number, number, string][];
  b: Record<string, string> | null;
  s: Record<string, number> | null;
  t: string;
}

export function readOutfit(data: string): SharedOutfit | null {
  const o = unpack<SharedOutfit>(data);
  if (!o || !Array.isArray(o.a)) return null;
  const a = o.a.filter((x) => Array.isArray(x) && Number.isSafeInteger(x[0]) && x[0] > 0).slice(0, 60).map((x) => [x[0], Number(x[1]) || 0, String(x[2] ?? "").slice(0, 80)] as [number, number, string]);
  const img = typeof o.i === "string" && /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\//.test(o.i) ? o.i : "";
  return { v: 1, by: String(o.by ?? "").slice(0, 40), u: Number(o.u) || 0, i: img, a, b: o.b && typeof o.b === "object" ? o.b : null, s: o.s && typeof o.s === "object" ? o.s : null, t: o.t === "R6" ? "R6" : "R15" };
}

export const outfitLink = (o: Omit<SharedOutfit, "v">) => `${SITE}/o/#${pack({ v: 1, ...o } satisfies SharedOutfit)}`;
