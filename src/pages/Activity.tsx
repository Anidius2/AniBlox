import { useCallback, useEffect, useState } from "react";
import { Sessions } from "../components/SessionReport";
import { listen } from "@tauri-apps/api/event";
import { api, hopServer, inviteLink, type DiscordState, type HistoryEntry, type Session } from "../api";
import { errorInEnglish } from "../errors";
import { Icon } from "../components/Icon";
import { useStore } from "../store";
import { Gallery } from "./Gallery";

function duration(sec: number, ru: boolean): string {
  const m = Math.max(1, Math.round(sec / 60));
  if (m < 60) return ru ? `${m} мин` : `${m} min`;
  const h = Math.floor(m / 60);
  return ru ? `${h} ч ${m % 60} мин` : `${h} h ${m % 60} min`;
}

function when(ts: number, lang: string): string {
  return new Date(ts * 1000).toLocaleString(lang === "ru" ? "ru-RU" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** Whether the Discord status actually reaches Discord (discord.rs), checked every few seconds
 *  while the tile is open. Its own component, so the checks don't re-render the whole page. */
function DiscordLink({ on }: { on: boolean }) {
  const { L, lang } = useStore();
  const [s, setS] = useState<DiscordState | null>(null);
  useEffect(() => {
    if (!on) return void setS(null);
    let stop = false;
    const tick = () => void api.discordState().then((x) => { if (!stop) setS(x); }).catch(() => {});
    tick();
    const t = window.setInterval(tick, 6000);
    return () => { stop = true; window.clearInterval(t); };
  }, [on]);
  if (!on || !s || !s.kind) return null;
  const why = lang === "ru" ? s.detail : errorInEnglish(s.detail);
  const [tone, text] = (
    {
      ok: ["ok", L("Статус показан в Discord", "The status is shown in Discord")],
      simple: ["warn", L("Статус показан без картинки игры и кнопки: Discord их не принял", "The status is shown without the game picture and button: Discord didn't accept them")],
      idle: ["muted", L("Discord найден. Статус появится в игре", "Discord is found. The status appears in a game")],
      none: ["warn", L("Приложение Discord не найдено. Статус работает с Discord для ПК", "The Discord app isn't found. The status works with Discord for PC")],
      denied: ["bad", L("Нет доступа к Discord: Discord запущен от имени администратора, а AniBlox — нет", "No access to Discord: Discord runs as administrator and AniBlox doesn't")],
      refused: ["bad", L(`Discord отклонил статус: ${why}`, `Discord refused the status: ${why}`)],
    } as Record<string, [string, string]>
  )[s.kind] ?? ["muted", ""];
  if (!text) return null;
  return (
    <p className={`dlink dlink--${tone}`} title={s.kind === "simple" && why ? why : undefined}>
      <i />
      {text}
    </p>
  );
}

export function Activity() {
  const { L, lang, fail, toast, confirm, settings, update } = useStore();
  const [session, setSession] = useState<Session | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [view, setView] = useState<"stats" | "shots">(() => (sessionStorage.getItem("aniblox.activityView") === "shots" ? "shots" : "stats"));
  useEffect(() => sessionStorage.setItem("aniblox.activityView", view), [view]);
  // a long history is shown in pieces: hundreds of rows at once made the page stutter on the way in
  const [shown, setShown] = useState(20);
  const ru = lang === "ru";

  const loadHistory = useCallback(() => void api.history().then(setHistory).catch(fail), [fail]);
  useEffect(() => {
    api.session().then(setSession).catch(() => {});
    loadHistory();
    const a = listen<Session>("activity", (e) => setSession(e.payload));
    const h = listen("history", () => loadHistory());
    return () => {
      void a.then((f) => f());
      void h.then((f) => f());
    };
  }, [loadHistory]);

  if (!settings) return null;
  const d = settings.discord;
  const setDiscord = async (patch: Partial<typeof d>) => {
    await update({ discord: { ...d, ...patch } });
    void api.discordRefresh();
  };

  const rejoin = (h: { placeId: number; jobId: string }) =>
    void api.launch(`roblox://experiences/start?placeId=${h.placeId}&gameInstanceId=${h.jobId}`).catch(fail);

  const copyInvite = async (h: { placeId: number; jobId: string }) => {
    try {
      await navigator.clipboard.writeText(inviteLink(h.placeId, h.jobId));
      toast(L("Приглашение скопировано", "Invite copied"), "ok");
    } catch (e) {
      fail(e);
    }
  };

  const live = session && session.status !== "idle";
  const g = session?.game;

  return (
    <div className="page">
      <div className="headline headline--row">
        <h1>{L("Активность", "Activity")}</h1>
        <div className="seg">
          <button className={`seg__btn ${view === "stats" ? "seg__btn--on" : ""}`} onClick={() => setView("stats")}>{L("Статистика", "Stats")}</button>
          <button className={`seg__btn ${view === "shots" ? "seg__btn--on" : ""}`} onClick={() => setView("shots")}><Icon name="star" size={13} /> {L("Скриншоты", "Screenshots")}</button>
        </div>
      </div>

      {view === "shots" ? <Gallery history={history} /> : <>
      <div className="agrid">
        <section className={`now ${live ? "now--live" : ""}`}>
          {live ? (
            <>
              <div className="now__art">{g?.icon ? <img src={g.icon} alt="" /> : <Icon name="activity" size={30} />}</div>
              <div className="now__body">
                <span className="eyebrow">{session.status === "joining" ? L("Подключение", "Joining") : L("Сейчас в игре", "Now playing")}</span>
                <h2 className="ellipsis">{g?.name || `Place ${session.placeId}`}</h2>
                {g?.creator && <span className="muted small">by {g.creator}</span>}
                <div className="facts-row">
                  {session.since > 0 && <LiveClock since={session.since} ru={ru} />}
                  {session.location && <span className="pill"><Icon name="globe" size={13} /> {session.location}</span>}
                  {session.privateServer && <span className="pill">{L("приватный сервер", "private server")}</span>}
                </div>
                <div className="row">
                  {session.status === "playing" && !session.privateServer && (
                    <button className="btn" onClick={() => void hopServer(session.placeId, session.jobId).catch(fail)}><Icon name="shuffle" size={15} /> {L("Другой сервер", "Other server")}</button>
                  )}
                  {session.jobId && !session.privateServer && (
                    <button className="btn btn--ghost" onClick={() => void copyInvite(session)}><Icon name="link" size={15} /> {L("Пригласить", "Invite")}</button>
                  )}
                </div>
              </div>
            </>
          ) : (
            <div className="now__idle">
              <Icon name="activity" size={28} />
              <span className="strong">{L("Не в игре", "Not in a game")}</span>
            </div>
          )}
        </section>

        <section className="tile discord">
          <div className="tile__head">
            <h2 className="tile__title"><Icon name="discord" size={17} /> Discord</h2>
            <button role="switch" aria-checked={d.enabled} aria-label="Discord" className={`toggle ${d.enabled ? "toggle--on" : ""}`} onClick={() => void setDiscord({ enabled: !d.enabled })}>
              <span className="toggle__knob" />
            </button>
          </div>
          <label className="check"><input type="checkbox" checked={d.showRegion} onChange={(e) => void setDiscord({ showRegion: e.target.checked })} /> {L("Показывать регион сервера", "Show server region")}</label>
          <label className="check"><input type="checkbox" checked={d.showButton} onChange={(e) => void setDiscord({ showButton: e.target.checked })} /> {L("Кнопка «Страница игры»", "“Game page” button")}</label>
          <DiscordLink on={d.enabled} />
        </section>
      </div>

      <Stats history={history} />

      <Sessions />

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="clock" size={17} /> {L("История", "History")} <span className="muted">· {history.length}</span></h2>
          {history.length > 0 && (
            <button className="linkbtn" onClick={async () => {
              if (!(await confirm(L("Очистить историю игр?", "Clear the play history?")))) return;
              await api.clearHistory().catch(fail);
              loadHistory();
            }}>{L("Очистить", "Clear")}</button>
          )}
        </div>
        {history.length === 0 ? (
          <p className="empty">{L("История пуста. Записываются игры, запущенные через AniBlox.", "History is empty. Games launched through AniBlox are recorded.")}</p>
        ) : (
          <div className="hist">
            {history.slice(0, shown).map((h, i) => (
              <div key={`${h.jobId}-${h.start}-${i}`} className="hrow">
                <div className="hrow__art">{h.icon ? <img src={h.icon} alt="" loading="lazy" decoding="async" /> : null}</div>
                <div className="hrow__main">
                  <span className="strong ellipsis">{h.name || `Place ${h.placeId}`}</span>
                  <span className="muted small ellipsis">{when(h.start, lang)} · {duration(h.end - h.start, ru)}{h.location ? ` · ${h.location}` : ""}</span>
                </div>
                <button className="btn btn--ghost" title={L("Зайти на тот же сервер (если он ещё жив)", "Rejoin the same server (if it's still up)")} onClick={() => rejoin(h)}>{L("Тот же сервер", "Same server")}</button>
                <button className="btn" onClick={() => void api.launch(String(h.placeId)).catch(fail)}><Icon name="play" size={14} /> {L("Играть", "Play")}</button>
              </div>
            ))}
            {history.length > shown && (
              <button className="btn btn--ghost hist__more" onClick={() => setShown((n) => n + 40)}>{L(`Показать ещё (${history.length - shown})`, `Show more (${history.length - shown})`)}</button>
            )}
          </div>
        )}
      </section>
      </>}
    </div>
  );
}

/** The time in the current game, ticking on its own so the whole page doesn't re-render for it. */
function LiveClock({ since, ru }: { since: number; ru: boolean }) {
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now() / 1000), 20000);
    return () => clearInterval(t);
  }, []);
  return <span className="pill"><Icon name="clock" size={13} /> {duration(now - since, ru)}</span>;
}

