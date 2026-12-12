import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, hopServer, playRandom, serverLink, type FavGame, type FlagStore, type HistoryEntry } from "../api";
import { FriendCard, GameCard, recentGames, useFriends, useGameMenu, type RecentGame } from "./Games";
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
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const friends = useFriends();
  const busy = isBusy(launch);
  const pct = launch.progress != null ? Math.round(launch.progress * 100) : null;

  useEffect(() => {
    api.flagsGet().then(setFlags).catch(() => {});
    api.history().then(setHistory).catch(() => {});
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
  const recent = recentGames(history, settings?.favorites ?? []).slice(0, 8);
  const hero = settings?.heroGame ?? null;
  const setHero = (g: FavGame | null) => void update({ heroGame: g }).catch(fail);
  const drag = useGameDrag(pad, (g) => {
    sfx.play();
    const base = { placeId: g.placeId, name: g.name, icon: g.icon };
    setHero(base);
    // the wide cover comes a moment later; without it the panel just shows the icon
    void api.gameThumbnail(g.placeId).then((thumb) => update({ heroGame: { ...base, thumb } })).catch(() => {});
  });
  // the player's own panel picture always wins; otherwise the dropped game's cover fills the panel
  const cover = !heroImage && hero?.thumb ? hero.thumb : null;
  const bg = heroImage || cover;
  const playHero = () => {
    sfx.play();
    if (hero) void playRandom(hero.placeId).catch(fail);
    else void play();
  };
  const last = history[0];

  return (
    <div className="home">
      <section className={`pad ${bg ? "pad--image" : ""} ${cover ? "pad--cover" : ""} ${drag.state && !drag.state.end ? "pad--target" : ""} ${drag.state?.over ? "pad--drop" : ""}`} ref={pad}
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
            <span className="eyebrow">{status?.robloxRunning ? t("home.running") : L("Готов к игре", "Ready to play")}</span>
          )}
          <h1 className="pad__title">{L("Погнали", "Let's go")}<span className="accent">.</span></h1>

          <button className={`key ${busy ? "key--busy" : ""}`} disabled={busy} onClick={playHero}>
            <Icon name="play" size={24} />
            <span>{busy ? t("home.busy") : t("home.play")}</span>
          </button>

          {busy && (
            <div className="pad__progress">
              <div className="pad__progress-text"><span>{phaseText(t, launch)}</span></div>
              <div className={`bar ${pct == null ? "bar--busy" : ""}`}><div className="bar__fill" style={{ width: `${pct ?? 35}%` }} /></div>
            </div>
          )}
          {launch.phase === "error" && launch.error && <p className="pad__error">{launch.error}</p>}
        </div>
      </section>

      <div className="side">
        <section className="tile">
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

        <section className="tile">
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
                {last.jobId && !last.privateServer && (
                  <button className="chipbtn" onClick={() => { sfx.play(); void api.launch(serverLink(last.placeId, last.jobId)).catch(fail); }}>
                    <Icon name="rejoin" size={14} /> {L("Перезайти", "Rejoin")}
                  </button>
                )}
                <button className="chipbtn" onClick={() => { sfx.play(); void hopServer(last.placeId, last.jobId).catch(fail); }}>
                  <Icon name="shuffle" size={14} /> {L("Другой сервер", "Other server")}
                </button>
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

        <div className="mini-actions">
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
          <h2 className="section-title">{L("Недавние игры", "Recent games")}</h2>
          {recent.length > 0 && <button className="linkbtn" onClick={() => go("games")}>{L("Все игры", "All games")} →</button>}
        </div>
        {recent.length === 0 ? (
          <div className="empty-row pop">
            <Icon name="games" size={20} />
            <span>{L("Здесь появятся игры, в которые ты играешь", "Games you play show up here")}</span>
          </div>
        ) : (
          <div className="strip">
            {recent.map((g, i) => <GameCard key={g.placeId} g={g} i={i} onGrab={drag.grab} />)}
            {Array.from({ length: Math.max(0, 8 - recent.length) }, (_, i) => <div key={`g${i}`} className="ghost pop" style={{ ["--i" as string]: recent.length + i }} />)}
          </div>
        )}
      </section>

      {drag.state && (
        <div className={`dragghost ${drag.state.over ? "dragghost--over" : ""}`} ref={drag.ghost} aria-hidden="true">
          {drag.state.g.icon ? <img src={drag.state.g.icon} alt="" draggable={false} /> : <Icon name="games" size={28} />}
        </div>
      )}

      {!account && (
        <section className="home__row">
          <div className="invite pop">
            <Icon name="user" size={22} />
            <div className="grow">
              <div className="strong">{L("Друзья, регионы серверов, твой профиль", "Friends, server regions, your profile")}</div>
              <div className="muted small">{L("Войди в аккаунт Roblox — это необязательно", "Sign in to Roblox — optional")}</div>
            </div>
            <button className="btn" onClick={() => void api.login().catch(fail)}>{L("Войти", "Sign in")}</button>
          </div>
        </section>
      )}

      {friends.length > 0 && (
        <section className="home__row">
          <h2 className="section-title">{L("Друзья в игре", "Friends playing")}</h2>
          <div className="friends">{friends.slice(0, 6).map((f, i) => <FriendCard key={f.id} f={f} i={i} />)}</div>
        </section>
      )}
    </div>
  );
}

