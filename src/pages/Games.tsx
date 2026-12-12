import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, gameUrl, hopServer, playRandom, serverLink, type FavGame, type FriendInGame, type GameInfo, type HistoryEntry, type SearchHit, type Server, type ServerPlace } from "../api";
import { openUrl } from "@tauri-apps/plugin-opener";
import { watchInDiscord, unwatchInDiscord, useWatched, isWatchedGame } from "./DiscordHooks";
import { Icon } from "../components/Icon";
import { useStore, type MenuItem } from "../store";

export interface RecentGame {
  placeId: number;
  name: string;
  icon: string;
  creator: string;
  last: number;
  total: number;
  /** every place of this game seen in history */
  places?: number[];
}

/** Play history grouped by game, most recent first; favourites always lead. */
export function recentGames(h: HistoryEntry[], favs: FavGame[] = []): RecentGame[] {
  // one card per game: a game can have several places (lobby, matches), and Roblox moving you
  // between them, or a launch from outside AniBlox, records a different place of the same game
  type Group = Omit<RecentGame, "places"> & { places: Map<number, number>; root: number };
  const groups = new Map<string, Group>();
  for (const e of h) {
    const key = e.universeId ? `u${e.universeId}` : `p${e.placeId}`;
    const g = groups.get(key);
    const dur = Math.max(0, e.end - e.start);
    if (g) {
      g.total += dur;
      g.last = Math.max(g.last, e.end);
      if (!g.icon && e.icon) g.icon = e.icon;
      if (!g.root && e.rootPlaceId) g.root = e.rootPlaceId;
      g.places.set(e.placeId, (g.places.get(e.placeId) ?? 0) + 1);
    } else {
      groups.set(key, {
        placeId: e.placeId, name: e.name || `Place ${e.placeId}`, icon: e.icon, creator: e.creator, last: e.end, total: dur,
        places: new Map([[e.placeId, 1]]), root: e.rootPlaceId || 0,
      });
    }
  }
  const list: RecentGame[] = [...groups.values()]
    .map(({ places, root, ...g }) => {
      // play the start place; without it (older entries) the place played most often
      const placeId = root || [...places.entries()].sort((a, b) => b[1] - a[1])[0][0];
      return { ...g, placeId, places: [...places.keys()] };
    })
    .sort((a, b) => b.last - a.last);
  const ofFav = (f: FavGame) => list.find((g) => g.placeId === f.placeId || g.places?.includes(f.placeId));
  const pinned = favs.map((f) => ofFav(f) ?? { placeId: f.placeId, name: f.name, icon: f.icon, creator: "", last: 0, total: 0 });
  const pinnedIds = new Set(pinned.map((g) => g.placeId));
  return [...pinned, ...list.filter((g) => !pinnedIds.has(g.placeId))];
}

/** Right-click menu of a game: things used now and then. */
export function useGameMenu() {
  const { L, isFavorite, toggleFavorite, toast, fail, showGame, openGame, account, openAvatar } = useStore();
  const watched = useWatched();
  return (g: { placeId: number; name: string; icon: string; universeId?: number }): MenuItem[] => [
    ...(openGame === g.placeId ? [] : [{ label: L("Выбрать сервер", "Pick a server"), icon: "servers", onClick: () => showGame(g.placeId) } as MenuItem]),
    isFavorite(g.placeId)
      ? { label: L("Убрать из избранного", "Remove from favourites"), icon: "star", onClick: () => toggleFavorite(g) }
      : { label: L("В избранное", "Add to favourites"), icon: "star", onClick: () => toggleFavorite(g) },
    isWatchedGame(watched, g)
      ? {
          label: L("Не следить в Discord", "Stop watching in Discord"),
          icon: "discord",
          onClick: () =>
            void unwatchInDiscord({ game: g })
              .then(() => toast(L(`Больше не слежу за «${g.name}»`, `Stopped watching "${g.name}"`), "ok"))
              .catch(fail),
        }
      : {
          label: L("Следить в Discord", "Watch in Discord"),
          icon: "discord",
          onClick: () =>
            void (async () => {
              const universeId = g.universeId || (await api.gameInfo(g.placeId)).universeId;
              await watchInDiscord({ game: { universeId, placeId: g.placeId, name: g.name } });
              toast(L(`Слежу за «${g.name}» в Discord`, `Watching "${g.name}" in Discord`), "ok");
            })().catch(fail),
        },
    ...(account ? [{ label: L("Образ для этой игры", "Look for this game"), icon: "user", onClick: () => openAvatar({ forGame: { placeId: g.placeId, name: g.name } }) } as MenuItem] : []),
    {
      label: L("Ярлык на рабочий стол", "Desktop shortcut"),
      icon: "desktop",
      onClick: () =>
        void api
          .createShortcut(g.placeId, g.name, g.universeId)
          .then(() => toast(L("Ярлык на рабочем столе", "Shortcut is on the desktop"), "ok"))
          .catch(fail),
    },
    {
      label: L("Скопировать ссылку", "Copy link"),
      icon: "copy",
      onClick: () => void navigator.clipboard.writeText(gameUrl(g.placeId)).then(() => toast(L("Ссылка скопирована", "Link copied"), "ok")).catch(fail),
    },
    { label: L("Открыть в браузере", "Open in browser"), icon: "external", onClick: () => void openUrl(gameUrl(g.placeId)).catch(fail) },
  ];
}

