import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api } from "./api";
import { useStore } from "./store";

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
}

interface Edit { on: boolean; x: number; y: number; scale: number; rot: number }

/** What the panel shows while it is being moved and no game data has come yet. */
const SAMPLE: Data = { fps: 144, ping: 38, serverFps: null, serverPing: null, showFps: true, showPing: true, showServer: false, corner: "tr", scale: 1, rot: 0, fpsMissing: false };

// colour: green is fine, yellow is so-so, red is bad
const tone = (v: number | null, good: number, ok: number, higher = true) =>
  v == null ? "" : (higher ? v >= good : v <= good) ? "ov--good" : (higher ? v >= ok : v <= ok) ? "ov--ok" : "ov--bad";

function Rows({ d }: { d: Data }) {
  const { L } = useStore();
  const rows: [string, string, string, string][] = [];
  if (d.showFps) rows.push(["fps", d.fps != null ? String(d.fps) : d.fpsMissing ? L("выкл.", "off") : "…", "FPS", tone(d.fps, 55, 30)]);
  // "~": the server doesn't answer pings, the number is worked out from the distance
  if (d.showPing) rows.push(["ping", d.ping != null ? (d.pingRough ? "~" : "") + d.ping : "…", L("мс", "ms"), tone(d.ping, 80, 160, false)]);
  // the server's state is shown only once Roblox's list has it
  if (d.showServer && d.serverFps != null) rows.push(["sfps", String(Math.round(d.serverFps)), L("FPS сервера", "server FPS"), tone(d.serverFps, 55, 40)]);
  if (d.showServer && d.serverPing != null) rows.push(["sping", String(d.serverPing), L("мс у игроков", "ms players"), tone(d.serverPing, 100, 200, false)]);
  if (!rows.length) rows.push(["none", "—", "", ""]);
  return (
    <>
      {rows.map(([k, v, unit, c], i) => (
        // a new colour (fine → so-so → bad) pops the number once
        <div key={k} className={`ov__row ${c}`} style={{ ["--i" as string]: i }}><b key={c}>{v}</b>{unit && <span>{unit}</span>}</div>
      ))}
    </>
  );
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
  if (edit) return <EditMode d={d && (d.fps || d.ping) ? d : { ...SAMPLE, ...(d ? { showFps: d.showFps, showPing: d.showPing, showServer: d.showServer } : {}) }} start={edit} leaving={leaving} />;
  if (!d) return null;
  return <Panel d={d} />;
}

function Panel({ d }: { d: Data }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const sent = useRef("");
  const scale = d.scale > 0 ? d.scale : 1;
  const rot = d.rot || 0;
  // the window is made as big as the panel: the page tells its size (turned and scaled)
  // (worked out from its own size, so the appear animation doesn't make the window too small)
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const a = (rot * Math.PI) / 180, w = el.offsetWidth, h = el.offsetHeight;
    const bw = (w * Math.abs(Math.cos(a)) + h * Math.abs(Math.sin(a))) * scale;
    const bh = (w * Math.abs(Math.sin(a)) + h * Math.abs(Math.cos(a))) * scale;
    const box = `${Math.ceil(bw)}x${Math.ceil(bh)}`;
    if (box === sent.current) return; // told once per size, not every second
    sent.current = box;
    void api.overlayBox(Math.ceil(bw), Math.ceil(bh)).catch(() => { sent.current = ""; });
  });
  return (
    <div className="ovw">
      <div ref={ref} className="ov" style={{ transform: `rotate(${rot}deg) scale(${scale})` }}>
        <Rows d={d} />
      </div>
    </div>
  );
}

export interface OverlayPos { x: number; y: number; scale: number; rot: number }

/** The panel with its white frame, the turn knob and the size corner: dragged inside `area`
 *  (the game window in the game, a picture of it in the launcher). `view` scales the picture:
 *  in the launcher the frame stands for a full 1920-wide game. */
export function OverlayCanvas({ d, pos, setPos, onSave, area, view = 1, bump = 0 }: {
  d: Data; pos: OverlayPos; setPos: (f: (p: OverlayPos) => OverlayPos) => void; onSave: (p: OverlayPos) => void;
  area: React.RefObject<HTMLElement | null>; view?: number; bump?: number;
}) {
  const { L } = useStore();
  const [grab, setGrab] = useState(false);
  const posRef = useRef(pos);
  posRef.current = pos;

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
    let last = p0;
    const onMove = (ev: PointerEvent) => {
      let n = p0;
      if (kind === "move") {
        n = { ...p0, x: Math.min(1, Math.max(0, (cx - r.left + ev.clientX - sx) / W)), y: Math.min(1, Math.max(0, (cy - r.top + ev.clientY - sy) / H)) };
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
      <div key={bump} className={`ove__panel ${grab ? "ove__panel--grab" : ""} ${bump ? "ove__panel--reset" : ""}`}
        style={{ left: `${pos.x * 100}%`, top: `${pos.y * 100}%`, transform: `translate(-50%, -50%) rotate(${pos.rot}deg)` }} onPointerDown={drag("move")}>
        {/* only the numbers grow: the frame and its handles keep their size, easy to grab */}
        <div className="ov ov--edit" style={{ zoom: pos.scale * view }}><Rows d={d} /></div>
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

  return (
    <div ref={area} className={`ove ${leaving ? "ove--out" : ""}`} onWheel={(e) => wheelScale(e, setPos, save)}>
      <div className="ove__hint">
        <b>{L("Положение оверлея", "Overlay position")}</b>
        <span>{L("Перетащите панель. Уголок или колёсико — размер, кружок сверху — поворот, стрелки — точная подгонка.", "Drag the panel. The corner or the wheel sets its size, the knob above turns it, arrow keys fine-tune.")}</span>
        <div className="ove__btns">
          <button onClick={cancel}>{L("Отмена", "Cancel")}</button>
          <button onClick={reset}>{L("Сбросить размер и поворот", "Reset size and turn")}</button>
          <button className="ove__done" onClick={done}>{L("Готово", "Done")} <kbd>Esc</kbd></button>
        </div>
        <small>{L(`${keys} в игре — открыть или закрыть эту настройку`, `${keys} in the game opens or closes this`)}</small>
      </div>
      <OverlayCanvas d={d} pos={pos} setPos={setPos} onSave={save} area={area} bump={bump} />
    </div>
  );
}
