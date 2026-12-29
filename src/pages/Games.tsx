import { useLiveHistory } from "../history";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { grab, useDragState, useDropTarget } from "../drag";
import { toggleSelect, useSelection } from "../selection";
import { addedGames, addGame, folders, merge, pinnedAt, pinToHome, removeAdded, removeFromFolder, unpin } from "../library";
import { FolderCard } from "./Folders";
import { api, gameUrl, hopServer, playRandom, serverLink, type FavGame, type BlockedUser, type DiscoverGame, type Discovery, type FriendInGame, type GameInfo, type HistoryEntry, type SearchHit, type Server, type ServerAge, type ServerPlace, type Settings } from "../api";
import { openUrl } from "@tauri-apps/plugin-opener";
import { watchInDiscord, unwatchInDiscord, useWatched, isWatchedGame } from "./DiscordHooks";
import { Icon } from "../components/Icon";
import { useStore, type MenuItem } from "../store";
import { sfx } from "../sfx";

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
export function recentGames(h: HistoryEntry[], favs: FavGame[] = [], added: FavGame[] = []): RecentGame[] {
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
  // games dragged onto the Games page and not played yet: after the played ones
  const extra = added
    .filter((a) => !pinnedIds.has(a.placeId) && !ofFav(a))
    .map((a) => ({ placeId: a.placeId, name: a.name, icon: a.icon, creator: "", last: 0, total: 0 }));
  return [...pinned, ...list.filter((g) => !pinnedIds.has(g.placeId)), ...extra];
}

/** Whether a game (any of its places) is in the set: a folder may hold a different place of the same game. */
export const anyOf = (ids: Set<number>, g: RecentGame) => ids.has(g.placeId) || !!g.places?.some((p) => ids.has(p));

/** Right-click menu of a game: things used now and then. */
export function useGameMenu() {
  const { L, isFavorite, toggleFavorite, toast, fail, showGame, openGame, account, openAvatar, settings, update, remember } = useStore();
  const watched = useWatched();
  const pinItem = (g: { placeId: number; name: string; icon: string }): MenuItem[] => {
    if (!settings) return [];
    const at = pinnedAt(settings, { game: g.placeId });
    if (at >= 0) return [{ label: L("Открепить с главной", "Unpin from Home"), icon: "pin", onClick: () => void update(unpin(settings, at), { label: L(`«${g.name}» откреплена с главной`, `"${g.name}" unpinned from Home`) }) }];
    return [{
      label: L("Закрепить на главной", "Pin to Home"), icon: "pin",
      onClick: () => {
        const p = pinToHome(settings, { game: g });
        if (!p) return toast(L("На главной нет свободного места — открепи что-нибудь", "No free place on Home: unpin something first"), "error");
        void update(p, { label: L(`«${g.name}» на главной`, `"${g.name}" is on Home`) });
      },
    }];
  };
  return (g: { placeId: number; name: string; icon: string; universeId?: number }): MenuItem[] => [
    ...pinItem(g),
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
              .then((undo) => remember(L(`Больше не слежу за «${g.name}»`, `Stopped watching "${g.name}"`), undo, () => unwatchInDiscord({ game: g })))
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

// the last list per account: a page opened again shows it at once instead of popping it in later
let friendsSeen: { uid: number; list: FriendInGame[] } | null = null;

export function useFriends() {
  const { account } = useStore();
  const [friends, setFriends] = useState<FriendInGame[]>(() => (account && friendsSeen?.uid === account.id ? friendsSeen.list : []));
  useEffect(() => {
    if (!account) return setFriends([]);
    let alive = true;
    const uid = account.id;
    const load = () =>
      void api.friendsInGame().then((f) => {
        friendsSeen = { uid, list: f };
        if (alive) setFriends(f);
      }).catch(() => {});
    load();
    // nobody looks at a hidden window: friends are asked for again when it's shown
    const timer = setInterval(() => { if (!document.hidden) load(); }, 60000);
    const onShow = () => { if (!document.hidden) load(); };
    document.addEventListener("visibilitychange", onShow);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onShow);
      clearInterval(timer);
    };
  }, [account]);
  return friends;
}

