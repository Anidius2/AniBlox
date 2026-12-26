import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type NoteStyle } from "./api";
import { useStore } from "./store";
import { NoteCard, SAMPLE_NOTE } from "./OverlayNote";

interface Data {
  fps: number | null;
  ping: number | null;
  pingRough?: boolean;
  serverFps: number | null;
  serverPing: number | null;
  showFps: boolean;
  showPing: boolean;
  showServer: boolean;
  corner: string;
  scale: number;
  rot: number;
  fpsMissing: boolean;
  players?: number | null;
  maxPlayers?: number | null;
  region?: string;
  /** unix seconds the game started */
  since?: number;
  cpu?: number | null;
  gpu?: number | null;
  /** the rows turned on, in order */
  rows?: string[];
  style?: string;
  /** the panel's centre, 0…1 of the game window (below 0: it stands in `corner`) */
  x?: number;
  y?: number;
  /** rows pulled out of the panel to their own spot */
  detached?: Record<string, { x: number; y: number }>;
}

interface Edit {
  on: boolean; x: number; y: number; scale: number; rot: number;
  noteOn?: boolean; noteX?: number; noteY?: number; noteScale?: number; noteStyle?: NoteStyle;
  detached?: Record<string, { x: number; y: number }>;
}

type Det = Record<string, { x: number; y: number }>;

/** The rows turned on, in order: all of them, or just the panel's / just the detached ones. */
function rowList(d: Data): string[] {
  return d.rows ?? ([d.showFps && "fps", d.showPing && "ping", d.showServer && "server"].filter(Boolean) as string[]);
}

/** A pop-up's size by its look (CSS px), the same as overlay.rs → note_size. */
export const NOTE_SIZE: Record<NoteStyle, [number, number]> = { card: [360, 96], line: [440, 56], text: [440, 78] };

/** What the panel shows while it is being moved and no game data has come yet. */
const SAMPLE: Data = {
  fps: 144, ping: 38, serverFps: 59.8, serverPing: 74, showFps: true, showPing: true, showServer: false, corner: "tr", scale: 1, rot: 0, fpsMissing: false,
  players: 24, maxPlayers: 30, region: "Frankfurt, DE", since: Math.floor(Date.now() / 1000) - 1834, cpu: 37, gpu: 64,
};

/** "1:02:05" / "12:40": the time since `since`. */
const clock = (since: number) => {
  const t = Math.max(0, Math.floor(Date.now() / 1000) - since);
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  const two = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
};

// colour: green is fine, yellow is so-so, red is bad
const tone = (v: number | null, good: number, ok: number, higher = true) =>
  v == null ? "" : (higher ? v >= good : v <= good) ? "ov--good" : (higher ? v >= ok : v <= ok) ? "ov--ok" : "ov--bad";

function Rows({ d, only }: { d: Data; only?: string[] }) {
  const { L } = useStore();
  const rows: [string, string, string, string][] = [];
  // all the rows turned on, or just the ones asked for (a detached row shows on its own)
  const list = (only ?? rowList(d));
  for (const id of list) {
    if (id === "fps") rows.push(["fps", d.fps != null ? String(d.fps) : d.fpsMissing ? L("выкл.", "off") : "…", "FPS", tone(d.fps, 55, 30)]);
    // "~": the server doesn't answer pings, the number is worked out from the distance
    else if (id === "ping") rows.push(["ping", d.ping != null ? (d.pingRough ? "~" : "") + d.ping : "…", L("мс", "ms"), tone(d.ping, 80, 160, false)]);
    else if (id === "server") {
      // the server's state is shown only once Roblox's list has it
      if (d.serverFps != null) rows.push(["sfps", String(Math.round(d.serverFps)), L("FPS сервера", "server FPS"), tone(d.serverFps, 55, 40)]);
      if (d.serverPing != null) rows.push(["sping", String(d.serverPing), L("мс у игроков", "ms players"), tone(d.serverPing, 100, 200, false)]);
    } else if (id === "players") {
      if (d.players != null) rows.push(["players", d.maxPlayers ? `${d.players}/${d.maxPlayers}` : String(d.players), L("игроков", "players"), ""]);
    } else if (id === "region") {
      if (d.region) rows.push(["region", d.region, "", "ov--text"]);
    } else if (id === "time") {
      if (d.since) rows.push(["time", clock(d.since), L("в игре", "in game"), ""]);
    } else if (id === "cpu") rows.push(["cpu", d.cpu != null ? `${d.cpu}%` : "…", L("ЦП", "CPU"), tone(d.cpu ?? null, 70, 90, false)]);
    else if (id === "gpu") rows.push(["gpu", d.gpu != null ? `${d.gpu}%` : "…", L("ГП", "GPU"), tone(d.gpu ?? null, 85, 97, false)]);
  }
  if (!rows.length) rows.push(["none", "—", "", ""]);
  return (
    <>
      {rows.map(([k, v, unit, c], i) => (
        // a new colour (fine → so-so → bad) pops the number once
        <div key={k} className={`ov__row ov__row--${k} ${c} ${i === 0 ? "ov__row--first" : ""}`} style={{ ["--i" as string]: i }}><b key={c}>{v}</b><span>{unit}</span></div>
      ))}
    </>
  );
}