function Stats({ history }: { history: HistoryEntry[] }) {
  const { L, lang } = useStore();
  const ru = lang === "ru";
  if (!history.length) return null;
  const total = history.reduce((a, h) => a + Math.max(0, h.end - h.start), 0);
  // last 7 days, today on the right
  const day = 86400;
  const today = Math.floor(Date.now() / 1000 / day);
  const days = Array.from({ length: 7 }, (_, i) => today - 6 + i).map((d) => ({
    d,
    sec: history.filter((h) => Math.floor(h.start / day) === d).reduce((a, h) => a + Math.max(0, h.end - h.start), 0),
  }));
  const week = days.reduce((a, x) => a + x.sec, 0);
  const maxDay = Math.max(1, ...days.map((x) => x.sec));
  const byGame = new Map<number, { name: string; icon: string; sec: number }>();
  for (const h of history) {
    // one game can have several places (lobby, matches): count them as one game
    const key = h.universeId || h.rootPlaceId || h.placeId;
    const g = byGame.get(key) ?? { name: h.name || `Place ${h.placeId}`, icon: h.icon, sec: 0 };
    g.sec += Math.max(0, h.end - h.start);
    if (!g.icon && h.icon) g.icon = h.icon;
    byGame.set(key, g);
  }
  const top = [...byGame.values()].sort((a, b) => b.sec - a.sec).slice(0, 5);
  const maxGame = Math.max(1, top[0]?.sec ?? 1);
  const dayName = (d: number) => new Date(d * day * 1000).toLocaleDateString(ru ? "ru-RU" : "en-GB", { weekday: "short" });
  return (
    <section className="stats">
      <div className="tile stat">
        <span className="eyebrow">{L("Всего", "Total")}</span>
        <span className="stat__big">{duration(total, ru)}</span>
        <span className="muted small">{L(`За неделю: ${duration(week, ru)}`, `This week: ${duration(week, ru)}`)}</span>
        <div className="week">
          {days.map((x) => (
            <div key={x.d} className="week__col" title={duration(x.sec, ru)}>
              <i style={{ height: `${Math.max(4, (x.sec / maxDay) * 100)}%`, opacity: x.sec ? 1 : 0.25 }} />
              <span>{dayName(x.d)}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="tile stat">
        <span className="eyebrow">{L("Больше всего", "Most played")}</span>
        {top.map((g, i) => (
          <div key={i} className="topg">
            <div className="topg__art">{g.icon && <img src={g.icon} alt="" />}</div>
            <div className="topg__main">
              <div className="row"><span className="strong ellipsis grow">{g.name}</span><span className="muted small">{duration(g.sec, ru)}</span></div>
              <span className="topg__bar"><i style={{ width: `${(g.sec / maxGame) * 100}%` }} /></span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
