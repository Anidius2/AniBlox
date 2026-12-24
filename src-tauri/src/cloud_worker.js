// AniBlox cloud. Runs in the player's own Cloudflare account once a minute and posts to the
// player's own Discord webhook: friends who start playing or come online, watched players
// (only if their Roblox privacy shows it to everyone), watched games (updates, player count).
//
// Secrets (set by AniBlox, unreadable afterwards): KEY = AES-256 key (base64), WEBHOOK = url.
// KV: "cookie" = the Roblox sign-in, AES-256-GCM encrypted by AniBlox on the player's PC
//     (base64 of 12-byte IV + ciphertext); "config" = what to watch; "state" = what was seen last.
// The cookie is decrypted only in memory, only for requests to roblox.com, and never sent anywhere else.

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(twice(env));
  },
  async fetch() {
    return new Response("AniBlox cloud is running", { status: 200 });
  },
};

const ROBLOX_HOSTS = ["roblox.com"];
// card look: the stripe takes the launcher's theme colour, the footer carries the logo
const STYLE = { color: 0x5865f2, logo: "" };
const footer = () => (STYLE.logo ? { text: "AniBlox", icon_url: STYLE.logo } : { text: "AniBlox" });

// The schedule can't run more often than once a minute, so each run checks four times: at 0,
// 15, 30 and 45 seconds — the same rhythm as AniBlox on the PC, so a pop-up and a Discord card
// come at the same moment. Later passes reuse what the first one read; waiting doesn't count
// towards the CPU limit. The state is written once, at the end (the free plan allows 1000 KV
// writes a day), and a pass is skipped if the run is near the free plan's 50 requests.
const EVERY = 15000;
const PASSES = 4;
const BUDGET = 40;
let requests = 0;

async function twice(env) {
  const started = Date.now();
  requests = 0;
  const mem = {
    cfg: (await env.KV.get("config", "json")) || {},
    // someone is at the PC with AniBlox open (AniBlox keeps "until" fresh while the PC is in use)
    pc: (await env.KV.get("pc", "json")) || {},
    state: (await env.KV.get("state", "json")) || {},
    cookie: undefined,
  };
  const before = JSON.stringify(mem.state);
  for (let pass = 1; pass <= PASSES; pass++) {
    if (pass > 1) {
      const wait = started + (pass - 1) * EVERY - Date.now();
      if (wait < 1000) break;
      await new Promise((r) => setTimeout(r, wait));
      if (requests > BUDGET) break;
    }
    mem.pass = pass;
    await run(env, mem);
  }
  // The state is written when a card went out (so it isn't sent twice) and otherwise at most
  // every 15 minutes: small changes (a friend going offline, a price moving) can wait. The free
  // plan allows 1000 KV writes a day for the whole Cloudflare account.
  const now = Date.now();
  const due = mem.sent || !mem.state.savedAt || now - mem.state.savedAt > 15 * 60e3;
  if (due && JSON.stringify({ ...mem.state, savedAt: 0 }) !== JSON.stringify({ ...JSON.parse(before), savedAt: 0 })) {
    mem.state.savedAt = now;
    await env.KV.put("state", JSON.stringify(mem.state));
  }
}