/**
 * A recent game can be picked up and dropped onto the "Let's go" panel. Pointer events, not
 * HTML drag-and-drop: the window's own file drop takes those over in WebView2.
 * The picked-up icon hangs on the cursor and sways with the mouse's speed (a small spring),
 * flies back if dropped elsewhere and sinks into the panel when dropped on it.
 * A press that doesn't move more than a few pixels stays a normal click.
 */
function useGameDrag(target: React.RefObject<HTMLElement | null>, onDrop: (g: RecentGame) => void) {
  type Drag = { g: RecentGame; over: boolean; end: "" | "drop" | "back" };
  const [state, setState] = useState<Drag | null>(null);
  const ghost = useRef<HTMLDivElement | null>(null);
  const grab = (e: React.PointerEvent, g: RecentGame) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
    const sx = e.clientX;
    const sy = e.clientY;
    // where the card's art is, to fly back to
    const art = (e.currentTarget as HTMLElement).querySelector(".gcard__art")?.getBoundingClientRect();
    const home = art ? { x: art.left + art.width / 2, y: art.top + art.height / 2 } : { x: sx, y: sy };
    let moving = false;
    let over = false;
    let shown = false;
    const m = { x: sx, y: sy };
    // springs: sideways tilt from horizontal speed, forward/back tilt from vertical speed, size
    const sp = { rot: 0, vrot: 0, tilt: 0, vtilt: 0, scale: 0.6, vscale: 0 };
    let last = { x: sx, y: sy };
    let frame = 0;
    const overPad = (x: number, y: number) => {
      const r = target.current?.getBoundingClientRect();
      return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
    };
    const tick = () => {
      const dx = m.x - last.x;
      const dy = m.y - last.y;
      last = { x: m.x, y: m.y };
      const clamp = (v: number, a: number) => Math.max(-a, Math.min(a, v));
      const step = (v: number, vel: number, to: number, k: number, damp: number) => {
        vel = (vel + (to - v) * k) * damp;
        return [v + vel, vel];
      };
      [sp.rot, sp.vrot] = step(sp.rot, sp.vrot, clamp(dx * 1.6, 32), 0.16, 0.74);
      [sp.tilt, sp.vtilt] = step(sp.tilt, sp.vtilt, clamp(-dy * 1.8, 34), 0.16, 0.74);
      [sp.scale, sp.vscale] = step(sp.scale, sp.vscale, over ? 1.18 : 1, 0.2, 0.68);
      const el = ghost.current;
      if (el) el.style.transform = `translate(${m.x}px, ${m.y}px) perspective(420px) rotateX(${sp.tilt.toFixed(2)}deg) rotate(${sp.rot.toFixed(2)}deg) scale(${sp.scale.toFixed(3)})`;
      frame = requestAnimationFrame(tick);
    };
    const move = (ev: PointerEvent) => {
      m.x = ev.clientX;
      m.y = ev.clientY;
      if (!moving) {
        if (Math.hypot(m.x - sx, m.y - sy) < 6) return;
        moving = true;
        document.body.classList.add("dragging");
        frame = requestAnimationFrame(tick);
      }
      const now = overPad(m.x, m.y);
      if (now !== over || !shown) {
        over = now;
        shown = true;
        setState({ g, over, end: "" });
      }
    };
    const finish = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.classList.remove("dragging");
      cancelAnimationFrame(frame);
      if (!moving) return setState(null);
      // the click that follows a drag must not open the game
      const swallow = (c: MouseEvent) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener("click", swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
      const dropped = ev.type === "pointerup" && overPad(ev.clientX, ev.clientY);
      const el = ghost.current;
      if (el) {
        // last flight: into the panel, or back to its card
        el.style.transition = "transform .32s cubic-bezier(.3,1.3,.5,1), opacity .32s ease";
        el.style.transform = dropped
          ? `translate(${m.x}px, ${m.y}px) rotate(12deg) scale(.2)`
          : `translate(${home.x}px, ${home.y}px) rotate(0deg) scale(.9)`;
        el.style.opacity = "0";
      }
      setState({ g, over: false, end: dropped ? "drop" : "back" });
      setTimeout(() => setState(null), 330);
      if (dropped) onDrop(g);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };
  return { state, grab, ghost };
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
      el.style.setProperty("--mx", `${(cur.x * 100).toFixed(2)}%`);
      el.style.setProperty("--my", `${(cur.y * 100).toFixed(2)}%`);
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
