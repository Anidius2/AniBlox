import { useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type ReplayBrief, type ReplayRun, type ReplaySegment } from "../api";
import { useStore } from "../store";
import { GuideWindow } from "./GuideWindow";
import { Icon } from "./Icon";

/** "1 ч 05 мин" / "1 h 05 min" */
export function span(sec: number, ru: boolean): string {
  const m = Math.max(0, Math.round(sec / 60));
  const h = Math.floor(m / 60);
  const mm = m % 60;
  if (h === 0) return ru ? `${Math.max(1, mm)} мин` : `${Math.max(1, mm)} min`;
  return ru ? `${h} ч ${String(mm).padStart(2, "0")} мин` : `${h} h ${String(mm).padStart(2, "0")} min`;
}

function clock(ts: number, lang: string): string {
  return new Date(ts * 1000).toLocaleTimeString(lang === "ru" ? "ru-RU" : "en-GB", { hour: "2-digit", minute: "2-digit" });
}

export function day(ts: number, lang: string): string {
  const d = new Date(ts * 1000);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const ru = lang === "ru";
  if (same(d, today)) return ru ? "Сегодня" : "Today";
  if (same(d, y)) return ru ? "Вчера" : "Yesterday";
  return d.toLocaleDateString(ru ? "ru-RU" : "en-GB", { day: "numeric", month: "long" });
}

/** The games of a session, merged: a game played on three servers is one entry. */
export function gamesOf(segs: ReplaySegment[]): { name: string; icon: string; sec: number; servers: number; placeId: number }[] {
  const by = new Map<string, { name: string; icon: string; sec: number; servers: number; placeId: number }>();
  for (const s of [...segs].sort((a, b) => a.start - b.start)) {
    const key = String(s.universeId || s.placeId);
    const e = by.get(key) ?? { name: s.name || `Place ${s.placeId}`, icon: s.icon, sec: 0, servers: 0, placeId: s.rootPlaceId || s.placeId };
    e.sec += Math.max(0, s.end - s.start);
    e.servers += 1;
    by.set(key, e);
  }
  return [...by.values()].sort((a, b) => b.sec - a.sec);
}

const fpsTone = (v: number) => (v >= 55 ? "ok" : v >= 30 ? "warn" : "bad");
const pingTone = (v: number) => (v <= 90 ? "ok" : v <= 180 ? "warn" : "bad");

/** One row of the session list; a click opens the whole session under it. */
export function SessionRow({ b, open, onToggle, i }: { b: ReplayBrief; open: boolean; onToggle: () => void; i: number }) {
  const { L, lang } = useStore();
  const ru = lang === "ru";
  const games = gamesOf(b.segments);
  const start = b.id;
  // stays rendered once opened, so closing folds it away instead of cutting it off
  const [seen, setSeen] = useState(open);
  useEffect(() => { if (open) setSeen(true); }, [open]);
  return (
    <div className={`srun ${open ? "srun--open" : ""}`} style={{ ["--i" as string]: i }}>
      <button className="srun__head" onClick={onToggle} aria-expanded={open}>
        <div className="srun__icons">
          {games.slice(0, 3).map((g, k) => g.icon ? <img key={k} src={g.icon} alt="" loading="lazy" style={{ ["--k" as string]: k }} /> : <span key={k} className="srun__noicon" />)}
        </div>
        <div className="srun__main">
          <span className="strong ellipsis">{games.map((g) => g.name).join(", ")}</span>
          <span className="muted small ellipsis">{day(start, lang)}, {clock(start, lang)}–{clock(b.end, lang)} · {span(b.end - start, ru)}</span>
        </div>
        <div className="srun__facts">
          {b.fpsAvg != null && <span className={`spill spill--${fpsTone(b.fpsAvg)}`}>{b.fpsAvg} FPS</span>}
          {b.pingAvg != null && <span className={`spill spill--${pingTone(b.pingAvg)}`}>{b.pingAvg} {ru ? "мс" : "ms"}</span>}
          {b.drops > 0 && <span className="spill spill--warn" title={L("Отключения от сервера", "Server drops")}>{L(`обрывы: ${b.drops}`, `drops: ${b.drops}`)}</span>}
          {b.crashes > 0 && <span className="spill spill--bad">{L(`вылеты: ${b.crashes}`, `crashes: ${b.crashes}`)}</span>}
        </div>
        <span className="srun__chev"><Icon name="chev" size={16} /></span>
      </button>
      <div className={`srun__fold ${open ? "srun__fold--open" : ""}`}><div className="srun__inner">{seen && <div className="srun__body"><SessionDetail id={b.id} /></div>}</div></div>
    </div>
  );
}

