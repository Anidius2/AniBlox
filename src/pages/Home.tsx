import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useLiveHistory } from "../history";
import { api, errText, hopServer, playRandom, serverLink, type FavGame, type FlagStore, type HistoryEntry } from "../api";
import { anyOf, FriendCard, GameCard, recentGames, useFriends, useGameMenu, type RecentGame } from "./Games";
import { FolderCard } from "./Folders";
import { useDragState, useDropTarget, type DragItem } from "../drag";
import { folders, merge, placeAt, slots, type Folder } from "../library";
import { sfx } from "../sfx";
import { Icon } from "../components/Icon";
import { Brandmark } from "../components/Blocks";
import { isBusy, phaseText, useStore } from "../store";

export function Home() {
  const { t, L, status, launch, fail, toast, go, refreshStatus, settings, update, account, showGame, openMenu, heroImage } = useStore();
  const gameMenu = useGameMenu();
  const [link, setLink] = useState("");
  const [flags, setFlags] = useState<FlagStore | null>(null);
  const [checking, setChecking] = useState(false);
  const friends = useFriends();
  const friendsLate = useRef(friends.length === 0);
  const busy = isBusy(launch);
  const pct = launch.progress != null ? Math.round(launch.progress * 100) : null;

  // the game being played is in "recent" from the moment you join
  const { history, session } = useLiveHistory();
  useEffect(() => {
    api.flagsGet().then(setFlags).catch(() => {});
    const off = listen("fflags", () => void api.flagsGet().then(setFlags).catch(() => {}));
    return () => void off.then((f) => f());
  }, []);

  const play = async (l?: string) => {
    try {
      await api.launch(l);
      if (l) setLink("");
    } catch (e) {
      fail(e);
    }
  };

  const check = async () => {
    setChecking(true);
    try {
      const u = await api.checkUpdate();
      toast(u.upToDate ? `${t("home.upToDate")} (${u.latest})` : `${t("home.updateReady")} (${u.latest})`, u.upToDate ? "ok" : "info");
      void refreshStatus();
    } catch (e) {
      fail(e);
    } finally {
      setChecking(false);
    }
  };

  const switchProfile = async (name: string) => {
    if (!flags) return;
    try {
      setFlags(await api.flagsSave({ ...flags, active: name }));
    } catch (e) {
      fail(e);
    }
  };

  const pad = usePointerGlow(settings?.animations ?? true);
  const allRecent = recentGames(history, settings?.favorites ?? []);
  const hero = settings?.heroGame ?? null;
  const setHero = (g: FavGame | null) => void update({ heroGame: g }).catch(fail);
  const drag = useDragState();
  useDropTarget("pad", {
    accepts: (it) => it.kind === "game",
    onDrop: (it) => {
      if (it.kind !== "game") return;
      sfx.play();
      const base = { placeId: it.game.placeId, name: it.game.name, icon: it.game.icon };
      setHero(base);
      // the wide cover comes a moment later; without it the panel just shows the icon
      const cover = (left: number): Promise<void> =>
        api.gameThumbnail(base.placeId).then((thumb) => update({ heroGame: { ...base, thumb } }, { silent: true })).catch(() =>
          left > 0 ? new Promise((r) => setTimeout(r, 1500)).then(() => cover(left - 1)) : undefined);
      void cover(2);
    },
  });
  // the Home row: pinned games and folders keep their places, the rest fill up with recent games
  const pinned = slots(settings);
  const fs = folders(settings);
  const pinnedIds = new Set(pinned.flatMap((p) => (p && "game" in p ? [p.game.placeId] : [])));
  // games put in a folder live in the folder, not loose among recent ones
  const inFolders = new Set(fs.flatMap((f) => f.games.map((g) => g.placeId)));
  const fill = allRecent.filter((g) => !anyOf(pinnedIds, g) && !anyOf(inFolders, g));
  let next = 0;
  const cells = pinned.map((p, i) => {
    if (p && "game" in p) {
      const r = allRecent.find((g) => g.placeId === p.game.placeId || g.places?.includes(p.game.placeId));
      return { i, pin: true as const, game: r ?? { ...p.game, creator: "", last: 0, total: 0 } as RecentGame };
    }
    if (p && "folder" in p) {
      const f = fs.find((x) => x.id === p.folder);
      if (f) return { i, pin: true as const, folder: f };
    }
    const g = fill[next++];
    return g ? { i, pin: false as const, game: g } : { i, pin: false as const };
  });
  const anything = cells.some((c) => "game" in c || "folder" in c);
  // the player's own panel picture always wins; otherwise the dropped game's cover fills the panel
  const cover = !heroImage && hero?.thumb ? hero.thumb : null;
  const bg = heroImage || cover;
  const playHero = () => {
    sfx.play();
    if (hero) void playRandom(hero.placeId).catch(fail);
    else void play();
  };
  const playing = !!(status?.robloxPlaying ?? status?.robloxRunning);
  // in a game: that game and its server; otherwise the game played last
  const now = playing && session?.status === "playing" && session.placeId ? session : null;
  const last: Pick<HistoryEntry, "placeId" | "name" | "icon" | "universeId" | "rootPlaceId" | "jobId" | "privateServer"> | undefined = now
    ? { placeId: now.placeId, name: now.game?.name ?? "", icon: now.game?.icon ?? "", universeId: now.universeId, rootPlaceId: 0, jobId: now.jobId, privateServer: now.privateServer }
    : history[0];

  return (
    <div className="home">
      <section className={`pad ${bg ? "pad--image" : ""} ${cover ? "pad--cover" : ""} ${drag && !drag.end && drag.item.kind === "game" ? "pad--target" : ""} ${drag?.over === "pad" ? "pad--drop" : ""}`} ref={pad} data-drop="pad"
        style={bg ? { backgroundImage: `url(${bg})` } : undefined}
        onContextMenu={hero ? (e) => openMenu(e, [{ label: L("Убрать игру с панели", "Remove the game from the panel"), icon: "close", onClick: () => setHero(null) }]) : undefined}>
        <div className="pad__glow" aria-hidden="true" />
        <div className="pad__art" aria-hidden="true">
          {hero ? (
            <span className="pad__mark pad__game" key={hero.placeId}>{hero.icon ? <img src={hero.icon} alt="" /> : <Icon name="games" size={60} />}</span>
          ) : (
            <span className="pad__mark"><Brandmark big /></span>
          )}
          <i className="cube cube--b" />
          <i className="cube cube--c" />
        </div>
        <div className="pad__body">
          {hero ? (
            <span className="pad__chip pop" key={hero.placeId}>
              <span className="ellipsis">{hero.name}</span>
              <button className="pad__chip-x" aria-label={L("Убрать игру", "Remove the game")} onClick={() => setHero(null)}><Icon name="close" size={12} /></button>
            </span>
          ) : (
            <span className="eyebrow">{playing ? t("home.running") : L("Готов к игре", "Ready to play")}</span>
          )}
          <h1 className="pad__title">{L("Погнали", "Let's go")}<span className="accent">.</span></h1>

          <button className={`key ${busy ? "key--busy" : ""}`} disabled={busy} onClick={playHero}>
            <Icon name="play" size={24} />
            <span>{busy ? t("home.busy") : t("home.play")}</span>
          </button>

          {busy && (
            <div className="pad__progress">
              <div className="pad__progress-text"><span>{phaseText(t, launch)}</span><button className="linkbtn pad__cancel" onClick={() => void api.launchCancel()}>{L("Отменить", "Cancel")}</button></div>
              <div className={`bar ${pct == null ? "bar--busy" : ""}`}><div className="bar__fill" style={{ width: `${pct ?? 35}%` }} /></div>
            </div>
          )}
          {launch.phase === "error" && launch.error && <p className="pad__error">{errText(launch.error)}</p>}
        </div>
      </section>

      <div className="side">
        <section className="tile mini-x">
          <h2 className="tile__title"><Icon name="link" size={17} /> {t("home.join")}</h2>
          <form className="join" onSubmit={(e) => { e.preventDefault(); if (link.trim()) void play(link); }}>
            <input className="input" value={link} onChange={(e) => setLink(e.target.value)} placeholder={t("home.joinPh")} spellCheck={false} />
            <div className="join__row">
            {plainGame(link) && (
              <button type="button" className="btn btn--ghost btn--icon pop" title={L("Выбрать сервер", "Pick a server")} aria-label={L("Выбрать сервер", "Pick a server")}
                onClick={() => { const id = plainGame(link)!; setLink(""); showGame(id); }}>
                <Icon name="servers" size={17} />
              </button>
            )}
            <button className="btn" disabled={busy || !link.trim()}>{t("home.joinBtn")} →</button>
            </div>
          </form>
        </section>

        <section className="tile mini-x">
          <div className="tile__head">
            <h2 className="tile__title"><Icon name="flags" size={17} /> {t("home.profile")}</h2>
            <button className="linkbtn" onClick={() => go("flags")}>{L("Изменить", "Edit")} →</button>
          </div>
          {flags && (
            <div className="profiles">
              {Object.keys(flags.profiles).map((name) => (
                <button key={name} className={`pchip ${flags.active === name ? "pchip--on" : ""}`} onClick={() => void switchProfile(name)}>
                  {name}
                </button>
              ))}
            </div>
          )}
        </section>

        {last ? (
          <section className="cont tile hover-sfx" onClick={() => showGame(last.placeId)} role="button" tabIndex={0}
            onContextMenu={(e) => openMenu(e, gameMenu({ placeId: last.placeId, name: last.name, icon: last.icon, universeId: last.universeId }))}>
            <div className="cont__art">{last.icon ? <img src={last.icon} alt="" /> : <Icon name="games" size={26} />}</div>
            <div className="cont__main">
              <span className="eyebrow">{L("Продолжить", "Continue")}</span>
              <span className="cont__name ellipsis">{last.name || `Place ${last.placeId}`}</span>
              <div className="cont__btns" onClick={(e) => e.stopPropagation()}>
                {/* in the game: rejoin and hop; out of it: back to the server just left */}
                {last.jobId && !last.privateServer && (
                  <button className="chipbtn pop" key={playing ? "re" : "back"} onClick={() => { sfx.play(); void api.launch(serverLink(last.placeId, last.jobId)).catch(fail); }}>
                    <Icon name="rejoin" size={14} /> {playing ? L("Перезайти", "Rejoin") : L("Зайти обратно", "Go back in")}
                  </button>
                )}
                {playing && (
                  <button className="chipbtn pop" onClick={() => { sfx.play(); void hopServer(last.placeId, last.jobId).catch(fail); }}>
                    <Icon name="shuffle" size={14} /> {L("Другой сервер", "Other server")}
                  </button>
                )}
              </div>
            </div>
            <button className="key key--small cont__play" aria-label={t("home.play")}
              onClick={(e) => { e.stopPropagation(); sfx.play(); void playRandom(last.rootPlaceId || last.placeId).catch(fail); }}>
              <Icon name="play" size={18} />
            </button>
          </section>
        ) : (
          <section className="cont tile hover-sfx" onClick={() => go("mods")} role="button" tabIndex={0}>
            <div className="cont__art"><Icon name="mods" size={26} /></div>
            <div className="cont__main">
              <span className="eyebrow">{L("Моды", "Mods")}</span>
              <span className="cont__name">{L("Звук, курсор, шрифт", "Sound, cursor, font")}</span>
              <span className="muted small">{L("Настроить →", "Customize →")}</span>
            </div>
          </section>
        )}

        <div className="mini-actions mini-x">
          <button className="mini" disabled={checking} onClick={() => void check()}>
            <Icon name="refresh" size={16} /> {t("home.checkUpdate")}
          </button>
          <button className="mini" onClick={() => void api.openFolder("roblox").catch(fail)}>
            <Icon name="folder" size={16} /> {t("home.openFolder")}
          </button>
        </div>
      </div>

      <section className="home__row">
        <div className="tile__head">
          <h2 className="section-title">{L("Мои игры", "My games")}</h2>
          <button className="linkbtn" onClick={() => go("games")}>{L("Все игры", "All games")} →</button>
        </div>
        {!anything && !drag ? (
          <div className="empty-row pop">
            <Icon name="games" size={20} />
            <span>{L("Здесь появляются запущенные игры. Игру из поиска можно перетащить сюда.", "Launched games appear here. A game from search can be dragged here.")}</span>
          </div>
        ) : (
          <div className="strip">
            {cells.map((c) => <HomeCell key={c.i} c={c} />)}
          </div>
        )}
      </section>



      {!account && (
        <section className="home__row">
          <div className="invite pop">
            <Icon name="user" size={22} />
            <div className="grow">
              <div className="strong">{L("Друзья, регионы серверов, профиль", "Friends, server regions, profile")}</div>
              <div className="muted small">{L("Вход в аккаунт Roblox — необязательно", "Sign in to Roblox — optional")}</div>
            </div>
            <button className="btn" onClick={() => void api.login().catch(fail)}>{L("Войти", "Sign in")}</button>
          </div>
        </section>
      )}

      {friends.length > 0 && (
        <section className={`home__row mini-x ${friendsLate.current ? "unfold" : ""}`} onAnimationEnd={(e) => { if (e.target === e.currentTarget) e.currentTarget.classList.remove("unfold"); }}>
          <div className="home__rowin">
            <h2 className="section-title">{L("Друзья в игре", "Friends playing")}</h2>
            <div className="friends">{friends.slice(0, 6).map((f, i) => <FriendCard key={f.id} f={f} i={i} />)}</div>
          </div>
        </section>
      )}
    </div>
  );
}