async function run(env, mem) {
  const cfg = mem.cfg;
  const state = mem.state;
  const ru = cfg.lang !== "en";
  const T = (a, b) => (ru ? a : b);
  const ev = cfg.ev || {};
  const out = [];
  STYLE.color = cfg.color || 0x5865f2;
  STYLE.logo = cfg.logo || "";

  let cookie = null;
  if (cfg.friends && !state.authDead) {
    if (mem.cookie === undefined) {
      mem.cookie = null;
      const enc = await env.KV.get("cookie");
      if (enc) {
        try {
          mem.cookie = await decrypt(enc, env.KEY);
        } catch {
          mem.cookie = null;
        }
      }
    }
    cookie = mem.cookie;
  }

  if (cookie && cfg.me) {
    try {
      const now = Date.now();
      if (!state.friendIds || !state.friendsAt || now - state.friendsAt > 3600e3) {
        state.friendIds = await friendIds(cfg.me, cookie);
        state.friendsAt = now;
      }
      await watch(state.friendIds, cookie, "f", ev, state, out, T, true);
    } catch (e) {
      if (e && e.auth) {
        state.authDead = true;
        out.push({
          title: T("Облаку AniBlox нужен новый вход", "AniBlox cloud needs a new sign-in"),
          description: T(
            "Roblox обновил вход, облако не видит друзей. Откройте AniBlox на ПК — вход обновится автоматически.",
            "Roblox renewed the sign-in; the cloud can't see friends. Open AniBlox on the PC — the sign-in updates automatically.",
          ),
          color: STYLE.color,
          footer: footer(),
        });
      }
    }
  }

  if (Array.isArray(cfg.people) && cfg.people.length) {
    try {
      await watch(cfg.people.map((p) => p.id), null, "p", ev, state, out, T, false);
    } catch {}
  }

  if (Array.isArray(cfg.games) && cfg.games.length) {
    try {
      await games(cfg.games, ev, state, out, T);
    } catch {}
  }

  if (Array.isArray(cfg.wish) && cfg.wish.length && ev.wish !== false) {
    try {
      // prices don't change by the second: the first pass of every fifth minute is enough
      if (mem.pass === 1 && new Date().getUTCMinutes() % 5 === 0) await wishlist(cfg.wish, state, out, T);
    } catch {}
  }

  if (out.length) {
    // at the PC the cards come quietly, or not at all, as the player chose
    const atPc = (mem.pc.until || 0) > Date.now() ? cfg.atPc || "silent" : "normal";
    if (atPc !== "skip") await post(env.WEBHOOK, out, atPc === "silent");
    mem.sent = true;
  }
}

// ---------- Roblox ----------

let csrf = "";