/** A whole session: games, the FPS and ping chart, the server stays and what happened. */
export function SessionDetail({ id }: { id: number }) {
  const { L, lang, fail } = useStore();
  const ru = lang === "ru";
  const [run, setRun] = useState<ReplayRun | null>(null);
  useEffect(() => {
    let alive = true;
    api.replayGet(id).then((r) => alive && setRun(r)).catch(fail);
    return () => { alive = false; };
  }, [id, fail]);
  if (!run) return <div className="sdet sdet--wait"><span className="shimmer" style={{ height: 140, borderRadius: 12 }} /></div>;
  const games = gamesOf(run.segments);
  const fps = run.samples.filter((s) => s.fps != null).map((s) => s.fps as number);
  const ping = run.samples.filter((s) => s.ping != null).map((s) => s.ping as number);
  const avg = (v: number[]) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null);
  const low = (v: number[]) => (v.length ? [...v].sort((a, b) => a - b)[Math.floor(v.length * 0.05)] : null);
  const fAvg = avg(fps), fLow = low(fps), pAvg = avg(ping), pMax = ping.length ? Math.max(...ping) : null;
  const drops = run.marks.filter((m) => m.kind === "disconnect").length;
  const rejoins = run.marks.filter((m) => m.kind === "rejoin").length;
  const crashes = run.marks.filter((m) => m.kind === "crash").length;
  return (
    <div className="sdet">
      <div className="sdet__stats">
        <div className="sstat"><span className="muted small">{L("Длительность", "Length")}</span><b>{span(run.end - run.id, ru)}</b></div>
        <div className="sstat"><span className="muted small">{L("Средний FPS", "Average FPS")}</span><b className={fAvg != null ? `t-${fpsTone(fAvg)}` : ""}>{fAvg ?? "—"}</b>{fLow != null && <span className="muted small">{L(`худшие 5%: ${fLow}`, `worst 5%: ${fLow}`)}</span>}</div>
        <div className="sstat"><span className="muted small">{L("Средний пинг", "Average ping")}</span><b className={pAvg != null ? `t-${pingTone(pAvg)}` : ""}>{pAvg != null ? `${pAvg} ${ru ? "мс" : "ms"}` : "—"}</b>{pMax != null && <span className="muted small">{L(`максимум: ${pMax}`, `peak: ${pMax}`)}</span>}</div>
        <div className="sstat"><span className="muted small">{L("Связь", "Connection")}</span><b className={crashes ? "t-bad" : drops ? "t-warn" : "t-ok"}>{drops || crashes ? [drops ? L(`обрывов: ${drops}`, `drops: ${drops}`) : "", crashes ? L(`вылетов: ${crashes}`, `crashes: ${crashes}`) : ""].filter(Boolean).join(" · ") : L("без сбоев", "no issues")}</b>{rejoins > 0 && <span className="muted small">{L(`перезаходов: ${rejoins}`, `rejoins: ${rejoins}`)}</span>}</div>
      </div>
      {fps.length + ping.length > 1 ? <Chart run={run} /> : (
        <p className="muted small">{L("FPS и пинг не записаны: игра была слишком короткой, или помощник FPS не настроен (Настройки → Оверлей).", "No FPS or ping recorded: the game was too short, or the FPS helper isn't set up (Settings → Overlay).")}</p>
      )}
      <div className="sdet__games">
        {games.map((g, k) => (
          <div key={k} className="sgame" style={{ ["--i" as string]: k }}>
            {g.icon ? <img src={g.icon} alt="" /> : <span className="srun__noicon" />}
            <div className="sgame__main">
              <span className="strong ellipsis">{g.name}</span>
              <span className="muted small">{span(g.sec, ru)} · {L(`серверов: ${g.servers}`, `servers: ${g.servers}`)}</span>
            </div>
            <button className="btn btn--ghost" onClick={() => void api.launch(String(g.placeId)).catch(fail)}><Icon name="play" size={14} /> {L("Играть", "Play")}</button>
          </div>
        ))}
      </div>
      <Timeline run={run} />
    </div>
  );
}