/**
 * The glow in the play panel drifts after the mouse, and the blocks lean away from it a little.
 * Smoothed with requestAnimationFrame and written to CSS variables, so React doesn't re-render.
 */
function usePointerGlow(enabled: boolean) {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !enabled) return;
    const rest = { x: 0.82, y: 0.18 };
    const target = { ...rest };
    const cur = { ...rest };
    let frame = 0;
    const tick = () => {
      cur.x += (target.x - cur.x) * 0.09;
      cur.y += (target.y - cur.y) * 0.09;
      // the glow moves by transform only (no layout, no repaint of the panel)
      el.style.setProperty("--gx", `${(cur.x * el.clientWidth).toFixed(1)}px`);
      el.style.setProperty("--gy", `${(cur.y * el.clientHeight).toFixed(1)}px`);
      el.style.setProperty("--px", (cur.x - 0.5).toFixed(3));
      el.style.setProperty("--py", (cur.y - 0.5).toFixed(3));
      frame = Math.abs(target.x - cur.x) + Math.abs(target.y - cur.y) > 0.0005 ? requestAnimationFrame(tick) : 0;
    };
    const kick = () => { if (!frame) frame = requestAnimationFrame(tick); };
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      target.x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      target.y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
      kick();
    };
    const leave = () => { Object.assign(target, rest); kick(); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", leave);
    kick();
    return () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", leave);
      cancelAnimationFrame(frame);
    };
  }, [enabled]);
  return ref;
}