// where friends' servers are: asked once per server, two at a time (Roblox's join API is gentle-only)
const friendPlaces = new Map<string, ServerPlace | null>();
const placeWaiters = new Map<string, Array<(p: ServerPlace | null) => void>>();
const placeQueue: Array<[number, string]> = [];
let placeRunning = 0;
function pumpPlaces() {
  while (placeRunning < 2 && placeQueue.length) {
    const [placeId, job] = placeQueue.shift()!;
    placeRunning++;
    api.serverPlace(placeId, job).then((p) => p, () => null).then((p) => {
      friendPlaces.set(job, p);
      for (const w of placeWaiters.get(job) ?? []) w(p);
      placeWaiters.delete(job);
      placeRunning--;
      pumpPlaces();
    });
  }
}
/** The city and ping of a friend's server (null: unknown, undefined: still asking). */
export function useFriendPlace(f: FriendInGame): ServerPlace | null | undefined {
  const job = f.placeId > 0 ? f.jobId : "";
  const [p, setP] = useState<ServerPlace | null | undefined>(() => (job ? friendPlaces.get(job) : null));
  useEffect(() => {
    if (!job) return setP(null);
    if (friendPlaces.has(job)) return setP(friendPlaces.get(job));
    setP(undefined);
    let alive = true;
    const waiters = placeWaiters.get(job);
    const done = (x: ServerPlace | null) => alive && setP(x);
    if (waiters) waiters.push(done);
    else {
      placeWaiters.set(job, [done]);
      placeQueue.push([f.placeId, job]);
      pumpPlaces();
    }
    return () => { alive = false; };
  }, [job, f.placeId]);
  return p;
}
/** A friend's server place if it was already looked up (the quick search shows it). */
export function knownPlace(job: string): ServerPlace | null | undefined {
  return friendPlaces.get(job);
}
/** "🇩🇪 Frankfurt · 45 ms" for a friend's server. */
export function placeLine(p: ServerPlace, ru: boolean): string {
  const ping = p.ping > 0 ? ` · ${p.measured ? "" : "~"}${p.ping} ${ru ? "мс" : "ms"}` : "";
  return `${p.country} ${p.city}${ping}`;
}

export function FriendCard({ f, i = 0 }: { f: FriendInGame; i?: number }) {
  const { L, lang, fail, settings, update, openMenu, openPeople } = useStore();
  const canJoin = f.placeId > 0 && !!f.jobId;
  const where = useFriendPlace(f);
  // random picks skip friends' servers; marked friends are the exception
  const allowed = !!settings?.joinFriends?.includes(f.id);
  const name = f.displayName || f.name;
  const toggle = () => {
    const list = settings?.joinFriends ?? [];
    void update({ joinFriends: allowed ? list.filter((id) => id !== f.id) : [...list, f.id] }, {
      label: allowed ? L(`Случайный сервер больше не закинет к ${name}`, `Random picks won't put you with ${name}`) : L(`Случайный сервер может закинуть к ${name}`, `Random picks may put you with ${name}`),
    });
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
        {canJoin && (where
          ? <span className="friend__where small">
              <span className="cc">{where.country}</span>
              <span className="friend__city">{where.city}</span>
              {where.ping > 0 && <span className={`friend__ping ${pingClass(where.ping)}`}>{where.measured ? "" : "~"}{where.ping} {lang === "ru" ? "мс" : "ms"}</span>}
            </span>
          : where === undefined ? <span className="shimmer friend__wait" /> : null)}
      </div>
      <button className="btn" disabled={!canJoin} title={canJoin ? undefined : L("Друг скрыл, где играет", "Your friend hides where they play")}
        onClick={(e) => { e.stopPropagation(); void api.launch(serverLink(f.placeId, f.jobId)).catch(fail); }}>
        {L("К другу", "Join")}
      </button>
    </div>
  );
}