/** FPS (line) and ping (line, own scale) over the session; games as bands, events as ticks. */
function Chart({ run }: { run: ReplayRun }) {
  const { L, lang } = useStore();
  const ru = lang === "ru";
  const box = useRef<HTMLDivElement | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = 150, P = 6;
  const total = Math.max(1, run.end - run.id);
  const x = (t: number) => P + (t / total) * (W - 2 * P);
  const fMax = Math.max(60, ...run.samples.map((s) => s.fps ?? 0)) * 1.08;
  const pMax = Math.max(100, ...run.samples.map((s) => s.ping ?? 0)) * 1.12;
  // averaged into about 240 points: every 5-second reading drawn as is was a scribble on long sessions
  const points = useMemo(() => {
    const step = Math.max(5, Math.ceil(total / 240));
    const out: typeof run.samples = [];
    let bin = -1, fs: number[] = [], ps: number[] = [], t0 = 0;
    const flush = () => {
      if (bin < 0) return;
      const m = (v: number[]) => (v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null);
      out.push({ t: t0, fps: m(fs), ping: m(ps) });
    };
    for (const s of run.samples) {
      const b = Math.floor(s.t / step);
      if (b !== bin) { flush(); bin = b; fs = []; ps = []; t0 = s.t; }
      if (s.fps != null) fs.push(s.fps);
      if (s.ping != null) ps.push(s.ping);
    }
    flush();
    return out;
  }, [run, total]);
  const gapAt = Math.max(30, Math.ceil(total / 240) * 3);
  const line = (key: "fps" | "ping", max: number) => {
    let d = "";
    let prev = -1;
    for (const s of points) {
      const v = s[key];
      if (v == null) { prev = -1; continue; }
      const px = x(s.t), py = H - P - (v / max) * (H - 2 * P);
      // a gap (left a server, a long pause) breaks the line
      d += `${prev < 0 || s.t - prev > gapAt ? "M" : "L"}${px.toFixed(1)},${py.toFixed(1)}`;
      prev = s.t;
    }
    return d;
  };
  const fpsPath = useMemo(() => line("fps", fMax), [points]); // eslint-disable-line react-hooks/exhaustive-deps
  const pingPath = useMemo(() => line("ping", pMax), [points]); // eslint-disable-line react-hooks/exhaustive-deps
  const near = hover == null ? null : points.reduce<null | (typeof points)[number]>((b, s) => (b == null || Math.abs(s.t - hover) < Math.abs(b.t - hover) ? s : b), null);
  const move = (e: React.PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return;
    const px = ((e.clientX - r.left) / r.width) * W;
    setHover(Math.max(0, Math.min(total, ((px - P) / (W - 2 * P)) * total)));
  };
  return (
    <div className="schart" ref={box} onPointerMove={move} onPointerLeave={() => setHover(null)}>
      <div className="schart__legend">
        <span><i className="schart__dot schart__dot--fps" /> FPS</span>
        <span><i className="schart__dot schart__dot--ping" /> {L("Пинг", "Ping")}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="schart__svg">
        {run.segments.map((s, k) => (
          <rect key={k} x={x(s.start - run.id)} y={0} width={Math.max(1, x(s.end - run.id) - x(s.start - run.id))} height={H}
            className={`schart__band ${k % 2 ? "schart__band--b" : ""}`} />
        ))}
        <g className="schart__draw">
          <path d={pingPath} className="schart__ping" vectorEffect="non-scaling-stroke" />
          <path d={fpsPath} className="schart__fps" vectorEffect="non-scaling-stroke" />
        </g>
        {run.marks.map((m, k) => <line key={k} x1={x(m.t)} x2={x(m.t)} y1={0} y2={H} className={`schart__mark schart__mark--${m.kind}`} vectorEffect="non-scaling-stroke" />)}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={0} y2={H} className="schart__cursor" vectorEffect="non-scaling-stroke" />}
      </svg>
      {near && hover != null && (
        <div className="schart__tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
          <span className="muted">{clock(run.id + near.t, lang)}</span>
          {near.fps != null && <b className={`t-${fpsTone(near.fps)}`}>{near.fps} FPS</b>}
          {near.ping != null && <b className={`t-${pingTone(near.ping)}`}>{near.ping} {ru ? "мс" : "ms"}</b>}
        </div>
      )}
    </div>
  );
}

