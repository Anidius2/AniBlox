import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, hopServer, serverLink, type FlagStore, type HistoryEntry } from "../api";
import { FriendCard, GameCard, recentGames, useFriends, useGameMenu } from "./Games";
import { sfx } from "../sfx";
import { Icon } from "../components/Icon";
import { Brandmark } from "../components/Blocks";
import { isBusy, phaseText, useStore } from "../store";

export function Home() {
  const { t, L, status, launch, fail, toast, go, refreshStatus, settings, account, showGame, openMenu, heroImage } = useStore();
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
  const last = history[0];

  return (
    <div className="home">
      <section className={`pad ${heroImage ? "pad--image" : ""}`} ref={pad} style={heroImage ? { backgroundImage: `url(${heroImage})` } : undefined}>
        <div className="pad__glow" aria-hidden="true" />
        <div className="pad__art" aria-hidden="true">
          <span className="pad__mark"><Brandmark big /></span>
          <i className="cube cube--b" />
          <i className="cube cube--c" />
        </div>
        <div className="pad__body">
          <span className="eyebrow">{status?.robloxRunning ? t("home.running") : L("Готов к игре", "Ready to play")}</span>
          <h1 className="pad__title">{L("Погнали", "Let's go")}<span className="accent">.</span></h1>

          <button className={`key ${busy ? "key--busy" : ""}`} disabled={busy} onClick={() => { sfx.play(); void play(); }}>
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
              onClick={(e) => { e.stopPropagation(); sfx.play(); void api.launch(String(last.placeId)).catch(fail); }}>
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
            {recent.map((g, i) => <GameCard key={g.placeId} g={g} i={i} />)}
            {Array.from({ length: Math.max(0, 8 - recent.length) }, (_, i) => <div key={`g${i}`} className="ghost pop" style={{ ["--i" as string]: recent.length + i }} />)}
          </div>
        )}
      </section>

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