export function useFriends() {
  const { account } = useStore();
  const [friends, setFriends] = useState<FriendInGame[]>([]);
  useEffect(() => {
    if (!account) return setFriends([]);
    let alive = true;
    const load = () => void api.friendsInGame().then((f) => alive && setFriends(f)).catch(() => {});
    load();
    const timer = setInterval(load, 60000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [account]);
  return friends;
}

export function FriendCard({ f, i = 0 }: { f: FriendInGame; i?: number }) {
  const { L, fail, settings, update, openMenu, toast, openPeople } = useStore();
  const canJoin = f.placeId > 0 && !!f.jobId;
  // random picks skip friends' servers; marked friends are the exception
  const allowed = !!settings?.joinFriends?.includes(f.id);
  const name = f.displayName || f.name;
  const toggle = () => {
    const list = settings?.joinFriends ?? [];
    void update({ joinFriends: allowed ? list.filter((id) => id !== f.id) : [...list, f.id] }).then(() =>
      toast(allowed ? L(`Случайный сервер больше не закинет к ${name}`, `Random picks won't put you with ${name}`) : L(`Случайный сервер может закинуть к ${name}`, `Random picks may put you with ${name}`), "ok"),
    );
  };
  return (
    <div className={`friend pop hover-sfx ${allowed ? "friend--allowed" : ""}`} style={{ ["--i" as string]: i }} role="button" tabIndex={0}
      onClick={() => openPeople(f.id)}
      onContextMenu={(e) => openMenu(e, [{ label: L("Профиль", "Profile"), icon: "user", onClick: () => openPeople(f.id) }, {
        label: allowed ? L("Не попадать к нему случайно", "Don't land on their server") : L("Можно попадать к нему случайно", "May land on their server"),
        icon: allowed ? "close" : "users",
        onClick: toggle,
      }])}>
      {f.avatar ? <img className="friend__ava" src={f.avatar} alt="" /> : <span className="friend__ava" />}
      {allowed && <span className="friend__mark" title={L("Случайный сервер может закинуть к нему", "Random picks may put you with them")}><Icon name="users" size={11} /></span>}
      <div className="friend__main">
        <span className="strong ellipsis">{name}</span>
        <span className="muted small ellipsis">{f.game || L("в игре", "in a game")}</span>
      </div>
      <button className="btn" disabled={!canJoin} title={canJoin ? undefined : L("Друг скрыл, где играет", "Your friend hides where they play")}
        onClick={(e) => { e.stopPropagation(); void api.launch(serverLink(f.placeId, f.jobId)).catch(fail); }}>
        {L("К другу", "Join")}
      </button>
    </div>
  );
}

export function GameCard({ g, i = 0, onGrab }: { g: RecentGame; i?: number; onGrab?: (e: React.PointerEvent, g: RecentGame) => void }) {
  const { showGame, openMenu, isFavorite } = useStore();
  const menu = useGameMenu();
  return (
    <div className="gcard pop hover-sfx" style={{ ["--i" as string]: i }} onClick={() => showGame(g.placeId)} role="button" tabIndex={0}
      onPointerDown={onGrab && ((e) => onGrab(e, g))}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => openMenu(e, menu(g))}>
      {isFavorite(g.placeId) && <span className="gcard__fav"><Icon name="star" size={13} /></span>}
      <div className="gcard__art">{g.icon ? <img src={g.icon} alt="" draggable={false} /> : <Icon name="games" size={28} />}</div>
      <span className="gcard__name ellipsis">{g.name}</span>
      <CardButtons placeId={g.placeId} />
    </div>
  );
}

export function Games() {
  const { openGame, showGame, L, account, settings } = useStore();
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [find, setFind] = useState("");
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  const friends = useFriends();
  useEffect(() => void api.history().then(setHistory).catch(() => {}), []);
  const games = useMemo(() => recentGames(history, settings?.favorites ?? []), [history, settings?.favorites]);

  // typing a name searches Roblox (after a short pause); a link or an id opens that game
  useEffect(() => {
    const q = find.trim();
    if (!q || /^\d+$/.test(q) || /roblox\.com/i.test(q)) return setHits(null);
    const timer = setTimeout(() => {
      setSearching(true);
      api.searchGames(q).then(setHits).catch(() => setHits([])).finally(() => setSearching(false));
    }, 450);
    return () => clearTimeout(timer);
  }, [find]);

  if (openGame != null) return <GameView placeId={openGame} friends={friends} onBack={() => showGame(null)} />;

  const open = () => {
    const s = find.trim();
    const id = /^\d+$/.test(s) ? Number(s) : Number(s.match(/games\/(\d+)/)?.[1] ?? s.match(/placeId=(\d+)/i)?.[1] ?? NaN);
    if (!id) return;
    setFind("");
    showGame(id);
  };

  return (
    <div className="page">
      <div className="headline headline--row">
        <h1>{L("Игры", "Games")}</h1>
        <form className="search" onSubmit={(e) => { e.preventDefault(); open(); }}>
          <Icon name="search" size={16} />
          <input value={find} onChange={(e) => setFind(e.target.value)} placeholder={L("Найти игру", "Find a game")} spellCheck={false} />
          {find && <button type="button" className="search__x" aria-label="×" onClick={() => setFind("")}>×</button>}
        </form>
      </div>

      {hits !== null && (
        <section>
          {searching && !hits.length ? (
            <div className="loading"><span /><span /><span /></div>
          ) : hits.length === 0 ? (
            <p className="empty">{L("Ничего не нашлось", "Nothing found")}</p>
          ) : (
            <div className="ggrid">{hits.map((h, i) => <HitCard key={h.placeId} h={h} i={i} />)}</div>
          )}
        </section>
      )}

      {hits === null && account && friends.length > 0 && (
        <section>
          <h2 className="section-title">{L("Друзья в игре", "Friends playing")}</h2>
          <div className="friends">{friends.map((f, i) => <FriendCard key={f.id} f={f} i={i} />)}</div>
        </section>
      )}

      {hits === null && <section>
        <h2 className="section-title">{L("Недавние", "Recent")}</h2>
        {games.length === 0 ? (
          <p className="empty">{L("Сыграй во что-нибудь через AniBlox — игры появятся здесь.", "Play something through AniBlox and it shows up here.")}</p>
        ) : (
          <div className="ggrid">{games.map((g, i) => <GameCard key={g.placeId} g={g} i={i} />)}</div>
        )}
      </section>}
    </div>
  );
}

function ServerRow({ s, i, p, onVisible, onJoin }: {
  s: Server; i: number; p: ServerPlace | "…" | "?" | undefined; onVisible: () => void; onJoin: () => void;
}) {
  const { L, lang, account } = useStore();
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !account || p) return;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        onVisible();
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [account, p, onVisible]);
  const fill = s.maxPlayers ? s.playing / s.maxPlayers : 0;
  const known = typeof p === "object";
  return (
    <div ref={ref} className="srv pop" style={{ ["--i" as string]: Math.min(i, 12) }}>
      <div className="srv__players">
        <span className="strong">{s.playing}<span className="muted">/{s.maxPlayers}</span></span>
        <span className="srv__bar"><i style={{ width: `${Math.round(fill * 100)}%` }} /></span>
      </div>
      <span className="srv__stat" title="FPS"><Icon name="gauge" size={14} /> {Math.round(s.fps)}</span>
      <span className={`srv__stat ${known && p.ping > 0 ? pingClass(p.ping) : ""}`}
        title={known && p.ping > 0 ? (p.measured ? L("Твой пинг до сервера", "Your ping to the server") : L("Примерно, по расстоянию до сервера", "Estimated from the distance")) : account ? "" : L("Твой пинг — после входа", "Your ping — after sign-in")}>
        <Icon name="wifi" size={14} /> {known && p.ping > 0 ? `${p.measured ? "" : "~"}${p.ping}` : p === "…" ? <span className="dots" /> : "—"}
      </span>
      <span className="srv__where">
        {known ? (
          <><span className="cc">{p.country}</span> {p.city}{p.km > 0 && <span className="muted"> · {p.km.toLocaleString(lang === "ru" ? "ru-RU" : "en-GB")} {lang === "ru" ? "км" : "km"}</span>}</>
        ) : p === "…" ? (
          <span className="shimmer" />
        ) : p === "?" ? (
          <span className="muted">—</span>
        ) : !account ? (
          <span className="muted small">{L("регион — после входа", "region — after sign-in")}</span>
        ) : null}
      </span>
      <button className="btn" onClick={onJoin}>{L("Зайти", "Join")}</button>
    </div>
  );
}