/** The session step by step: server stays and the drops, rejoins and crashes between them. */
function Timeline({ run }: { run: ReplayRun }) {
  const { L, lang } = useStore();
  const ru = lang === "ru";
  type Item = { t: number; kind: "seg"; s: ReplaySegment } | { t: number; kind: string; code: number };
  const items: Item[] = [
    ...run.segments.map((s) => ({ t: s.start, kind: "seg" as const, s })),
    ...run.marks.map((m) => ({ t: run.id + m.t, kind: m.kind, code: m.code })),
  ].sort((a, b) => a.t - b.t);
  const label = (k: string, code: number) =>
    k === "disconnect" ? L(`Отключение от сервера${code ? ` (код ${code})` : ""}`, `Dropped from the server${code ? ` (code ${code})` : ""}`)
      : k === "rejoin" ? L("Автоперезаход", "Auto-rejoin")
        : k === "crash" ? L("Roblox вылетел", "Roblox crashed") : k;
  return (
    <ol className="stl">
      {items.map((it, k) => it.kind === "seg" ? (
        <li key={k} className="stl__item" style={{ ["--i" as string]: k }}>
          <span className="stl__time">{clock(it.t, lang)}</span>
          <span className="stl__dot" />
          <span className="stl__text">
            <span className="strong">{(it as { s: ReplaySegment }).s.name || `Place ${(it as { s: ReplaySegment }).s.placeId}`}</span>
            <span className="muted small"> · {span((it as { s: ReplaySegment }).s.end - (it as { s: ReplaySegment }).s.start, ru)}{(it as { s: ReplaySegment }).s.location ? ` · ${(it as { s: ReplaySegment }).s.location}` : ""}{(it as { s: ReplaySegment }).s.privateServer ? L(" · приватный", " · private") : ""}</span>
          </span>
        </li>
      ) : (
        <li key={k} className={`stl__item stl__item--${it.kind}`} style={{ ["--i" as string]: k }}>
          <span className="stl__time">{clock(it.t, lang)}</span>
          <span className="stl__dot" />
          <span className="stl__text small">{label(it.kind, (it as { code: number }).code)}</span>
        </li>
      ))}
      <li className="stl__item stl__item--end" style={{ ["--i" as string]: items.length }}>
        <span className="stl__time">{clock(run.end, lang)}</span>
        <span className="stl__dot" />
        <span className="stl__text small muted">{L("Roblox закрыт", "Roblox closed")}</span>
      </li>
    </ol>
  );
}

/** The summary that opens when Roblox closes (Settings → Roblox can turn it off). */
export function SessionSummary() {
  const { L, settings, update } = useStore();
  const [id, setId] = useState<number | null>(null);
  useEffect(() => {
    // AniBlox Mini stays as it was: the summary doesn't pop up there (sessions are still kept)
    const off = listen<number>("replay:show", (e) => { if (!document.documentElement.classList.contains("is-mini")) setId(e.payload); });
    return () => void off.then((f) => f());
  }, []);
  return (
    <GuideWindow open={id != null} onClose={() => setId(null)} icon="activity" title={L("Итог сессии", "Session summary")}>
      {id != null && <SessionDetail id={id} />}
      <div className="row ssum__foot">
        <label className="check">
          <input type="checkbox" checked={settings?.sessionReport ?? true} onChange={(e) => void update({ sessionReport: e.target.checked })} />
          {L("Показывать после закрытия Roblox", "Show after Roblox closes")}
        </label>
        <button className="btn" onClick={() => setId(null)}>{L("Закрыть", "Close")}</button>
      </div>
    </GuideWindow>
  );
}

/** The Activity page's tile: the last 5 sessions, or all of them. */
export function Sessions() {
  const { L, fail, remember } = useStore();
  const [list, setList] = useState<ReplayBrief[]>([]);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    const load = () => void api.replayList().then(setList).catch(fail);
    load();
    const off = listen("replay:new", load);
    return () => void off.then((f) => f());
  }, [fail]);
  if (!list.length) return null;
  const shown = all ? list : list.slice(0, 5);
  return (
    <section className="tile">
      <div className="tile__head">
        <h2 className="tile__title"><Icon name="activity" size={17} /> {L("Сессии", "Sessions")} <span className="muted">· {list.length}</span></h2>
        <button className="linkbtn" onClick={async () => {
          const was = list;
          const clear = async () => { await api.replayClear(); setList([]); };
          try {
            await clear();
            remember(L(`Сессии очищены (${was.length})`, `Sessions cleared (${was.length})`), async () => { await api.replayUnclear(); setList(await api.replayList()); }, clear);
          } catch (e) { fail(e); }
        }}>{L("Очистить", "Clear")}</button>
      </div>
      <div className="sruns">
        {shown.map((b, i) => <SessionRow key={b.id} b={b} i={i} open={open === b.id} onToggle={() => setOpen(open === b.id ? null : b.id)} />)}
      </div>
      {list.length > 5 && (
        <button className="btn btn--ghost hist__more" onClick={() => setAll(!all)}>{all ? L("Только последние", "Only the latest") : L(`Вся история (${list.length})`, `All history (${list.length})`)}</button>
      )}
    </section>
  );
}