export function GameCard({ g, i = 0, from, extraMenu, drop, pinned }: {
  g: RecentGame; i?: number; from?: string;
  extraMenu?: MenuItem[];
  /** drop target key: another game held over this one makes a folder */
  drop?: string;
  pinned?: boolean;
}) {
  const { showGame, openMenu, isFavorite } = useStore();
  const menu = useGameMenu();
  const d = useDragState();
  const picked = useSelection();
  const sel = picked.has(g.placeId);
  return (
    <div className={`gcard pop hover-sfx ${sel ? "gcard--sel" : ""} ${drop && d?.over === drop ? (d.merge ? "gcard--merge" : "gcard--over") : ""}`} style={{ ["--i" as string]: i }}
      // Ctrl+click picks the game (several can be dragged or handled at once); a plain click opens it
      onClick={(e) => { if (e.ctrlKey || e.metaKey) { e.stopPropagation(); toggleSelect(g); sfx.tab(); } else showGame(g.placeId); }}
      role="button" tabIndex={0} data-drop={drop}
      onPointerDown={(e) => {
        if (e.ctrlKey || e.metaKey) return;
        const more = sel ? [...picked.values()].filter((x) => x.placeId !== g.placeId) : undefined;
        grab(e, { kind: "game", game: { placeId: g.placeId, name: g.name, icon: g.icon }, from, more: more?.length ? more : undefined });
      }}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => openMenu(e, [...(extraMenu ?? []), ...menu(g)])}>
      {isFavorite(g.placeId) && <span className="gcard__fav"><Icon name="star" size={13} /></span>}
      {pinned && <span className="gcard__pin" title="📌"><Icon name="pin" size={12} /></span>}
      <div className="gcard__art">{g.icon ? <img src={g.icon} alt="" draggable={false} /> : <Icon name="games" size={28} />}</div>
      <span className="gcard__name ellipsis">{g.name}</span>
      <CardButtons placeId={g.placeId} />
    </div>
  );
}

/** A recent game on the Games page: another game dropped on it makes a folder of the two. */
function RecentCard({ g, i }: { g: RecentGame; i: number }) {
  const { L, settings, update } = useStore();
  const key = `g:${g.placeId}`;
  useDropTarget(key, {
    accepts: (it) => it.kind === "game" && it.game.placeId !== g.placeId,
    // hold the game over this one: both wobble, and letting go makes a folder
    merges: true,
    onlyMerge: true,
    onDrop: (it, isMerge) => {
      if (!settings || !isMerge) return;
      const p = merge(settings, { game: { placeId: g.placeId, name: g.name, icon: g.icon } }, it, L);
      if (!p.folders) return;
      sfx.play();
      void update({ folders: p.folders }, { label: L("Папка готова — она наверху", "Folder made — it's at the top") });
    },
  });
  // added by hand and not played yet: it can be taken off the list again
  const added = !!settings && g.last === 0 && addedGames(settings).some((x) => x.placeId === g.placeId);
  const extra = added ? [{ label: L("Убрать из «Игр»", "Remove from Games"), icon: "close", onClick: () => settings && void update(removeAdded(settings, g.placeId) as Partial<Settings>, { label: L(`«${g.name}» убрана из «Игр»`, `"${g.name}" removed from Games`) }) }] : undefined;
  return <GameCard g={g} i={i} drop={key} extraMenu={extra} />;
}

let pendingFind: string | null = null;
/** Searches Roblox on the Games page (from the quick search). */
export function searchGamesFor(q: string) {
  pendingFind = q;
  window.dispatchEvent(new CustomEvent("aniblox:find", { detail: q }));
}