function pingClass(ms: number): string {
  return ms < 80 ? "ping--good" : ms < 150 ? "ping--ok" : "ping--bad";
}

function short(n: number): string {
  return n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(n);
}

// Hover buttons on a game card: the server list and a straight launch.
function CardButtons({ placeId }: { placeId: number }) {
  const { L, fail, showGame } = useStore();
  return (
    <div className="gcard__btns">
      <button className="gcard__srv" title={L("Выбрать сервер", "Pick a server")} aria-label={L("Выбрать сервер", "Pick a server")}
        onClick={(e) => { e.stopPropagation(); showGame(placeId); }}>
        <Icon name="servers" size={17} />
      </button>
      <button className="gcard__play" title={L("Играть", "Play")} aria-label={L("Играть", "Play")}
        onClick={(e) => { e.stopPropagation(); void playRandom(placeId).catch(fail); }}>
        <Icon name="play" size={18} />
      </button>
    </div>
  );
}

function HitCard({ h, i }: { h: SearchHit; i: number }) {
  const { showGame, openMenu } = useStore();
  const menu = useGameMenu();
  return (
    <div className="gcard pop hover-sfx" style={{ ["--i" as string]: Math.min(i, 14) }} onClick={() => showGame(h.placeId)} role="button" tabIndex={0}
      onContextMenu={(e) => openMenu(e, menu({ placeId: h.placeId, name: h.name, icon: h.icon, universeId: h.universeId }))}>
      <div className="gcard__art">{h.icon ? <img src={h.icon} alt="" /> : <Icon name="games" size={28} />}</div>
      <span className="gcard__name ellipsis">{h.name}</span>
      <span className="gcard__meta"><span className="live-dot" /> {short(h.players)} · 👍 {h.rating}%</span>
      <CardButtons placeId={h.placeId} />
    </div>
  );
}

