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

// The schedule can't run more often than once a minute, so each run checks twice: now and
// 30 seconds later. The second check reuses what the first one read (no extra storage reads);
// waiting doesn't count towards the CPU limit.
async function twice(env) {
  const started = Date.now();
  const mem = {
    cfg: (await env.KV.get("config", "json")) || {},
    state: (await env.KV.get("state", "json")) || {},
    cookie: undefined,
  };
  await run(env, mem);
  const wait = 30000 - (Date.now() - started);
  if (wait > 1000) {
    await new Promise((r) => setTimeout(r, wait));
    await run(env, mem);
  }
}

async function run(env, mem) {
  const cfg = mem.cfg;
  const state = mem.state;
  const before = JSON.stringify(state);
  const ru = cfg.lang !== "en";
  const T = (a, b) => (ru ? a : b);
  const ev = cfg.ev || {};
  const out = [];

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
            "Roblox обновил вход, и облако больше не видит друзей. Открой AniBlox на ПК — он всё обновит сам.",
            "Roblox renewed the sign-in and the cloud can't see friends now. Open AniBlox on your PC — it updates this by itself.",
          ),
          color: 0xf59e0b,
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

  if (out.length) await post(env.WEBHOOK, out);
  const after = JSON.stringify(state);
  // the free plan allows 1000 KV writes a day: write only when something changed
  if (after !== before) await env.KV.put("state", after);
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
    if (csrf && cookie && body !== undefined) headers["x-csrf-token"] = csrf;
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
  const [users, heads] = await Promise.all([
    roblox("https://users.roblox.com/v1/users", null, { userIds: uids, excludeBannedUsers: false }).catch(() => ({ data: [] })),
    roblox(`https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${uids.join(",")}&size=150x150&format=Png&isCircular=false`, null).catch(() => ({ data: [] })),
  ]);
  for (const c of changed.slice(0, 10)) {
    const u = (users.data || []).find((x) => x.id === c.p.userId) || {};
    const head = (heads.data || []).find((x) => x.targetId === c.p.userId);
    const name = u.displayName || u.name || String(c.p.userId);
    const who = friends ? T("Друг", "Friend") : T("Игрок", "Player");
    const place = c.p.placeId || c.p.rootPlaceId;
    const embed = {
      author: { name: `${who} · @${u.name || c.p.userId}`, url: `https://www.roblox.com/users/${c.p.userId}/profile` },
      color: c.type === "game" ? 0x22c55e : 0x38bdf8,
      thumbnail: head && head.imageUrl ? { url: head.imageUrl } : undefined,
      timestamp: new Date().toISOString(),
    };
    if (c.type === "game") {
      embed.title = c.p.lastLocation ? T(`${name} играет в ${c.p.lastLocation}`, `${name} is playing ${c.p.lastLocation}`) : T(`${name} зашёл в игру`, `${name} started playing`);
      if (place) embed.url = `https://www.roblox.com/games/${place}`;
      if (place && c.p.gameId) embed.description = `[${T("Зайти к нему на сервер", "Join their server")}](https://www.roblox.com/games/start?placeId=${place}&gameInstanceId=${c.p.gameId})`;
    } else {
      embed.title = T(`${name} в сети`, `${name} is online`);
    }
    out.push(embed);
  }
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
  const icons = await roblox(`https://thumbnails.roblox.com/v1/games/icons?universeIds=${fresh.map((f) => f.d.id).join(",")}&size=150x150&format=Png&isCircular=false`, null).catch(() => ({ data: [] }));
  for (const f of fresh.slice(0, 10)) {
    const icon = (icons.data || []).find((x) => x.targetId === f.d.id);
    out.push({
      title: f.type === "update" ? T(`${f.d.name} обновилась`, `${f.d.name} was updated`) : T(`В ${f.d.name} больше ${f.n} игроков`, `${f.d.name} has more than ${f.n} players`),
      description: T(`Сейчас играют: ${f.d.playing}`, `Playing now: ${f.d.playing}`),
      url: `https://www.roblox.com/games/${f.d.rootPlaceId}`,
      color: f.type === "update" ? 0xa855f7 : 0xf97316,
      thumbnail: icon && icon.imageUrl ? { url: icon.imageUrl } : undefined,
      timestamp: new Date().toISOString(),
    });
  }
}

// ---------- Discord ----------

async function post(webhook, embeds) {
  if (!webhook) return;
  for (let i = 0; i < embeds.length; i += 10) {
    await fetch(webhook, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "AniBlox", embeds: embeds.slice(i, i + 10) }),
    });
  }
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