export function Games() {
  const { openGame, showGame, L, account, settings, update } = useStore();
  const shownIds = useRef<Set<number>>(new Set());
  // a game carried out of a folder (or off Home) and dropped anywhere on this page comes out of it
  const drag = useDragState();
  // any game dropped anywhere on this page (out of a folder, off Home, from search) is listed here
  // from then on, even before it's played; out of a folder or off Home it moves, not copies
  useDropTarget("games-page", {
    accepts: (it) => it.kind === "game" && (!!it.from?.startsWith("folder:") || !!it.from?.startsWith("slot:") || !shownIds.current.has(it.game.placeId)),
    onDrop: (it) => {
      if (!settings || it.kind !== "game") return;
      sfx.play();
      const all = [it.game, ...(it.more ?? [])];
      // each step works on the result of the one before (the patches touch the same lists)
      let cur = settings;
      let patch: Partial<Settings> = {};
      const apply = (p: Partial<Settings>) => { patch = { ...patch, ...p }; cur = { ...cur, ...p }; };
      if (it.from?.startsWith("folder:")) for (const g of all) apply(removeFromFolder(cur, it.from.slice(7), g.placeId) as Partial<Settings>);
      if (it.from?.startsWith("slot:")) apply(unpin(cur, Number(it.from.slice(5))) as Partial<Settings>);
      for (const g of all) if (!shownIds.current.has(g.placeId)) apply(addGame(cur, g) as Partial<Settings>);
      const what = all.length > 1 ? L(`${all.length} игр`, `${all.length} games`) : `«${it.game.name}»`;
      void update(patch, { label: it.from?.startsWith("folder:") ? L(`${what}: из папки в «Игры»`, `${what}: out of the folder`) : L(`${what} в «Играх»`, `${what} in Games`) });
    },
  });
  // the game being played is in "recent" from the moment you join
  const { history } = useLiveHistory();
  const [find, setFind] = useState(() => { const q = pendingFind ?? ""; pendingFind = null; return q; });
  useEffect(() => {
    const on = (e: Event) => { setFind((e as CustomEvent<string>).detail); pendingFind = null; };
    window.addEventListener("aniblox:find", on);
    return () => window.removeEventListener("aniblox:find", on);
  }, []);
  const [hits, setHits] = useState<SearchHit[] | null>(null);
  const [searching, setSearching] = useState(false);
  // AniBlox Mini stays as it was: no Discover there
  const mini = !!settings?.mini;
  const [tabPick, setTab] = useState<"mine" | "discover">(() => (sessionStorage.getItem("aniblox.gamesTab") === "discover" ? "discover" : "mine"));
  const tab = mini ? "mine" : tabPick;
  useEffect(() => sessionStorage.setItem("aniblox.gamesTab", tabPick), [tabPick]);
  const friends = useFriends();
  // the friends block came in after the page opened: it unfolds instead of jumping the rest down
  const friendsLate = useRef(friends.length === 0);
  const games = useMemo(() => recentGames(history, settings?.favorites ?? [], addedGames(settings)), [history, settings]);
  const fs = folders(settings);
  const inFolders = new Set(fs.flatMap((f) => f.games.map((g) => g.placeId)));
  const loose = games.filter((g) => !anyOf(inFolders, g));
  shownIds.current = new Set(loose.flatMap((g) => [g.placeId, ...(g.places ?? [])]));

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

  const outOver = drag?.over === "games-page";
  return (
    <div className={`page ${drag && drag.item.kind === "game" && drag.item.from?.startsWith("folder:") && !drag.end ? "page--takes" : ""} ${outOver ? "page--takes-over" : ""}`} data-drop="games-page">
      <div className="headline headline--row">
        <div className="headline__left">
        <h1>{L("Игры", "Games")}</h1>
        {!mini && <div className="seg">
          <button className={`seg__btn ${tab === "mine" ? "seg__btn--on" : ""}`} onClick={() => setTab("mine")}>{L("Мои", "Mine")}</button>
          <button className={`seg__btn ${tab === "discover" ? "seg__btn--on" : ""}`} onClick={() => setTab("discover")}><Icon name="star" size={13} /> {L("Обзор", "Discover")}</button>
        </div>}
        </div>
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

      {hits === null && tab === "discover" && <Discover />}

      {hits === null && tab === "mine" && fs.length > 0 && (
        <section>
          <h2 className="section-title">{L("Папки", "Folders")}</h2>
          <div className="ggrid">{fs.map((f, i) => <FolderCard key={f.id} f={f} i={i} />)}</div>
        </section>
      )}

      {hits === null && tab === "mine" && account && friends.length > 0 && (
        <section className={friendsLate.current ? "unfold" : undefined} onAnimationEnd={(e) => { if (e.target === e.currentTarget) e.currentTarget.classList.remove("unfold"); }}>
          <div>
            <h2 className="section-title">{L("Друзья в игре", "Friends playing")}</h2>
            <div className="friends">{friends.map((f, i) => <FriendCard key={f.id} f={f} i={i} />)}</div>
          </div>
        </section>
      )}

      {hits === null && tab === "mine" && <section>
        <h2 className="section-title">{L("Недавние", "Recent")}</h2>
        {games.length === 0 ? (
          <p className="empty">{L("Здесь появляются игры, запущенные через AniBlox.", "Games launched through AniBlox appear here.")}</p>
        ) : (
          <div className="ggrid">{loose.map((g, i) => <RecentCard key={g.placeId} g={g} i={i} />)}</div>
        )}
      </section>}
    </div>
  );
}