type Crowd = "few" | "many" | null;

/** Average rank of a server over the chosen criteria (0 = best); servers without a value rank last. */
function rankBy(list: Server[], metrics: Array<(s: Server) => number | null>): Server[] {
  if (!metrics.length) return list;
  const score = new Map<string, number>(list.map((s) => [s.id, 0]));
  for (const m of metrics) {
    const known = list.filter((s) => m(s) != null).sort((a, b) => m(a)! - m(b)!);
    const n = Math.max(known.length - 1, 1);
    known.forEach((s, i) => score.set(s.id, score.get(s.id)! + i / n));
    list.forEach((s) => { if (m(s) == null) score.set(s.id, score.get(s.id)! + 1.2); });
  }
  return [...list].sort((a, b) => score.get(a.id)! - score.get(b.id)!);
}

// The VPN hint shows once per run, not on every game.
let vpnHinted = false;

function GameView({ placeId, friends, onBack }: { placeId: number; friends: FriendInGame[]; onBack: () => void }) {
  const { L, fail, account, toast, openMenu } = useStore();
  const gameMenu = useGameMenu();
  const [info, setInfo] = useState<GameInfo | null>(null);
  const [servers, setServers] = useState<Server[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [listFailed, setListFailed] = useState(false);
  const [crowd, setCrowd] = useState<Crowd>(null);
  const [byPing, setByPing] = useState(false);
  const [byFps, setByFps] = useState(false);
  const [hideFull, setHideFull] = useState(true);
  const [places, setPlaces] = useState<Record<string, ServerPlace | "…" | "?">>({});

  // one retry, then an honest error with a button to try again
  const [infoFailed, setInfoFailed] = useState(false);
  const [infoTry, setInfoTry] = useState(0);
  useEffect(() => {
    let alive = true;
    setInfoFailed(false);
    api.gameInfo(placeId)
      .catch(() => new Promise<GameInfo>((ok, no) => setTimeout(() => api.gameInfo(placeId).then(ok, no), 1500)))
      .then((i) => alive && setInfo(i))
      .catch(() => alive && setInfoFailed(true));
    return () => { alive = false; };
  }, [placeId, infoTry]);

  // Roblox's game traffic going through a VPN is the usual reason for a high ping: say so once.
  useEffect(() => {
    if (vpnHinted) return;
    vpnHinted = true;
    api.netCheck(false).then((r) => {
      if (r.robloxVia) toast(L(`Roblox идёт через VPN «${r.robloxVia}» — пинг выше. Подробнее: Настройки → Сеть`, `Roblox goes through the VPN "${r.robloxVia}" — higher ping. More: Settings → Network`), "info");
    }).catch(() => {});
  }, []);

  // Roblox hands servers out sorted by player count only; the rest is sorted here.
  const order = crowd === "few" ? "Asc" : "Desc";
  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      try {
        setListFailed(false);
        const page = await api.servers(placeId, order, cursor);
        setServers((s) => (cursor ? [...s, ...page.servers] : page.servers));
        setNext(page.next);
      } catch {
        if (!cursor) setServers([]);
        setListFailed(true);
      } finally {
        setLoading(false);
      }
    },
    [placeId, order, fail],
  );
  useEffect(() => void load(null), [load]);

  // Location + ping lookups go through one queue, four at a time (still gentle on Roblox's join API).
  // Rows ask for their server as they scroll into view, so every sort shows locations.
  const queue = useRef<string[]>([]);
  const asked = useRef<Set<string>>(new Set());
  const running = useRef(0);
  const pump = useCallback(() => {
    while (running.current < 4 && queue.current.length) {
      const id = queue.current.shift()!;
      running.current++;
      api
        .serverPlace(placeId, id)
        .then((pl) => setPlaces((p) => ({ ...p, [id]: pl })))
        .catch(() => setPlaces((p) => ({ ...p, [id]: "?" })))
        .finally(() => {
          running.current--;
          pump();
        });
    }
  }, [placeId]);
  const request = useCallback(
    (ids: string[], first = false) => {
      if (!account) return;
      const fresh = ids.filter((id) => !asked.current.has(id));
      if (!fresh.length) return;
      fresh.forEach((id) => asked.current.add(id));
      setPlaces((p) => ({ ...p, ...Object.fromEntries(fresh.map((id) => [id, "…" as const])) }));
      queue.current = first ? [...fresh, ...queue.current] : [...queue.current, ...fresh];
      pump();
    },
    [account, pump],
  );
  const locate = useCallback((list: Server[]) => request(list.slice(0, 40).map((s) => s.id), true), [request]);
  useEffect(() => {
    queue.current = [];
    asked.current = new Set();
    setPlaces({});
    if (account) void api.serversWarmup().catch(() => {});
  }, [placeId, account]);

  const shown = useMemo(() => {
    const list = hideFull ? servers.filter((s) => s.playing < s.maxPlayers) : servers;
    const metrics: Array<(s: Server) => number | null> = [];
    if (byPing) metrics.push((s) => { const p = places[s.id]; return typeof p === "object" && p.ping > 0 ? p.ping : null; });
    if (byFps) metrics.push((s) => (s.fps > 0 ? -s.fps : null));
    if (crowd && metrics.length) metrics.push((s) => (crowd === "few" ? s.playing : -s.playing));
    return rankBy(list, metrics);
  }, [servers, hideFull, crowd, byPing, byFps, places]);

  const togglePing = () => {
    if (!account) {
      toast(L("Твой пинг до серверов виден после входа в аккаунт Roblox", "Your ping to servers needs a Roblox sign-in"), "info");
      return;
    }
    if (!byPing) locate(servers.filter((x) => !hideFull || x.playing < x.maxPlayers));
    setByPing(!byPing);
  };

  const here = friends.filter((f) => f.placeId === placeId || f.rootPlaceId === placeId);
  const join = (jobId: string) => void api.launch(serverLink(placeId, jobId)).catch(fail);

  return (
    <div className="page">
      <button className="back" onClick={onBack}><Icon name="back" size={16} /> {L("Все игры", "All games")}</button>

      <section className="ghead" onContextMenu={(e) => info && openMenu(e, gameMenu({ placeId, name: info.name, icon: info.icon, universeId: info.universeId }))}>
        <div className="ghead__art">{info?.icon ? <img src={info.icon} alt="" /> : <Icon name="games" size={34} />}</div>
        <div className="ghead__main">
          {infoFailed && !info ? (
            <>
              <h1 className="ellipsis">{L("Не удалось загрузить игру", "Couldn't load the game")}</h1>
              <button className="linkbtn" onClick={() => setInfoTry((n) => n + 1)}>{L("Попробовать ещё раз", "Try again")}</button>
            </>
          ) : (
            <>
              <h1 className="ellipsis">{info?.name ?? "…"}</h1>
              {info?.creator && <span className="muted">by {info.creator}</span>}
            </>
          )}
        </div>
        <button className="btn btn--ghost" onClick={() => void hopServer(placeId).catch(fail)}>
          <Icon name="shuffle" size={16} /> {L("Случайный сервер", "Random server")}
        </button>
        <button className="key key--small" onClick={() => void api.launch(String(placeId)).catch(fail)}>
          <Icon name="play" size={18} /> <span>{L("ИГРАТЬ", "PLAY")}</span>
        </button>
      </section>

      {here.length > 0 && (
        <div className="friends">{here.map((f, i) => <FriendCard key={f.id} f={f} i={i} />)}</div>
      )}

      <div className="sbar">
        <div className="seg">
          <button className={`seg__btn ${byPing ? "seg__btn--on" : ""}`} onClick={togglePing}>
            {!account && <Icon name="lock" size={12} />} {L("Низкий пинг", "Low ping")}
          </button>
          <button className={`seg__btn ${byFps ? "seg__btn--on" : ""}`} title={L("Сервер, который меньше всех лагает (FPS самого сервера)", "Least laggy server (the server's own FPS)")}
            onClick={() => setByFps(!byFps)}>{L("Сервер без лагов", "Smooth server")}</button>
          <span className="seg__gap" />
          {([["few", L("Мало людей", "Few players")], ["many", L("Много людей", "Many players")]] as Array<[Crowd, string]>).map(([id, label]) => (
            <button key={id} className={`seg__btn ${crowd === id ? "seg__btn--on" : ""}`} onClick={() => setCrowd(crowd === id ? null : id)}>{label}</button>
          ))}
        </div>
        <label className="check"><input type="checkbox" checked={hideFull} onChange={(e) => setHideFull(e.target.checked)} /> {L("Без полных", "Hide full")}</label>
        <span className="grow" />
        <button className="icon-btn" title={L("Обновить", "Refresh")} aria-label={L("Обновить", "Refresh")} onClick={() => void load(null)}><Icon name="refresh" size={16} /></button>
      </div>

      <div className="servers">
        {shown.map((s, i) => (
          <ServerRow key={s.id} s={s} i={i} p={places[s.id]} onVisible={() => request([s.id])} onJoin={() => join(s.id)} />
        ))}
        {!loading && listFailed && (
          <p className="empty">
            {L("Не удалось загрузить серверы. ", "Couldn't load the servers. ")}
            <button className="linkbtn" onClick={() => void load(null)}>{L("Попробовать ещё раз", "Try again")}</button>
          </p>
        )}
        {!loading && !listFailed && shown.length === 0 && <p className="empty">{L("Серверов не найдено", "No servers found")}</p>}
        {loading && <div className="loading"><span /><span /><span /></div>}
      </div>
      {next && !loading && <button className="btn btn--ghost more" onClick={() => void load(next)}>{L("Ещё серверы", "More servers")}</button>}
    </div>
  );
}