// A link or ID that points at a whole game (not a private or specific server) — those can open the server list.
function plainGame(text: string): number | null {
  const s = text.trim();
  if (/^\d{3,}$/.test(s)) return Number(s);
  if (/privateServerLinkCode|gameInstanceId|share\?|share-links|linkCode|accessCode/i.test(s)) return null;
  const m = s.match(/roblox\.com\/games\/(\d+)/i) ?? s.match(/placeId=(\d+)/i);
  return m ? Number(m[1]) : null;
}

type Cell = { i: number; pin: boolean; game?: RecentGame; folder?: Folder };

/**
 * One place on the Home row. Drop a game here and it takes the place (pinned); hold it still
 * over a game or folder for a moment and it goes in a folder instead.
 */
function HomeCell({ c }: { c: Cell }) {
  const { L, settings, update } = useStore();
  const d = useDragState();
  const key = `slot:${c.i}`;
  const filled = !!(c.game || c.folder);
  useDropTarget(key, {
    accepts: (it: DragItem) => it.from !== key,
    merges: filled,
    onDrop: (it, isMerge) => {
      if (!settings) return;
      sfx.play();
      if (isMerge && it.kind === "game") {
        const target = c.folder ? { folder: c.folder.id } : c.game ? { game: { placeId: c.game.placeId, name: c.game.name, icon: c.game.icon }, slot: c.i } : null;
        if (target) {
          const p = merge(settings, target, it, L);
          if (p.folders) {
            const { folder: _made, ...patch } = p;
            void update(patch, { label: c.folder ? L(`«${it.game.name}» в папке «${c.folder.name}»`, `"${it.game.name}" is in "${c.folder.name}"`) : L("Папка готова", "Folder made") });
            return;
          }
        }
      }
      const what = it.kind === "game" ? it.game.name : it.name;
      void update(placeAt(settings, c.i, it), { label: L(`«${what}» на главной`, `"${what}" is on Home`) });
    },
  });
  const over = d?.over === key;
  return (
    <div className={`hcell ${over ? (d!.merge ? "hcell--merge" : "hcell--over") : ""} ${d && !d.end ? "hcell--live" : ""}`} data-drop={key}>
      {c.folder ? (
        <FolderCard f={c.folder} i={c.i} from={key} drop={false} />
      ) : c.game ? (
        <GameCard g={c.game} i={c.i} from={c.pin ? key : undefined} pinned={c.pin} />
      ) : (
        <div className="ghost pop" style={{ ["--i" as string]: c.i }} />
      )}
    </div>
  );
}