/** "12 мин", "3 ч", "2 д" since the server started. */
function uptime(iso: string, ru: boolean) {
  const min = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
  if (min < 60) return `${min} ${ru ? "мин" : "min"}`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h} ${ru ? "ч" : "h"}`;
  return `${Math.floor(h / 24)} ${ru ? "д" : "d"}`;
}

function ServerRow({ s, i, p, age, latest, bl, onVisible, onJoin }: {
  s: Server; i: number; p: ServerPlace | "…" | "?" | undefined; age?: ServerAge; latest: number; bl?: BlockedUser[]; onVisible: () => void; onJoin: () => void;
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
      <span className={`srv__stat srv__age ${age && latest > age.version ? "srv__age--old" : ""}`}
        title={age ? (latest > age.version ? L(`Работает ${uptime(age.firstSeen, true)} · старая версия игры`, `Up ${uptime(age.firstSeen, false)} · old game version`) : L(`Работает ${uptime(age.firstSeen, true)}`, `Up ${uptime(age.firstSeen, false)}`)) : L("Время работы неизвестно", "Uptime unknown")}>
        <Icon name="clock" size={14} /> {age ? uptime(age.firstSeen, lang === "ru") : "—"}
      </span>
      <span className={`srv__stat ${known && p.ping > 0 ? pingClass(p.ping) : ""}`}
        title={known && p.ping > 0 ? (p.measured ? L("Пинг до сервера", "Ping to the server") : L("Примерно, по расстоянию до сервера", "Estimated from the distance")) : account ? "" : L("Пинг — после входа", "Ping — after sign-in")}>
        <Icon name="wifi" size={14} /> {known && p.ping > 0 ? `${p.measured ? "" : "~"}${p.ping}` : p === "…" ? <span className="dots" /> : "—"}
      </span>
      <span className="srv__where">
        {bl?.length ? (
          <span className="srv__blocked" title={L(`Возможно, здесь: ${bl.map((b) => b.displayName || b.name).join(", ")} (по аватарке)`, `May be here: ${bl.map((b) => b.displayName || b.name).join(", ")} (by avatar)`)}>
            <Icon name="close" size={11} /> {bl.length === 1 ? (bl[0].displayName || bl[0].name) : L(`${bl.length} из чёрного списка`, `${bl.length} blocked`)}
          </span>
        ) : null}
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

/** A suggested game: like a search hit, plus why it's here and "not interested". */
function PickCard({ g, i, onHide }: { g: DiscoverGame; i: number; onHide?: () => void }) {
  const { showGame, openMenu, lang, L } = useStore();
  const menu = useGameMenu();
  const why = lang === "ru" ? g.whyRu : g.whyEn;
  return (
    <div className="gcard pick pop hover-sfx" style={{ ["--i" as string]: Math.min(i, 14) }} onClick={() => showGame(g.placeId)} role="button" tabIndex={0}
      onPointerDown={(e) => grab(e, { kind: "game", game: { placeId: g.placeId, name: g.name, icon: g.icon } })}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => openMenu(e, menu({ placeId: g.placeId, name: g.name, icon: g.icon, universeId: g.universeId }))}>
      <div className="gcard__art">{g.icon ? <img src={g.icon} alt="" draggable={false} loading="lazy" /> : <Icon name="games" size={28} />}</div>
      {onHide && <button className="pick__x" title={L("Не интересно", "Not interested")} aria-label={L("Не интересно", "Not interested")} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); onHide(); }}>×</button>}
      <span className="gcard__name ellipsis">{g.name}</span>
      <span className="gcard__meta"><span className="live-dot" /> {short(g.players)} · 👍 {g.rating}%</span>
      {why && <span className="pick__why ellipsis" title={why}>{why}</span>}
      <CardButtons placeId={g.placeId} />
    </div>
  );
}

const GENRE_RU: Record<string, string> = {
  "Action": "Экшен", "Adventure": "Приключения", "Shooter": "Шутеры", "Simulation": "Симуляторы", "Survival": "Выживание", "Strategy": "Стратегии",
  "Puzzle": "Головоломки", "Sports & Racing": "Спорт и гонки", "Obby & Platformer": "Обби", "Party & Casual": "Казуальные", "Roleplay & Avatar Sim": "Ролевые",
  "Entertainment": "Развлечения", "Shopping": "Шопинг", "Social": "Общение", "Education": "Обучение", "Utility & Other": "Другое",
};

let discoverCache: Discovery | null = null;

/** Games → Discover: suggestions from your history, hidden gems, and every chart with filters. */
function Discover() {
  const { L, lang, fail, remember } = useStore();
  const [d, setD] = useState<Discovery | null>(discoverCache);
  const [err, setErr] = useState<string | null>(null);
  const [genre, setGenre] = useState<string>("");
  const [sort, setSort] = useState<"players" | "rating">("players");
  const [minOnline, setMinOnline] = useState(0);
  const [more, setMore] = useState(24);
  const load = useCallback((force = false) => {
    if (discoverCache && !force) return;
    setErr(null);
    api.discover().then((v) => { discoverCache = v; setD(v); }).catch((e) => setErr(String(e)));
  }, []);
  useEffect(() => load(), [load]);
  const g = (s: string) => (lang === "ru" ? GENRE_RU[s] ?? s : s);
  const hide = (id: number) => {
    const was = d;
    const name = [...(d?.forYou ?? []), ...(d?.gems ?? []), ...(d?.all ?? [])].find((x) => x.universeId === id)?.name ?? "";
    const drop = () => {
      void api.discoverHide(id).catch(fail);
      setD((cur) => {
        if (!cur) return cur;
        const next = { ...cur, forYou: cur.forYou.filter((x) => x.universeId !== id), gems: cur.gems.filter((x) => x.universeId !== id), all: cur.all.filter((x) => x.universeId !== id) };
        discoverCache = next;
        return next;
      });
    };
    drop();
    // undo puts the card back where it was
    remember(L(`«${name}» больше не предлагается`, `"${name}" won't be suggested`), async () => {
      await api.discoverUnhide(id);
      if (was) { discoverCache = was; setD(was); }
    }, drop);
  };
  if (err) return <section><p className="empty">{err} <button className="linkbtn" onClick={() => load(true)}>{L("Повторить", "Retry")}</button></p></section>;
  if (!d) return <section><div className="loading"><span /><span /><span /></div></section>;

  const genres = [...new Set(d.all.map((x) => x.genre).filter(Boolean))].sort((a, b) => d.all.filter((x) => x.genre === b).length - d.all.filter((x) => x.genre === a).length);
  const list = d.all
    .filter((x) => (!genre || x.genre === genre) && x.players >= minOnline)
    .sort((a, b) => (sort === "players" ? b.players - a.players : b.rating - a.rating || b.players - a.players));
  const asPick = (x: DiscoverGame | Omit<DiscoverGame, "whyRu" | "whyEn">): DiscoverGame => ({ whyRu: "", whyEn: "", ...x });

  return (
    <>
      <section>
        <div className="tile__head">
          <h2 className="section-title">{d.fromHistory ? L("Для вас", "For you") : L("Популярное сейчас", "Popular right now")}</h2>
          <button className="linkbtn" onClick={() => { discoverCache = null; setD(null); load(true); }}>{L("Обновить", "Refresh")}</button>
        </div>
        {d.fromHistory && d.taste.length > 0 && <p className="muted small disc__taste">{L("По вашим играм: ", "From your games: ")}{d.taste.map(g).join(" · ")}</p>}
        {!d.fromHistory && <p className="muted small disc__taste">{L("Поиграйте через AniBlox — подборка подстроится под ваши любимые жанры.", "Play through AniBlox — suggestions will follow your favourite genres.")}</p>}
        <div className="ggrid">{d.forYou.map((x, i) => <PickCard key={x.universeId} g={x} i={i} onHide={() => hide(x.universeId)} />)}</div>
      </section>

      {d.gems.length > 0 && <section>
        <h2 className="section-title">{L("Скрытые жемчужины", "Hidden gems")}</h2>
        <p className="muted small disc__taste">{L("Высокий рейтинг, но пока мало игроков", "Highly rated, but not many players yet")}</p>
        <div className="ggrid">{d.gems.map((x, i) => <PickCard key={x.universeId} g={x} i={i} onHide={() => hide(x.universeId)} />)}</div>
      </section>}

      <section>
        <h2 className="section-title">{L("Все игры из подборок Roblox", "All games from Roblox's charts")} <span className="muted">· {list.length}</span></h2>
        <div className="disc__filters">
          <div className="vmod__cats">
            <button className={`vchip ${!genre ? "vchip--on" : ""}`} onClick={() => setGenre("")}>{L("Все жанры", "All genres")}</button>
            {genres.map((x) => <button key={x} className={`vchip ${genre === x ? "vchip--on" : ""}`} onClick={() => { setGenre(x); setMore(24); }}>{g(x)}</button>)}
          </div>
          <div className="row disc__sort">
            <div className="seg">
              <button className={`seg__btn ${sort === "players" ? "seg__btn--on" : ""}`} onClick={() => setSort("players")}>{L("По онлайну", "By players")}</button>
              <button className={`seg__btn ${sort === "rating" ? "seg__btn--on" : ""}`} onClick={() => setSort("rating")}>{L("По рейтингу", "By rating")}</button>
            </div>
            <div className="seg">
              {[0, 1000, 10000, 100000].map((n) => (
                <button key={n} className={`seg__btn ${minOnline === n ? "seg__btn--on" : ""}`} onClick={() => setMinOnline(n)}>{n === 0 ? L("Любой онлайн", "Any online") : `${short(n)}+`}</button>
              ))}
            </div>
          </div>
        </div>
        {list.length === 0 ? <p className="empty">{L("Под эти фильтры ничего нет", "Nothing matches these filters")}</p> : (
          <div className="ggrid" key={`${genre}|${sort}|${minOnline}`}>{list.slice(0, more).map((x, i) => <PickCard key={x.universeId} g={asPick(x)} i={i % 24} onHide={() => hide(x.universeId)} />)}</div>
        )}
        {list.length > more && <button className="btn btn--ghost hist__more" onClick={() => setMore((n) => n + 48)}>{L(`Показать ещё (${list.length - more})`, `Show more (${list.length - more})`)}</button>}
      </section>
    </>
  );
}