/** The panel's rows in its look (stack, line, plate, chips, mini, big). */
export function PanelBody({ d, edit = false, only }: { d: Data; edit?: boolean; only?: string[] }) {
  return <div className={`ov ov--${d.style || "stack"} ${edit ? "ov--edit" : ""}`}><Rows d={d} only={only} /></div>;
}

/** Short names of the rows, for the "detach" chips. */
const ROW_NAME: Record<string, [string, string]> = {
  fps: ["FPS", "FPS"], ping: ["Пинг", "Ping"], server: ["Сервер", "Server"], players: ["Игроки", "Players"],
  region: ["Регион", "Region"], time: ["Время", "Time"], cpu: ["ЦП", "CPU"], gpu: ["ГП", "GPU"],
};

/** Where the panel sits in its full-area window: at a fraction, or tucked into a corner. */
function panelPlace(x: number | undefined, y: number | undefined, corner: string): { style: React.CSSProperties; origin: string } {
  if ((x ?? -1) >= 0 && (y ?? -1) >= 0) return { style: { left: `${(x as number) * 100}%`, top: `${(y as number) * 100}%`, transform: "translate(-50%, -50%)" }, origin: "center" };
  const left = corner.endsWith("l"), top = !corner.startsWith("b");
  return {
    style: { left: left ? "12px" : "auto", right: left ? "auto" : "12px", top: top ? "12px" : "auto", bottom: top ? "auto" : "12px" },
    origin: `${top ? "top" : "bottom"} ${left ? "left" : "right"}`,
  };
}

/** The panel over the game (its own window, see overlay.rs): clean numbers with an outline, no
 *  background. Alt+O in the game turns on moving it: the game darkens, the panel gets a white
 *  frame, and it can be dragged, resized by its corner and turned by the knob above it. */
export function Overlay() {
  const [d, setD] = useState<Data | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    const offs = [
      listen<Data>("overlay:data", (e) => setD(e.payload)),
      listen<Edit>("overlay:edit", (e) => { setLeaving(false); setEdit(e.payload.on ? e.payload : null); }),
      // the setup closes: it folds away first (AniBlox waits for it)
      listen("overlay:leave", () => setLeaving(true)),
    ];
    // the window may have just been made for a setup that already started
    void api.overlayEditState().then((st) => { if (st?.on) setEdit(st); }).catch(() => {});
    return () => offs.forEach((o) => void o.then((f) => f()));
  }, []);
  // set up without a game: sample numbers with the chosen rows
  if (edit) return <EditMode d={d && (d.fps || d.ping) ? d : { ...SAMPLE, ...(d ? { showFps: d.showFps, showPing: d.showPing, showServer: d.showServer, rows: d.rows, style: d.style } : {}) }} start={edit} leaving={leaving} />;
  if (!d) return null;
  return <Panel d={d} />;
}

function Panel({ d }: { d: Data }) {
  const scale = d.scale > 0 ? d.scale : 1;
  const rot = d.rot || 0;
  const det = d.detached ?? {};
  const all = rowList(d);
  const docked = all.filter((id) => !det[id]);
  const detIds = all.filter((id) => det[id]);
  const panel = panelPlace(d.x, d.y, d.corner);
  return (
    <div className="ovw ovw--full">
      {docked.length > 0 && (
        <div className="ovpos" style={panel.style}>
          <div className={`ov ov--${d.style || "stack"}`} style={{ transform: `rotate(${rot}deg) scale(${scale})`, transformOrigin: panel.origin }}>
            <Rows d={d} only={docked} />
          </div>
        </div>
      )}
      {detIds.map((id) => (
        <div key={id} className="ovpos" style={{ left: `${det[id].x * 100}%`, top: `${det[id].y * 100}%`, transform: "translate(-50%, -50%)" }}>
          <div className={`ov ov--${d.style || "stack"}`} style={{ transform: `scale(${scale})` }}><Rows d={d} only={[id]} /></div>
        </div>
      ))}
    </div>
  );
}

export interface OverlayPos { x: number; y: number; scale: number; rot: number }

