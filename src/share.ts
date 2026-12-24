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