function HitCard({ h, i }: { h: SearchHit; i: number }) {
  const { showGame, openMenu } = useStore();
  const menu = useGameMenu();
  return (
    <div className="gcard pop hover-sfx" style={{ ["--i" as string]: Math.min(i, 14) }} onClick={() => showGame(h.placeId)} role="button" tabIndex={0}
      onPointerDown={(e) => grab(e, { kind: "game", game: { placeId: h.placeId, name: h.name, icon: h.icon } })}
      onDragStart={(e) => e.preventDefault()}
      onContextMenu={(e) => openMenu(e, menu({ placeId: h.placeId, name: h.name, icon: h.icon, universeId: h.universeId }))}>
      <div className="gcard__art">{h.icon ? <img src={h.icon} alt="" draggable={false} /> : <Icon name="games" size={28} />}</div>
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
  const [fresh, setFresh] = useState(false);
  const [ages, setAges] = useState<Record<string, ServerAge>>({});
  const [hideFull, setHideFull] = useState(true);
  const [places, setPlaces] = useState<Record<string, ServerPlace | "…" | "?">>({});
  // people from the account's block list who may be on a server (asked as rows come into view)
  const [blockedOn, setBlockedOn] = useState(0);
  const [blocked, setBlocked] = useState<Record<string, BlockedUser[]>>({});
  const [hideBlocked, setHideBlocked] = useState(true);
  useEffect(() => {
    if (!account) return setBlockedOn(0);
    let alive = true;
    api.blockedCount().then((n) => alive && setBlockedOn(n)).catch(() => {});
    return () => { alive = false; };
  }, [account]);
  const blAsked = useRef<Set<string>>(new Set());
  const blQueue = useRef<string[]>([]);
  const blRunning = useRef(0);
  const blPump = useCallback(() => {
    while (blRunning.current < 3 && blQueue.current.length) {
      const id = blQueue.current.shift()!;
      blRunning.current++;
      api.serverBlocked(id)
        .then((hits) => hits.length && setBlocked((b) => ({ ...b, [id]: hits })))
        .catch(() => {})
        .finally(() => { blRunning.current--; blPump(); });
    }
  }, []);
  const checkBlocked = useCallback((id: string) => {
    if (!blockedOn || blAsked.current.has(id)) return;
    blAsked.current.add(id);
    blQueue.current.push(id);
    blPump();
  }, [blockedOn, blPump]);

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
        // uptime and place version: one extra request per 50 servers, quietly skipped if it fails
        void api.serverAges(placeId, page.servers.map((x) => x.id))
          .then((list) => setAges((a) => { const n = { ...(cursor ? a : {}) }; for (const x of list) n[x.id] = x; return n; }))
          .catch(() => {});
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
    blQueue.current = [];
    blAsked.current = new Set();
    setBlocked({});
    setPlaces({});
    setAges({});
    if (account) void api.serversWarmup().catch(() => {});
  }, [placeId, account]);

  const latest = useMemo(() => Object.values(ages).reduce((m, a) => Math.max(m, a.version), 0), [ages]);
  const shown = useMemo(() => {
    const list = servers.filter((s) => (!hideFull || s.playing < s.maxPlayers) && (!hideBlocked || !blocked[s.id]));
    const metrics: Array<(s: Server) => number | null> = [];
    if (fresh) metrics.push((s) => { const a = ages[s.id]; return a ? Date.now() - Date.parse(a.firstSeen) : null; });
    if (byPing) metrics.push((s) => { const p = places[s.id]; return typeof p === "object" && p.ping > 0 ? p.ping : null; });
    if (byFps) metrics.push((s) => (s.fps > 0 ? -s.fps : null));
    if (crowd && metrics.length) metrics.push((s) => (crowd === "few" ? s.playing : -s.playing));
    return rankBy(list, metrics);
  }, [servers, hideFull, hideBlocked, blocked, crowd, byPing, byFps, fresh, ages, places]);

  const togglePing = () => {
    if (!account) {
      toast(L("Пинг до серверов виден после входа в аккаунт Roblox", "Ping to servers needs a Roblox sign-in"), "info");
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
          <button className={`seg__btn ${fresh ? "seg__btn--on" : ""}`} title={L("Недавно запущенные серверы — с последней версией игры", "Recently started servers — on the latest game version")}
            onClick={() => setFresh(!fresh)}>{L("Свежие", "Fresh")}</button>
          <span className="seg__gap" />
          {([["few", L("Мало людей", "Few players")], ["many", L("Много людей", "Many players")]] as Array<[Crowd, string]>).map(([id, label]) => (
            <button key={id} className={`seg__btn ${crowd === id ? "seg__btn--on" : ""}`} onClick={() => setCrowd(crowd === id ? null : id)}>{label}</button>
          ))}
        </div>
        <label className="check"><input type="checkbox" checked={hideFull} onChange={(e) => setHideFull(e.target.checked)} /> {L("Без полных", "Hide full")}</label>
        {blockedOn > 0 && (
          <label className="check" title={L("Серверы, где, возможно, есть кто-то из вашего чёрного списка Roblox (по аватарке — у одинаковых стандартных аватаров бывают совпадения)", "Servers where someone from your Roblox block list may be (by avatar — identical default avatars can match)")}>
            <input type="checkbox" checked={hideBlocked} onChange={(e) => setHideBlocked(e.target.checked)} /> {L("Без людей из чёрного списка", "Skip servers with people I blocked")}
          </label>
        )}
        <span className="grow" />
        <button className="icon-btn" title={L("Обновить", "Refresh")} aria-label={L("Обновить", "Refresh")} onClick={() => void load(null)}><Icon name="refresh" size={16} /></button>
      </div>

      <div className="servers">
        {shown.map((s, i) => (
          <ServerRow key={s.id} s={s} i={i} p={places[s.id]} age={ages[s.id]} latest={latest} bl={blocked[s.id]}
            onVisible={() => { request([s.id]); checkBlocked(s.id); }} onJoin={() => join(s.id)} />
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