/** The panel with its white frame, the turn knob and the size corner: dragged inside `area`
 *  (the game window in the game, a picture of it in the launcher). `view` scales the picture:
 *  in the launcher the frame stands for a full 1920-wide game. */
export function OverlayCanvas({ d, pos, setPos, onSave, area, view = 1, bump = 0, only }: {
  d: Data; pos: OverlayPos; setPos: (f: (p: OverlayPos) => OverlayPos) => void; onSave: (p: OverlayPos) => void;
  area: React.RefObject<HTMLElement | null>; view?: number; bump?: number; only?: string[];
}) {
  const { L } = useStore();
  const [grab, setGrab] = useState(false);
  const posRef = useRef(pos);
  posRef.current = pos;
  const panel = useRef<HTMLDivElement | null>(null);

  // one drag at a time: moving the panel, its size or its turn
  const drag = (kind: "move" | "size" | "turn") => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = area.current?.getBoundingClientRect() ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const W = r.width, H = r.height;
    const p0 = posRef.current;
    const cx = r.left + p0.x * W, cy = r.top + p0.y * H;
    const sx = e.clientX, sy = e.clientY;
    const d0 = Math.hypot(sx - cx, sy - cy) || 1;
    // the whole panel stays inside the area — its frame can't be dragged off screen. Half the
    // panel's size (as it is drawn now, rotation and zoom included) in fractions of the area
    const pr = panel.current?.getBoundingClientRect();
    const hx = pr ? Math.min(0.5, pr.width / 2 / W) : 0;
    const hy = pr ? Math.min(0.5, pr.height / 2 / H) : 0;
    const clampX = (v: number) => Math.min(1 - hx, Math.max(hx, v));
    const clampY = (v: number) => Math.min(1 - hy, Math.max(hy, v));
    let last = p0;
    const onMove = (ev: PointerEvent) => {
      let n = p0;
      if (kind === "move") {
        n = { ...p0, x: clampX((cx - r.left + ev.clientX - sx) / W), y: clampY((cy - r.top + ev.clientY - sy) / H) };
      } else if (kind === "size") {
        const sc = p0.scale * (Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0);
        n = { ...p0, scale: Math.round(Math.min(3, Math.max(0.5, sc)) * 100) / 100 };
      } else {
        let a = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
        a = ((a + 540) % 360) - 180;
        // Shift: steps of 15°; otherwise it sticks to straight angles when close
        if (ev.shiftKey) a = Math.round(a / 15) * 15;
        else { const near = Math.round(a / 90) * 90; if (Math.abs(a - near) < 5) a = near; }
        n = { ...p0, rot: Math.round(a) };
      }
      last = n;
      setPos(() => n);
    };
    setGrab(true);
    const onUp = () => {
      setGrab(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      onSave(last);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  return (
    <>
      <div ref={panel} key={bump} className={`ove__panel ${grab ? "ove__panel--grab" : ""} ${bump ? "ove__panel--reset" : ""}`}
        style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%`, transform: `translate(-50%, -50%) rotate(${pos.rot}deg)` }} onPointerDown={drag("move")}>
        {/* only the numbers grow: the frame and its handles keep their size, easy to grab */}
        <div style={{ zoom: pos.scale * view }}><PanelBody d={d} edit only={only} /></div>
        <i className="ove__turn" onPointerDown={drag("turn")} aria-label={L("Повернуть", "Turn")} />
        <i className="ove__size" onPointerDown={drag("size")} aria-label={L("Размер", "Size")} />
      </div>
      {(pos.rot !== 0 || pos.scale !== 1) && <div className="ove__val" key={`${Math.round(pos.scale * 20)}-${Math.round(pos.rot / 15)}`}>{Math.round(pos.scale * 100)}% · {pos.rot}°</div>}
    </>
  );
}

/** Keys while placing the panel: Esc/Enter finish, arrows nudge it (Shift: bigger steps). */
export function useOverlayKeys(done: () => void, setPos: (f: (p: OverlayPos) => OverlayPos) => void, save: (p: OverlayPos) => void) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === "Enter") { e.preventDefault(); done(); return; }
      const step = e.shiftKey ? 0.02 : 0.003;
      const move: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const m = move[e.key];
      if (m) {
        e.preventDefault();
        setPos((p) => { const n = { ...p, x: Math.min(1, Math.max(0, p.x + m[0])), y: Math.min(1, Math.max(0, p.y + m[1])) }; save(n); return n; });
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [done, setPos, save]);
}

/** The wheel over the panel's area: a little bigger or smaller. */
export const wheelScale = (e: React.WheelEvent, setPos: (f: (p: OverlayPos) => OverlayPos) => void, save: (p: OverlayPos) => void) =>
  setPos((p) => { const n = { ...p, scale: Math.round(Math.min(3, Math.max(0.5, p.scale - Math.sign(e.deltaY) * 0.05)) * 100) / 100 }; save(n); return n; });

/** A sample for the launcher's own editor: the numbers the panel would show. */
export const OVERLAY_SAMPLE = SAMPLE;
export type OverlayData = Data;

/** The pop-ups' place: a sample card moved and sized along with the panel. */
function NotePlace({ start, area }: { start: Edit; area: React.RefObject<HTMLElement | null> }) {
  const { L, lang } = useStore();
  const ru = lang === "ru";
  const look = start.noteStyle ?? "card";
  const [p, setP] = useState({ x: start.noteX ?? 0.5, y: start.noteY ?? 0.1, scale: start.noteScale ?? 1 });
  const [grab, setGrab] = useState(false);
  const [w, h] = NOTE_SIZE[look];
  const drag = (kind: "move" | "size") => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = area.current?.getBoundingClientRect() ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const p0 = p, sx = e.clientX, sy = e.clientY;
    const cx = r.left + p0.x * r.width, cy = r.top + p0.y * r.height;
    const d0 = Math.hypot(sx - cx, sy - cy) || 1;
    // the card stays fully inside the game window
    const hx = Math.min(0.5, (w * p0.scale) / 2 / r.width), hy = Math.min(0.5, (h * p0.scale) / 2 / r.height);
    let last = p0;
    const onMove = (ev: PointerEvent) => {
      last = kind === "move"
        ? { ...p0, x: Math.min(1 - hx, Math.max(hx, (cx - r.left + ev.clientX - sx) / r.width)), y: Math.min(1 - hy, Math.max(hy, (cy - r.top + ev.clientY - sy) / r.height)) }
        : { ...p0, scale: Math.round(Math.min(2, Math.max(0.5, p0.scale * (Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0))) * 100) / 100 };
      setP(last);
    };
    setGrab(true);
    const onUp = () => {
      setGrab(false);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      void api.overlayEditMove(last.x, last.y, last.scale, 0, "note").catch(() => {});
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };
  return (
    <div className={`ove__note ${grab ? "ove__panel--grab" : ""}`} onPointerDown={drag("move")} onWheel={(e) => e.stopPropagation()}
      style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: w * p.scale, height: h * p.scale }}>
      <div style={{ zoom: p.scale, width: w, height: h }} className="gnbox"><NoteCard note={SAMPLE_NOTE(ru)} look={look} /></div>
      <span className="ove__tag">{L("Уведомления", "Pop-ups")}</span>
      <i className="ove__size" onPointerDown={drag("size")} aria-label={L("Размер", "Size")} />
    </div>
  );
}

/** A row pulled out of the panel, placed on its own in the editor: draggable, kept inside the
 *  screen, with a button to send it back to the panel. */
function DetachedWidget({ id, d, start, area, scale, onMove, onDock }: {
  id: string; d: Data; start: { x: number; y: number }; area: React.RefObject<HTMLElement | null>;
  scale: number; onMove: (id: string, x: number, y: number) => void; onDock: (id: string) => void;
}) {
  const { L, lang } = useStore();
  const [p, setP] = useState(start);
  const [grab, setGrab] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const drag = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const r = area.current?.getBoundingClientRect() ?? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    const p0 = p, sx = e.clientX, sy = e.clientY;
    const cx = r.left + p0.x * r.width, cy = r.top + p0.y * r.height;
    const br = box.current?.getBoundingClientRect();
    const hx = br ? Math.min(0.5, br.width / 2 / r.width) : 0, hy = br ? Math.min(0.5, br.height / 2 / r.height) : 0;
    let last = p0;
    const onMoveEv = (ev: PointerEvent) => {
      last = { x: Math.min(1 - hx, Math.max(hx, (cx - r.left + ev.clientX - sx) / r.width)), y: Math.min(1 - hy, Math.max(hy, (cy - r.top + ev.clientY - sy) / r.height)) };
      setP(last);
    };
    setGrab(true);
    const onUp = () => {
      setGrab(false);
      window.removeEventListener("pointermove", onMoveEv);
      window.removeEventListener("pointerup", onUp);
      onMove(id, last.x, last.y);
    };
    window.addEventListener("pointermove", onMoveEv);
    window.addEventListener("pointerup", onUp);
  };
  const name = ROW_NAME[id] ? (lang === "ru" ? ROW_NAME[id][0] : ROW_NAME[id][1]) : id;
  return (
    <div ref={box} className={`ove__det ${grab ? "ove__panel--grab" : ""}`} style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }} onPointerDown={drag} onWheel={(e) => e.stopPropagation()}>
      <div style={{ zoom: scale }}><div className={`ov ov--${d.style || "stack"} ov--edit`}><Rows d={d} only={[id]} /></div></div>
      <span className="ove__tag">{name}</span>
      <button className="ove__dock" onPointerDown={(e) => e.stopPropagation()} onClick={() => onDock(id)} aria-label={L("Вернуть в панель", "Back to the panel")}>⤵</button>
    </div>
  );
}

function EditMode({ d, start, leaving }: { d: Data; start: Edit; leaving: boolean }) {
  const { L, settings } = useStore();
  const [pos, setPosState] = useState<OverlayPos>({ x: start.x, y: start.y, scale: start.scale > 0 ? start.scale : 1, rot: start.rot || 0 });
  const setPos = useCallback((f: (p: OverlayPos) => OverlayPos) => setPosState(f), []);
  const posRef = useRef(pos);
  posRef.current = pos;
  const save = useCallback((p: OverlayPos = posRef.current) => void api.overlayEditMove(p.x, p.y, p.scale, p.rot).catch(() => {}), []);
  const done = useCallback(() => { save(); void api.overlayEdit(false).catch(() => {}); }, [save]);
  // the panel goes back where it was
  const cancel = useCallback(() => {
    setPos(() => ({ x: start.x, y: start.y, scale: start.scale > 0 ? start.scale : 1, rot: start.rot || 0 }));
    void api.overlayEditCancel().catch(() => {});
  }, [setPos, start]);
  const [bump, setBump] = useState(0);
  const keys = settings?.hotkeys?.overlay || "Alt+O";
  const area = useRef<HTMLDivElement | null>(null);
  useOverlayKeys(done, setPos, save);
  const reset = () => { setBump((b) => b + 1); setPos((p) => { const n = { ...p, scale: 1, rot: 0 }; save(n); return n; }); };

  // rows pulled out of the panel, placed on their own
  const [det, setDet] = useState<Det>(start.detached ?? {});
  const pushDet = useCallback((m: Det) => { setDet(m); void api.overlayEditDetached(m).catch(() => {}); }, []);
  const all = rowList(d);
  const docked = all.filter((id) => !det[id]);
  const detIds = all.filter((id) => det[id]);
  const detach = (id: string) => { const n = Object.keys(det).length; pushDet({ ...det, [id]: { x: Math.min(0.9, 0.5 + n * 0.05), y: Math.min(0.9, 0.5 + n * 0.05) } }); };
  const dock = (id: string) => { const m = { ...det }; delete m[id]; pushDet(m); };
  const moveDet = (id: string, x: number, y: number) => pushDet({ ...det, [id]: { x, y } });

  return (
    <div ref={area} className={`ove ${leaving ? "ove--out" : ""}`} onWheel={(e) => wheelScale(e, setPos, save)}>
      <div className="ove__hint">
        <b>{L("Положение оверлея", "Overlay position")}</b>
        <span>{L("Перетащите панель и уведомления. Уголок или колёсико — размер, кружок сверху — поворот, стрелки — точная подгонка панели.", "Drag the panel and the pop-ups. The corner or the wheel sets the size, the knob above turns the panel, arrow keys fine-tune it.")}</span>
        <div className="ove__btns">
          <button onClick={cancel}>{L("Отмена", "Cancel")}</button>
          <button onClick={reset}>{L("Сбросить размер и поворот", "Reset size and turn")}</button>
          <button className="ove__done" onClick={done}>{L("Готово", "Done")} <kbd>Esc</kbd></button>
        </div>
        <small>{L(`${keys} в игре — открыть или закрыть эту настройку`, `${keys} in the game opens or closes this`)}</small>
      </div>
      {docked.length > 0 && <OverlayCanvas d={d} pos={pos} setPos={setPos} onSave={save} area={area} bump={bump} only={docked} />}
      {detIds.map((id) => (
        <DetachedWidget key={id} id={id} d={d} start={det[id]} area={area} scale={pos.scale} onMove={moveDet} onDock={dock} />
      ))}
      {docked.length > 0 && (
        <div className="ove__pull">
          <span>{L("Отцепить:", "Detach:")}</span>
          {docked.map((id) => (
            <button key={id} onClick={() => detach(id)}>{ROW_NAME[id] ? (L(ROW_NAME[id][0], ROW_NAME[id][1])) : id}</button>
          ))}
        </div>
      )}
      {start.noteOn && <NotePlace start={start} area={area} />}
    </div>
  );
}