async function roblox(url, cookie, body) {
  const host = new URL(url).hostname;
  if (!ROBLOX_HOSTS.some((h) => host === h || host.endsWith("." + h))) throw new Error("not roblox");
  const headers = { "User-Agent": "AniBlox-Cloud/1", Accept: "application/json" };
  if (cookie) headers.Cookie = ".ROBLOSECURITY=" + cookie;
  if (body !== undefined) headers["Content-Type"] = "application/json";
  for (let i = 0; i < 2; i++) {
    if (csrf && body !== undefined) headers["x-csrf-token"] = csrf;
    requests++;
    const r = await fetch(url, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (r.status === 403 && r.headers.get("x-csrf-token")) {
      csrf = r.headers.get("x-csrf-token");
      continue;
    }
    if (r.status === 401) throw { auth: true };
    if (!r.ok) throw new Error("roblox " + r.status);
    return r.json();
  }
  throw new Error("csrf");
}

async function friendIds(me, cookie) {
  const ids = [];
  let cursor = "";
  for (let page = 0; page < 20; page++) {
    const v = await roblox(`https://friends.roblox.com/v1/users/${me}/friends/find?limit=50${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`, cookie);
    for (const x of v.PageItems || []) if (x.id) ids.push(x.id);
    cursor = v.NextCursor || v.nextCursor || "";
    if (!cursor) break;
  }
  if (!ids.length) {
    const v = await roblox(`https://friends.roblox.com/v1/users/${me}/friends`, cookie);
    for (const x of v.data || []) ids.push(x.id);
  }
  return [...new Set(ids)];
}

/** Presence changes of these users since the last run → Discord cards. */
async function watch(ids, cookie, kind, ev, state, out, T, friends) {
  if (!ids || !ids.length) return;
  state.pres = state.pres || {};
  state.seeded = state.seeded || {};
  const first = !state.seeded[kind];
  const pres = [];
  for (let i = 0; i < ids.length; i += 100) {
    const v = await roblox("https://presence.roblox.com/v1/presence/users", cookie, { userIds: ids.slice(i, i + 100) });
    pres.push(...(v.userPresences || []));
  }
  const changed = [];
  for (const p of pres) {
    const place = p.rootPlaceId || p.placeId || 0;
    const key = `${p.userPresenceType}|${place}`;
    const old = state.pres[p.userId];
    if (old === key) continue;
    state.pres[p.userId] = key;
    if (first) continue;
    const oldType = Number((old || "0|0").split("|")[0]);
    if (p.userPresenceType === 2 && ev.game !== false) changed.push({ p, type: "game" });
    else if (p.userPresenceType === 1 && oldType === 0 && ev.online) changed.push({ p, type: "online" });
  }
  state.seeded[kind] = true;
  if (!changed.length) return;
  const uids = changed.slice(0, 10).map((c) => c.p.userId);
  const [known, heads] = await Promise.all([
    names(uids, cookie, state),
    roblox(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${uids.join(",")}&size=150x150&format=Png&isCircular=false`, null).catch(() => ({ data: [] })),
  ]);
  const covers = await gameCovers(changed.slice(0, 10).filter((c) => c.type === "game").map((c) => c.p.universeId));
  for (const c of changed.slice(0, 10)) {
    const [display, login] = known[c.p.userId] || [];
    const head = (heads.data || []).find((x) => x.targetId === c.p.userId);
    const name = display || login || String(c.p.userId);
    const who = login && name !== login ? `${name} (@${login})` : name;
    const place = c.p.rootPlaceId || c.p.placeId;
    // the title is what a phone notification shows: it says who and what on its own
    const embed = {
      author: { name: login ? `@${login}` : who, url: `https://www.roblox.com/users/${c.p.userId}/profile`, icon_url: head && head.imageUrl ? head.imageUrl : undefined },
      color: STYLE.color,
      footer: footer(),
      timestamp: new Date().toISOString(),
    };
    let button;
    if (c.type === "game") {
      embed.title = c.p.lastLocation ? T(`${name} играет в ${c.p.lastLocation}`, `${name} is playing ${c.p.lastLocation}`) : T(`${name} в игре`, `${name} is in a game`);
      if (place) embed.url = `https://www.roblox.com/games/${place}`;
      const img = covers[c.p.universeId];
      if (img) embed.image = { url: img };
      if (c.p.placeId && c.p.gameId) button = { label: T("Зайти к нему", "Join them"), url: `https://www.roblox.com/games/start?placeId=${c.p.placeId}&gameInstanceId=${c.p.gameId}` };
    } else {
      embed.title = T(`${name} в сети`, `${name} is online`);
    }
    out.push(button ? { embed, button } : embed);
  }
}

/** Wide 16:9 covers of these games. */
async function gameCovers(universeIds) {
  const ids = [...new Set(universeIds.filter(Boolean))];
  if (!ids.length) return {};
  const v = await roblox(`https://thumbnails.roblox.com/v1/games/multiget/thumbnails?universeIds=${ids.join(",")}&countPerUniverse=1&defaults=true&size=768x432&format=Png&isCircular=false`, null).catch(() => ({ data: [] }));
  const map = {};
  for (const d of v.data || []) {
    const t = (d.thumbnails || [])[0];
    if (t && t.imageUrl) map[d.universeId] = t.imageUrl;
  }
  return map;
}

/**
 * Display names and logins of these users. Kept in the state, so each person is looked up once;
 * the bulk lookup can be refused from a data centre, so single lookups are the fallback.
 */
async function names(uids, cookie, state) {
  state.names = state.names || {};
  const missing = uids.filter((id) => !state.names[id]);
  if (missing.length) {
    const got = await roblox("https://users.roblox.com/v1/users", cookie, { userIds: missing, excludeBannedUsers: false }).catch(() => null);
    for (const u of (got && got.data) || []) state.names[u.id] = [u.displayName || u.name, u.name];
    for (const id of missing.filter((id) => !state.names[id])) {
      const u = await roblox(`https://users.roblox.com/v1/users/${id}`, cookie).catch(() => null);
      if (u && u.name) state.names[id] = [u.displayName || u.name, u.name];
    }
    // don't let the list grow forever (KV values are small and cheap, but still)
    const keys = Object.keys(state.names);
    if (keys.length > 3000) for (const k of keys.slice(0, keys.length - 3000)) delete state.names[k];
  }
  return state.names;
}

/** Watched games: a new version came out, or the player count crossed the set number. */
async function games(list, ev, state, out, T) {
  state.g = state.g || {};
  const ids = list.map((g) => g.universeId).filter(Boolean);
  if (!ids.length) return;
  const v = await roblox(`https://games.roblox.com/v1/games?universeIds=${ids.join(",")}`, null);
  const fresh = [];
  for (const d of v.data || []) {
    const want = list.find((g) => g.universeId === d.id) || {};
    const s = state.g[d.id];
    const high = want.players > 0 && d.playing >= want.players;
    if (!s) {
      state.g[d.id] = { u: d.updated, h: high };
      continue;
    }
    if (ev.update !== false && d.updated && s.u && d.updated !== s.u) fresh.push({ d, type: "update" });
    if (ev.players !== false && want.players > 0 && high && !s.h) fresh.push({ d, type: "players", n: want.players });
    // the mark resets once the count falls well below, so a crowd hovering at the line doesn't spam
    const h = high || (s.h && want.players > 0 && d.playing >= want.players * 0.8);
    if (s.u !== d.updated || s.h !== h) state.g[d.id] = { u: d.updated, h };
  }
  if (!fresh.length) return;
  const covers = await gameCovers(fresh.map((f) => f.d.id));
  const n = (x) => Number(x || 0).toLocaleString(T("ru-RU", "en-US"));
  for (const f of fresh.slice(0, 10)) {
    out.push({
      author: { name: f.type === "update" ? T("Обновление", "Update") : T("Онлайн", "Players") },
      title: f.type === "update" ? T(`${f.d.name}: вышло обновление`, `${f.d.name}: new update`) : T(`${f.d.name}: больше ${n(f.n)} игроков`, `${f.d.name}: over ${n(f.n)} players`),
      description: T(`Сейчас играют **${n(f.d.playing)}**`, `**${n(f.d.playing)}** playing now`),
      url: `https://www.roblox.com/games/${f.d.rootPlaceId}`,
      color: STYLE.color,
      image: covers[f.d.id] ? { url: covers[f.d.id] } : undefined,
      footer: footer(),
      timestamp: new Date().toISOString(),
    });
  }
}

/** Price fields of a catalog entry → { price (null = off sale), resale, limited }. */
function readItem(v) {
  const status = String(v.priceStatus || "");
  const off = v.isOffSale === true || /^off ?sale$/i.test(status);
  const limited = (v.itemRestrictions || []).some((r) => String(r).includes("Limited") || r === "Collectible");
  const soldOut = limited && v.unitsAvailableForConsumption === 0;
  const price = off || soldOut ? null : /^free$/i.test(status) ? 0 : typeof v.price === "number" ? v.price : null;
  const resale = v.lowestResalePrice > 0 ? v.lowestResalePrice : limited && v.lowestPrice > 0 ? v.lowestPrice : null;
  return { price, resale, limited };
}

/** One item at a time, for when the batch request is refused from a data centre. */
async function oneItem(w) {
  if (w.kind === "Bundle") {
    const v = await roblox(`https://catalog.roblox.com/v1/bundles/${w.id}/details`, null);
    const p = v.product || {};
    const c = v.collectibleItemDetail || {};
    return { price: p.isForSale ? (p.isFree ? 0 : p.priceInRobux ?? null) : null, resale: c.lowestResalePrice > 0 ? c.lowestResalePrice : null, limited: !!v.collectibleItemDetail };
  }
  const v = await roblox(`https://economy.roblox.com/v2/assets/${w.id}/details`, null);
  const c = v.CollectiblesItemDetails || {};
  const limited = !!(v.IsLimited || v.IsLimitedUnique || v.CollectibleItemId);
  const soldOut = limited && v.Remaining === 0;
  return { price: v.IsForSale && !soldOut ? (v.IsPublicDomain ? 0 : v.PriceInRobux ?? 0) : null, resale: c.CollectibleLowestResalePrice > 0 ? c.CollectibleLowestResalePrice : null, limited };
}

const best = (i) => (i.price == null ? i.resale : i.resale == null ? i.price : Math.min(i.price, i.resale));

/** Wishlist: on sale again, cheaper, or at the wanted price. */
async function wishlist(list, state, out, T) {
  state.w = state.w || {};
  const key = (w) => `${w.kind}:${w.id}`;
  const fresh = {};
  try {
    for (let i = 0; i < list.length; i += 100) {
      const items = list.slice(i, i + 100).map((w) => ({ itemType: w.kind || "Asset", id: w.id }));
      const v = await roblox("https://catalog.roblox.com/v1/catalog/items/details", null, { items });
      for (const d of v.data || []) fresh[`${/bundle/i.test(String(d.itemType)) || d.itemType === 2 ? "Bundle" : "Asset"}:${d.id}`] = readItem(d);
    }
  } catch {}
  // a run may make only 50 requests in all: at most 15 single lookups
  // (and a different 15 each time, so a long list still gets looked at)
  let singles = 0;
  const start = (Math.floor(Date.now() / 300e3) * 15) % list.length;
  for (const w of [...list.slice(start), ...list.slice(0, start)]) {
    if (fresh[key(w)] || singles >= 15) continue;
    singles++;
    fresh[key(w)] = await oneItem(w).catch(() => null);
  }
  const money = (p) => (p == null ? "" : p === 0 ? T("бесплатно", "free") : `${p} R$`);
  for (const w of list) {
    const n = fresh[key(w)];
    if (!n) continue;
    const old = state.w[key(w)];
    const b = best(n);
    let told = old ? old.t : false;
    let card = null;
    if (old) {
      if (w.target != null && b != null && b <= w.target) {
        if (!told) {
          told = true;
          card = { title: T(`По заданной цене: ${w.name}`, `At the set price: ${w.name}`), description: T(`Сейчас **${money(b)}**`, `Now **${money(b)}**`) };
        }
      } else {
        told = false;
        if (old.p == null && n.price != null && old.b == null) card = { title: T(`Снова в продаже: ${w.name}`, `On sale again: ${w.name}`), description: T(`Цена **${money(b)}**`, `Price **${money(b)}**`) };
        else if (w.target == null && !n.limited && old.p != null && n.price != null && n.price < old.p)
          card = { title: T(`Подешевела: ${w.name}`, `Cheaper: ${w.name}`), description: `~~${old.p} R$~~ → **${money(b)}**` };
      }
    }
    if (card) {
      out.push({
        author: { name: T("Желаемое", "Wishlist") },
        ...card,
        url: w.kind === "Bundle" ? `https://www.roblox.com/bundles/${w.id}` : `https://www.roblox.com/catalog/${w.id}`,
        color: STYLE.color,
        thumbnail: w.icon ? { url: w.icon } : undefined,
        footer: footer(),
        timestamp: new Date().toISOString(),
      });
    }
    const next = { p: n.price, b, t: told };
    if (!old || old.p !== next.p || old.b !== next.b || old.t !== next.t) state.w[key(w)] = next;
  }
  // items taken off the list
  for (const k of Object.keys(state.w)) if (!list.some((w) => key(w) === k)) delete state.w[k];
}

// ---------- Discord ----------

async function post(webhook, items, silent) {
  if (!webhook) return;
  // flags 4096 (SUPPRESS_NOTIFICATIONS): the message arrives without a sound or a push
  const who = () => ({ username: "AniBlox", avatar_url: STYLE.logo || undefined, ...(silent ? { flags: 4096 } : {}) });
  const send = (body, components) =>
    (requests++, fetch)(webhook + (components ? (webhook.includes("?") ? "&" : "?") + "with_components=true" : ""), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...who(), ...body }),
    });
  const plain = [];
  let buttons = 0;
  for (const it of items) {
    if (!it.embed) {
      plain.push(it);
      continue;
    }
    // a button needs a message of its own; a run may only make 50 requests, so at most 4
    const inline = { ...it.embed, description: [it.embed.description, `[${it.button.label} →](${it.button.url})`].filter(Boolean).join("\n") };
    if (buttons >= 4) {
      plain.push(inline);
      continue;
    }
    buttons++;
    const r = await send({ embeds: [it.embed], components: [{ type: 1, components: [{ type: 2, style: 5, label: it.button.label, url: it.button.url }] }] }, true).catch(() => null);
    if (!r || !r.ok) plain.push(inline);
  }
  for (let i = 0; i < plain.length; i += 10) await send({ embeds: plain.slice(i, i + 10) }, false);
}

// ---------- crypto ----------

function b64(s) {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

async function decrypt(enc, keyB64) {
  const raw = b64(enc);
  const key = await crypto.subtle.importKey("raw", b64(keyB64), "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12) }, key, raw.slice(12));
  return new TextDecoder().decode(plain);
}
