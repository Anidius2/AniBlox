import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type NoteStyle, type OverlayGroup, type OverlayRow, type OverlayStyle } from "./api";
import { useStore } from "./store";
import { NoteCard, SAMPLE_NOTE } from "./OverlayNote";

/** A panel apart from the main one, as the overlay draws it (overlay.rs → GroupData). */
interface GroupData { id: string; rows: string[]; x: number; y: number; scale: number; rot: number; style: string }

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
  temp?: number | null;
  /** the main panel's rows that are on, in order */
  rows?: string[];
  /** the main panel's look */
  style?: string;
  /** the main panel's centre, 0…1 of the game window (below 0: it stands in `corner`) */
  x?: number;
  y?: number;
  /** the other panels */
  groups?: GroupData[];
}

/** The setup, as overlay.rs starts it (edit_state). */
interface Edit {
  on: boolean; x: number; y: number; scale: number; rot: number;
  noteOn?: boolean; noteX?: number; noteY?: number; noteScale?: number; noteStyle?: NoteStyle;
  /** every panel with all its rows; the main one is "main" */
  groups?: OverlayGroup[];
  defStyle?: string;
  onRows?: string[];
}

/** The rows turned on, in order (the main panel's). */
function rowList(d: Data): string[] {
  return d.rows ?? ([d.showFps && "fps", d.showPing && "ping", d.showServer && "server"].filter(Boolean) as string[]);
}

/** A pop-up's size by its look (CSS px), the same as overlay.rs → note_size. */
export const NOTE_SIZE: Record<NoteStyle, [number, number]> = { card: [360, 96], line: [440, 56], text: [440, 88] };

/** What the panel shows while it is being moved and no game data has come yet. */
const SAMPLE: Data = {
  fps: 144, ping: 38, serverFps: 59.8, serverPing: 74, showFps: true, showPing: true, showServer: false, corner: "tr", scale: 1, rot: 0, fpsMissing: false,
  players: 24, maxPlayers: 30, region: "Frankfurt, DE", since: Math.floor(Date.now() / 1000) - 1834, cpu: 37, gpu: 64, temp: 61,
};

const STYLES: OverlayStyle[] = ["stack", "line", "plate", "chips", "mini", "big"];
/** The window's size as one value: changes when the game goes fullscreen or back (F11), or its
 *  window is resized — things that keep panels inside it look again then. */
function useViewport(): string {
  const [v, setV] = useState(() => `${window.innerWidth}x${window.innerHeight}`);
  useEffect(() => {
    let t = 0;
    const on = () => { window.clearTimeout(t); t = window.setTimeout(() => setV(`${window.innerWidth}x${window.innerHeight}`), 60); };
    window.addEventListener("resize", on);
    return () => { window.removeEventListener("resize", on); window.clearTimeout(t); };
  }, []);
  return v;
}

/** Rows side by side (not one under another) in these looks. */
const ACROSS = (st: string) => st === "line" || st === "chips" || st === "mini";

/** Keeps items that were just removed on screen for a moment, marked as leaving (to fold away). */
function useLeaving<T extends { id: string }>(list: T[], skip?: React.MutableRefObject<Set<string>>, ms = 280): (T & { leaving?: boolean })[] {
  const [gone, setGone] = useState<T[]>([]);
  const prev = useRef<T[]>(list);
  const ids = list.map((x) => x.id).join("|");
  useLayoutEffect(() => {
    const now = new Set(list.map((x) => x.id));
    const out = prev.current.filter((x) => !now.has(x.id) && !skip?.current.has(x.id));
    prev.current = list;
    skip?.current.clear();
    if (!out.length) return;
    setGone((g) => [...g.filter((x) => !now.has(x.id) && !out.some((o) => o.id === x.id)), ...out]);
    window.setTimeout(() => setGone((g) => g.filter((x) => !out.some((o) => o.id === x.id))), ms);
  }, [ids]); // eslint-disable-line react-hooks/exhaustive-deps
  const live = new Set(list.map((x) => x.id));
  return [...list, ...gone.filter((x) => !live.has(x.id)).map((x) => ({ ...x, leaving: true }))];
}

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

type Line = [string, string, string, string];

/** One setting row's lines (the server row has two: its FPS and its players' ping). */
function linesOf(id: string, d: Data, L: (ru: string, en: string) => string): Line[] {
  if (id === "fps") return [["fps", d.fps != null ? String(d.fps) : d.fpsMissing ? L("выкл.", "off") : "…", "FPS", tone(d.fps, 55, 30)]];
  // "~": the server doesn't answer pings, the number is worked out from the distance
  if (id === "ping") return [["ping", d.ping != null ? (d.pingRough ? "~" : "") + d.ping : "…", L("мс", "ms"), tone(d.ping, 80, 160, false)]];
  if (id === "server") {
    // the server's state is shown only once Roblox's list has it
    const out: Line[] = [];
    if (d.serverFps != null) out.push(["sfps", String(Math.round(d.serverFps)), L("FPS сервера", "server FPS"), tone(d.serverFps, 55, 40)]);
    if (d.serverPing != null) out.push(["sping", String(d.serverPing), L("мс у игроков", "ms players"), tone(d.serverPing, 100, 200, false)]);
    return out;
  }
  if (id === "players") return d.players != null ? [["players", d.maxPlayers ? `${d.players}/${d.maxPlayers}` : String(d.players), L("игроков", "players"), ""]] : [];
  if (id === "region") return d.region ? [["region", d.region, "", "ov--text"]] : [];
  if (id === "time") return d.since ? [["time", clock(d.since), L("в игре", "in game"), ""]] : [];
  if (id === "cpu") return [["cpu", d.cpu != null ? `${d.cpu}%` : "…", L("ЦП", "CPU"), tone(d.cpu ?? null, 70, 90, false)]];
  if (id === "gpu") return [["gpu", d.gpu != null ? `${d.gpu}%` : "…", L("ГП", "GPU"), tone(d.gpu ?? null, 85, 97, false)]];
  // the card's temperature: yellow from 80 °C, red from 88 °C (most cards slow down around 90)
  if (id === "temp") return [["temp", d.temp != null ? `${d.temp}°` : "…", L("ГП °C", "GPU °C"), tone(d.temp ?? null, 80, 88, false)]];
  return [];
}

/** The rows, each setting row in its own item (so the editor can grab, move and animate it). */
function Rows({ d, only, grip, hole }: { d: Data; only?: string[]; grip?: (id: string, e: React.PointerEvent) => void; hole?: string }) {
  const { L } = useStore();
  const items = (only ?? rowList(d)).map((id) => ({ id, lines: linesOf(id, d, L) })).filter((it) => it.lines.length);
  if (!items.length) return <div className="ov__row ov__row--first"><b>—</b><span /></div>;
  let n = 0;
  return (
    <>
      {items.map((it) => (
        <div key={it.id} className={`ov__item ${hole === it.id ? "ov__item--hole" : ""}`} data-id={it.id}>
          {it.lines.map(([k, v, unit, c]) => {
            const i = n++;
            // a new colour (fine → so-so → bad) pops the number once
            return <div key={k} className={`ov__row ov__row--${k} ${c} ${i === 0 ? "ov__row--first" : ""}`} style={{ ["--i" as string]: i }}><b key={c}>{v}</b><span>{unit}</span></div>;
          })}
          {grip && <i className="ove__grip" onPointerDown={(e) => grip(it.id, e)} />}
        </div>
      ))}
    </>
  );
}

/** Rows in a look (stack, line, plate, chips, mini, big). */
export function PanelBody({ d, edit = false, only, style, grip, hole }: {
  d: Data; edit?: boolean; only?: string[]; style?: string; grip?: (id: string, e: React.PointerEvent) => void; hole?: string;
}) {
  const st = style || d.style || "stack";
  // a new look: the panel pops in it
  return <div key={st} className={`ov ov--${st} ${edit ? "ov--edit" : ""}`}><Rows d={d} only={only} grip={grip} hole={hole} /></div>;
}

/** Where the main panel sits in its full-area window: at a fraction, or tucked into a corner. */
function panelPlace(x: number | undefined, y: number | undefined, corner: string): { style: React.CSSProperties; origin: string } {
  if ((x ?? -1) >= 0 && (y ?? -1) >= 0) return { style: { left: `${(x as number) * 100}%`, top: `${(y as number) * 100}%`, transform: "translate(-50%, -50%)" }, origin: "center" };
  const left = corner.endsWith("l"), top = !corner.startsWith("b");
  return {
    style: { left: left ? "12px" : "auto", right: left ? "auto" : "12px", top: top ? "12px" : "auto", bottom: top ? "auto" : "12px" },
    origin: `${top ? "top" : "bottom"} ${left ? "left" : "right"}`,
  };
}

/** The panels over the game (their own window, see overlay.rs): clean numbers with an outline, no
 *  background. Alt+O in the game turns on the setup: the game darkens, each panel gets a white
 *  frame, rows can be moved between panels. */
export function Overlay() {
  const [d, setD] = useState<Data | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [bye, setBye] = useState(false);
  useEffect(() => {
    const offs = [
      listen<Data>("overlay:data", (e) => { setBye(false); setD(e.payload); }),
      // the game closed or the overlay was turned off: the panels fold away, then the window hides
      listen("overlay:bye", () => setBye(true)),
      listen<Edit>("overlay:edit", (e) => { setLeaving(false); setEdit(e.payload.on ? e.payload : null); }),
      // the setup closes: it folds away first (AniBlox waits for it)
      listen("overlay:leave", () => setLeaving(true)),
    ];
    // the window may have just been made for a setup that already started
    void api.overlayEditState().then((st) => { if (st?.on) setEdit(st); }).catch(() => {});
    return () => offs.forEach((o) => void o.then((f) => f()));
  }, []);
  if (edit) return <EditMode d={editData(d)} start={edit} leaving={leaving} />;
  if (!d) return null;
  return <Panel d={d} bye={bye} />;
}

/** The numbers for the setup: the game's where there are some, a sample for the rest — every row
 *  is visible while placing it, even one the game has no number for yet. */
function editData(d: Data | null): Data {
  if (!d || !(d.fps || d.ping)) return { ...SAMPLE, style: d?.style };
  const out = { ...d };
  for (const k of ["serverFps", "serverPing", "players", "maxPlayers", "cpu", "gpu", "temp"] as const) if (out[k] == null) (out as Record<string, unknown>)[k] = SAMPLE[k];
  if (!out.region) out.region = SAMPLE.region;
  if (!out.since) out.since = SAMPLE.since;
  return out;
}

function Panel({ d, bye }: { d: Data; bye: boolean }) {
  const { L } = useStore();
  const scale = d.scale > 0 ? d.scale : 1;
  const main = panelPlace(d.x, d.y, d.corner);
  const rows = rowList(d);
  // a separate panel with nothing to show yet (no server data, say) stays hidden, no dash
  const groups = useLeaving((d.groups ?? []).filter((g) => g.rows.some((id) => linesOf(id, d, L).length)));
  const vp = useViewport();
  const wrap = useRef<HTMLDivElement | null>(null);
  // each panel stays fully on the game window: one that would stick out is nudged in (only how it
  // is drawn — its saved place is kept, so it returns there when the window is big again)
  useLayoutEffect(() => {
    for (const el of wrap.current?.querySelectorAll<HTMLElement>(":scope > .ovpos") ?? []) {
      el.style.translate = "";
      const r = el.getBoundingClientRect();
      const W = window.innerWidth, H = window.innerHeight, pad = 2;
      const dx = r.width > W ? (W - r.width) / 2 - r.left : r.left < pad ? pad - r.left : r.right > W - pad ? W - pad - r.right : 0;
      const dy = r.height > H ? (H - r.height) / 2 - r.top : r.top < pad ? pad - r.top : r.bottom > H - pad ? H - pad - r.bottom : 0;
      if (dx || dy) el.style.translate = `${Math.round(dx)}px ${Math.round(dy)}px`;
    }
  });
  void vp;
  return (
    <div ref={wrap} className={`ovw ovw--full ${bye ? "ovw--bye" : ""}`}>
      {rows.length > 0 && (
        <div className="ovpos" style={main.style}>
          <div style={{ transform: `rotate(${d.rot || 0}deg) scale(${scale})`, transformOrigin: main.origin }}>
            <PanelBody d={d} only={rows} />
          </div>
        </div>
      )}
      {groups.map((g) => (
        <div key={g.id} className={`ovpos ${g.leaving ? "ovpos--bye" : ""}`} style={{ left: `${g.x * 100}%`, top: `${g.y * 100}%`, transform: "translate(-50%, -50%)" }}>
          <div style={{ transform: `rotate(${g.rot || 0}deg) scale(${g.scale > 0 ? g.scale : 1})` }}>
            <PanelBody d={d} only={g.rows} style={g.style} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** A sample for the launcher's settings: the numbers the panel would show. */
export const OVERLAY_SAMPLE = SAMPLE;
export type OverlayData = Data;

/** The pop-ups' place: a sample card moved and sized along with the panels. */
function NotePlace({ start, area }: { start: Edit; area: React.RefObject<HTMLElement | null> }) {
  const { L, lang } = useStore();
  const ru = lang === "ru";
  const look = start.noteStyle ?? "card";
  const [p, setP] = useState({ x: start.noteX ?? 0.5, y: start.noteY ?? 0.1, scale: start.noteScale ?? 1 });
  const [grab, setGrab] = useState(false);
  const [w, h] = NOTE_SIZE[look];
  const vp = useViewport();
  // a place saved on a bigger screen (or the corner default) stays fully on this one
  useLayoutEffect(() => {
    const r = area.current?.getBoundingClientRect();
    if (!r) return;
    const hx = Math.min(0.5, (w * p.scale) / 2 / r.width), hy = Math.min(0.5, (h * p.scale) / 2 / r.height);
    const x = Math.min(1 - hx, Math.max(hx, p.x)), y = Math.min(1 - hy, Math.max(hy, p.y));
    if (x !== p.x || y !== p.y) setP({ ...p, x, y });
  }, [vp]); // eslint-disable-line react-hooks/exhaustive-deps
  const drag = (kind: "move" | "size") => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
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

// ---------------------------------------------------------------- the setup

/** The setup's state that "Done" saves and Ctrl+Z steps back through. */
interface Layout { groups: OverlayGroup[]; on: string[]; hide: OverlayRow[] }

/** A drag in progress. A row: from its panel, by its grip. A panel: by its body. */
interface Drag {
  kind: "row" | "group";
  gid: string;
  row?: string;
  /** pointer, relative to the setup area */
  px: number;
  py: number;
  /** a row: inside its own panel (being put in a new place there), else pulled out */
  inside: boolean;
  /** a row inside its panel: its place among the rows shown */
  idx: number;
  /** the panel it is held over, and whether holding has joined it */
  target: string | null;
  armed: boolean;
  /** a row: the pointer's offset from the row's centre when grabbed (CSS px) */
  ox: number;
  oy: number;
}

const JOIN_MS = 600;
const newId = () => `g${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** `full` with its shown rows put in the order of `shown` (rows that are off keep their slots). */
function reorderFull(full: string[], visible: Set<string>, shown: string[]): OverlayRow[] {
  let k = 0;
  return full.map((r) => (visible.has(r) ? shown[k++] : r)) as OverlayRow[];
}

function EditMode({ d, start, leaving }: { d: Data; start: Edit; leaving: boolean }) {
  const { L, settings } = useStore();
  const keys = settings?.hotkeys?.overlay || "Alt+O";
  const defStyle = start.defStyle || d.style || "stack";
  const initial = useRef<Layout>({
    groups: start.groups?.length ? start.groups : [{ id: "main", rows: rowList(d) as OverlayRow[], x: start.x, y: start.y, scale: start.scale > 0 ? start.scale : 1, rot: start.rot || 0, style: "" }],
    on: start.onRows ?? rowList(d),
    hide: [],
  });
  const [lay, setLay] = useState<Layout>(initial.current);
  const layRef = useRef(lay);
  layRef.current = lay;
  const history = useRef<{ lay: Layout; key?: string; at: number }[]>([]);
  const area = useRef<HTMLDivElement | null>(null);
  const frames = useRef(new Map<string, HTMLDivElement>());
  const [sel, setSel] = useState("main");
  const [drag, setDrag] = useState<Drag | null>(null);
  const [menu, setMenu] = useState<{ gid: string; x: number; y: number } | null>(null);
  const [flies, setFlies] = useState<{ key: string; g: OverlayGroup; tx: number; ty: number }[]>([]);
  const [toast, setToast] = useState<{ key: number; text: string } | null>(null);
  const [bump, setBump] = useState(0);

  const on = new Set(lay.on);
  const shownOf = (g: OverlayGroup): string[] => g.rows.filter((r) => on.has(r));
  const styleOf = (g: OverlayGroup) => g.style || defStyle;

  const send = (l: Layout) => void api.overlayEditLayout({ groups: l.groups, hide: l.hide }).catch(() => {});
  /** A change kept: saved for "Done", one Ctrl+Z step (steps with the same key in a row merge). */
  const commit = useCallback((next: Layout, before: Layout = layRef.current, key?: string) => {
    const h = history.current;
    const last = h[h.length - 1];
    if (!(key && last && last.key === key && Date.now() - last.at < 700)) h.push({ lay: before, key, at: Date.now() });
    else last.at = Date.now();
    if (h.length > 80) h.shift();
    layRef.current = next;
    setLay(next);
    send(next);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const live = (next: Layout) => { layRef.current = next; setLay(next); };
  const say = (text: string) => setToast({ key: Date.now(), text });

  const setGroup = (gid: string, f: (g: OverlayGroup) => OverlayGroup, l: Layout = layRef.current): Layout => ({ ...l, groups: l.groups.map((g) => (g.id === gid ? f(g) : g)) });

  const undo = useCallback(() => {
    const prev = history.current.pop();
    if (!prev) return;
    layRef.current = prev.lay;
    setLay(prev.lay);
    send(prev.lay);
    setBump((b) => b + 1);
    say(L("Отменено", "Undone"));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const done = useCallback(() => void api.overlayEdit(false).catch(() => {}), []);
  // everything goes back to how it was when the setup opened
  const cancel = () => {
    live(initial.current);
    history.current = [];
    void api.overlayEditCancel().catch(() => {});
  };
  const resetSizes = () => {
    commit({ ...layRef.current, groups: layRef.current.groups.map((g) => ({ ...g, scale: 1, rot: 0 })) });
    setBump((b) => b + 1);
  };

  // keys: Esc closes a menu or finishes, Ctrl+Z steps back, arrows nudge the panel last touched
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); if (menu) setMenu(null); else done(); return; }
      if (e.key === "Enter") { e.preventDefault(); done(); return; }
      if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "я" || e.code === "KeyZ")) { e.preventDefault(); undo(); return; }
      const step = e.shiftKey ? 0.02 : 0.003;
      const m = ({ ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] } as Record<string, [number, number]>)[e.key];
      if (m) {
        e.preventDefault();
        const id = layRef.current.groups.some((g) => g.id === sel && shownOf(g).length) ? sel : "main";
        commit(setGroup(id, (g) => ({ ...g, x: clamp01(g.x + m[0]), y: clamp01(g.y + m[1]) })), layRef.current, `nudge-${id}`);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [menu, sel, done, undo, commit]); // eslint-disable-line react-hooks/exhaustive-deps

  const areaRect = () => area.current?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight);

  /** The panel under the pointer (not `except`), a little wider than its frame. */
  const panelAt = (x: number, y: number, except: string): string | null => {
    for (const [gid, el] of frames.current) {
      if (gid === except || !el.isConnected) continue;
      const r = el.getBoundingClientRect();
      if (x >= r.left - 10 && x <= r.right + 10 && y >= r.top - 10 && y <= r.bottom + 10) return gid;
    }
    return null;
  };

  // holding over a panel joins it after a moment; leaving it before that doesn't
  const dwell = useRef<{ gid: string | null; armed: boolean; timer: number }>({ gid: null, armed: false, timer: 0 });
  const aim = (gid: string | null) => {
    if (dwell.current.gid === gid) return;
    window.clearTimeout(dwell.current.timer);
    dwell.current = { gid, armed: false, timer: 0 };
    setDrag((dr) => (dr ? { ...dr, target: gid, armed: false } : dr));
    if (gid) {
      dwell.current.timer = window.setTimeout(() => {
        if (dwell.current.gid !== gid) return;
        dwell.current.armed = true;
        setDrag((dr) => (dr && dr.target === gid ? { ...dr, armed: true } : dr));
      }, JOIN_MS);
    }
  };
  /** Ends the hold; the panel it had joined, if any. */
  const stopAim = (): string | null => {
    window.clearTimeout(dwell.current.timer);
    const joined = dwell.current.armed ? dwell.current.gid : null;
    dwell.current = { gid: null, armed: false, timer: 0 };
    return joined;
  };

  /** A panel dragged by its body: moved, kept on the screen; held over another one, joins it. */
  const grabGroup = (gid: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setMenu(null);
    setSel(gid);
    const before = layRef.current;
    const g0 = before.groups.find((g) => g.id === gid);
    const el = frames.current.get(gid);
    if (!g0 || !el) return;
    const r = areaRect();
    const fr = el.getBoundingClientRect();
    const hx = Math.min(0.5, fr.width / 2 / r.width), hy = Math.min(0.5, fr.height / 2 / r.height);
    const sx = e.clientX, sy = e.clientY;
    let cur: Drag = { kind: "group", gid, px: sx - r.left, py: sy - r.top, inside: true, idx: 0, target: null, armed: false, ox: 0, oy: 0 };
    setDrag(cur);
    let moved = false;
    const onMove = (ev: PointerEvent) => {
      if (Math.hypot(ev.clientX - sx, ev.clientY - sy) > 3) moved = true;
      const x = Math.min(1 - hx, Math.max(hx, g0.x + (ev.clientX - sx) / r.width));
      const y = Math.min(1 - hy, Math.max(hy, g0.y + (ev.clientY - sy) / r.height));
      live(setGroup(gid, (g) => ({ ...g, x, y }), { ...layRef.current }));
      aim(panelAt(ev.clientX, ev.clientY, gid));
      cur = { ...cur, px: ev.clientX - r.left, py: ev.clientY - r.top };
      setDrag((dr) => (dr ? { ...dr, px: cur.px, py: cur.py } : dr));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const joined = stopAim();
      setDrag(null);
      if (joined) mergeGroups(gid, joined, before);
      else if (moved) commit(layRef.current, before);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  /** All rows of `from` go to the end of `into`; `from` flies into it and goes (the main panel stays,
   *  empty, to take rows turned on later). */
  const mergeGroups = (from: string, into: string, before: Layout) => {
    const l = layRef.current;
    const a = l.groups.find((g) => g.id === from), b = l.groups.find((g) => g.id === into);
    if (!a || !b) return;
    const groups = l.groups
      .map((g) => (g.id === into ? { ...g, rows: [...g.rows, ...a.rows.filter((r) => !g.rows.includes(r))] } : g.id === from ? { ...g, rows: [] as OverlayRow[] } : g))
      .filter((g) => g.id === "main" || g.rows.length);
    const r = areaRect();
    setFlies((f) => [...f, { key: `${from}-${Date.now()}`, g: a, tx: (b.x - a.x) * r.width, ty: (b.y - a.y) * r.height }]);
    commit({ ...l, groups }, before);
    setSel(into);
    say(L("Панели объединены", "Panels joined"));
  };

  /** A row grabbed by its grip: moved within its panel, or pulled out — to a new spot, or held over
   *  another panel to join it. The only row of a panel moves the whole panel. */
  const grabRow = (gid: string, row: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    setMenu(null);
    const before = layRef.current;
    const g0 = before.groups.find((g) => g.id === gid);
    if (!g0) return;
    const shown0 = shownOf(g0);
    if (shown0.length < 2) { grabGroup(gid, e); return; }
    setSel(gid);
    const r = areaRect();
    const frame = frames.current.get(gid);
    const item = frame?.querySelector<HTMLElement>(`.ov__item[data-id="${row}"]`);
    const ir = item?.getBoundingClientRect();
    const ox = ir ? e.clientX - (ir.left + ir.width / 2) : 0, oy = ir ? e.clientY - (ir.top + ir.height / 2) : 0;
    const across = ACROSS(styleOf(g0));
    let cur: Drag = { kind: "row", gid, row, px: e.clientX - r.left, py: e.clientY - r.top, inside: true, idx: shown0.indexOf(row as OverlayRow), target: null, armed: false, ox, oy };
    setDrag(cur);

    /** The row's new place among the panel's other rows, by the pointer (in the panel's own turned frame). */
    const placeAt = (x: number, y: number): number => {
      const fr = frame?.getBoundingClientRect();
      if (!frame || !fr) return 0;
      const rot = ((g0.rot || 0) * Math.PI) / 180;
      const cx = fr.left + fr.width / 2, cy = fr.top + fr.height / 2;
      const local = (px: number, py: number) => ({ x: (px - cx) * Math.cos(-rot) - (py - cy) * Math.sin(-rot), y: (px - cx) * Math.sin(-rot) + (py - cy) * Math.cos(-rot) });
      const p = local(x, y);
      let at = 0;
      frame.querySelectorAll<HTMLElement>(".ov__item").forEach((el) => {
        if (el.dataset.id === row) return;
        const b = el.getBoundingClientRect();
        const c = local(b.left + b.width / 2, b.top + b.height / 2);
        const half = (el.offsetHeight * (g0.scale || 1)) / 2;
        const after = across ? p.y > c.y + half || (Math.abs(p.y - c.y) <= half && p.x > c.x) : p.y > c.y;
        if (after) at++;
      });
      return at;
    };

    const onMove = (ev: PointerEvent) => {
      const fr = frame?.getBoundingClientRect();
      const inside = !!fr && ev.clientX >= fr.left - 14 && ev.clientX <= fr.right + 14 && ev.clientY >= fr.top - 14 && ev.clientY <= fr.bottom + 14;
      const idx = inside ? placeAt(ev.clientX, ev.clientY) : cur.idx;
      aim(inside ? null : panelAt(ev.clientX, ev.clientY, gid));
      cur = { ...cur, px: ev.clientX - r.left, py: ev.clientY - r.top, inside, idx };
      setDrag((dr) => (dr ? { ...dr, px: cur.px, py: cur.py, inside, idx } : dr));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const joined = stopAim();
      setDrag(null);
      const dr = cur;
      {
        const l = layRef.current;
        const src = l.groups.find((g) => g.id === gid)!;
        const shown = shownOf(src);
        const vis = new Set(shown);
        if (dr.inside) {
          // put in a new place in its own panel
          const rest = shown.filter((x) => x !== row);
          const next = [...rest.slice(0, dr.idx), row, ...rest.slice(dr.idx)];
          if (next.join() !== shown.join()) commit(setGroup(gid, (g) => ({ ...g, rows: reorderFull(g.rows, vis, next) }), l), before);
        } else if (joined) {
          // into the panel it was held over, at its end
          const groups = l.groups
            .map((g) => (g.id === gid ? { ...g, rows: g.rows.filter((x) => x !== row) } : g.id === joined ? { ...g, rows: [...g.rows.filter((x) => x !== row), row as OverlayRow] } : g))
            .filter((g) => g.id === "main" || g.rows.length);
          commit({ ...l, groups }, before);
          setSel(joined);
        } else {
          // a panel of its own where it was dropped, in the look and size of the one it came from
          const fresh: OverlayGroup = {
            id: newId(), rows: [row as OverlayRow], style: src.style, scale: src.scale, rot: 0,
            x: clamp01((dr.px - dr.ox) / r.width), y: clamp01((dr.py - dr.oy) / r.height),
          };
          const groups = [...l.groups.map((g) => (g.id === gid ? { ...g, rows: g.rows.filter((x) => x !== row) } : g)), fresh];
          commit({ ...l, groups }, before);
          setSel(fresh.id);
        }
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  // ---- the panel menu (right click)
  const setStyle = (gid: string, st: OverlayStyle | "") => { commit(setGroup(gid, (g) => ({ ...g, style: st }))); setMenu(null); };
  const ungroup = (gid: string) => {
    const l = layRef.current;
    const g = l.groups.find((x) => x.id === gid);
    if (!g) return;
    const shown = shownOf(g);
    if (shown.length < 2) return;
    const r = areaRect();
    const el = frames.current.get(gid);
    // one row's height, plus room for a frame and its turn knob between the panels
    const rowPx = el ? Math.max(14, (el.getBoundingClientRect().height - 20) / shown.length) : 20;
    const step = (rowPx + 46) / r.height;
    // the first row stays (with the rows that are off), the others line up under it
    const keep = g.rows.filter((x) => x === shown[0] || !on.has(x));
    const top = Math.max(0.04, Math.min(g.y - (step * (shown.length - 1)) / 2, 0.96 - step * (shown.length - 1)));
    const out: OverlayGroup[] = shown.slice(1).map((row, i) => ({ id: newId() + i, rows: [row as OverlayRow], x: g.x, y: clamp01(top + step * (i + 1)), style: g.style, scale: g.scale, rot: 0 }));
    commit({ ...l, groups: [...l.groups.map((x) => (x.id === gid ? { ...x, rows: keep, y: clamp01(top), rot: 0 } : x)), ...out] });
    setMenu(null);
  };
  const hideRows = (gid: string) => {
    const l = layRef.current;
    const g = l.groups.find((x) => x.id === gid);
    if (!g) return;
    const shown = shownOf(g) as OverlayRow[];
    commit({ ...l, on: l.on.filter((x) => !shown.includes(x as OverlayRow)), hide: [...new Set([...l.hide, ...shown])] });
    setMenu(null);
    say(L("Строки скрыты. Включить снова — в настройках оверлея", "Rows hidden. Turn them on again in the overlay settings"));
  };

  const dragging = drag?.kind === "row" ? drag : null;

  return (
    <div ref={area} className={`ove ${leaving ? "ove--out" : ""} ${drag ? "ove--dragging" : ""}`}
      onPointerDown={() => setMenu(null)} onContextMenu={(e) => e.preventDefault()}>
      <div className="ove__hint" onPointerDown={(e) => e.stopPropagation()} title={L(`Ctrl+Z — отменить шаг · ${keys} в игре — открыть или закрыть`, `Ctrl+Z steps back · ${keys} in the game opens or closes this`)}>
        <button onClick={cancel}>{L("Отмена", "Cancel")}</button>
        <button onClick={resetSizes}>{L("Сбросить размер и поворот", "Reset size and turn")}</button>
        <button className="ove__done" onClick={done}>{L("Готово", "Done")} <kbd>Esc</kbd></button>
      </div>

      {lay.groups.map((g) => {
        const shown = shownOf(g);
        let rows: string[] = shown;
        let hole: string | undefined;
        if (dragging && dragging.gid === g.id && dragging.row) {
          const rest = shown.filter((x) => x !== dragging.row);
          // in its panel: a gap where it would go; pulled out: the others close up
          if (dragging.inside) { rows = [...rest.slice(0, dragging.idx), dragging.row, ...rest.slice(dragging.idx)]; hole = dragging.row; } else rows = rest;
        }
        if (!rows.length) return null;
        const isTarget = drag?.target === g.id;
        return (
          <GroupFrame key={g.id} g={g} d={d} rows={rows} hole={hole} style={styleOf(g)} area={area} bump={bump}
            selected={sel === g.id} target={isTarget && !drag?.armed} armed={isTarget && !!drag?.armed} lifted={drag?.kind === "group" && drag.gid === g.id}
            reg={(el) => { if (el) frames.current.set(g.id, el); else frames.current.delete(g.id); }}
            onGrab={(e) => grabGroup(g.id, e)} onGrip={(row, e) => grabRow(g.id, row, e)}
            onMenu={(e) => { e.preventDefault(); e.stopPropagation(); setSel(g.id); const r = areaRect(); setMenu({ gid: g.id, x: e.clientX - r.left, y: e.clientY - r.top }); }}
            onLive={(n) => live(setGroup(g.id, () => n, { ...layRef.current }))}
            onCommit={(n, before, key) => commit(setGroup(g.id, () => n, { ...layRef.current }), before ?? layRef.current, key)}
            current={() => layRef.current}
            onFit={(n) => { const next = setGroup(g.id, () => n, { ...layRef.current }); layRef.current = next; setLay(next); send(next); }}
            onSelect={() => setSel(g.id)} />
        );
      })}

      {/* the row being pulled out, under the pointer */}
      {dragging && !dragging.inside && dragging.row && (() => {
        const src = lay.groups.find((g) => g.id === dragging.gid);
        return (
          <div className={`ove__ghost ${dragging.armed ? "ove__ghost--armed" : ""}`} style={{ left: dragging.px - dragging.ox, top: dragging.py - dragging.oy }}>
            <div className="ove__ghostin" style={{ zoom: src?.scale || 1 }}><PanelBody d={d} only={[dragging.row]} style={src ? styleOf(src) : defStyle} edit /></div>
            {dragging.armed && <span className="ove__plus">+</span>}
          </div>
        );
      })()}

      {/* a panel that joined another flies into it */}
      {flies.map((f) => (
        <div key={f.key} className="ove__fly" style={{ left: `${f.g.x * 100}%`, top: `${f.g.y * 100}%`, ["--tx" as string]: `${f.tx}px`, ["--ty" as string]: `${f.ty}px` }}
          onAnimationEnd={() => setFlies((all) => all.filter((x) => x.key !== f.key))}>
          <div style={{ zoom: f.g.scale || 1 }}><PanelBody d={d} only={f.g.rows.filter((r) => on.has(r))} style={styleOf(f.g)} edit /></div>
        </div>
      ))}

      {menu && (() => {
        const g = lay.groups.find((x) => x.id === menu.gid);
        if (!g) return null;
        return <GroupMenu g={g} d={d} at={menu} area={area} current={styleOf(g)} own={!!g.style} base={defStyle as OverlayStyle} canSplit={shownOf(g).length > 1}
          onStyle={(st) => setStyle(g.id, st)} onCommon={() => setStyle(g.id, "")} onSplit={() => ungroup(g.id)} onHide={() => hideRows(g.id)} rows={shownOf(g)} />;
      })()}

      {toast && <div key={toast.key} className="ove__toast" onAnimationEnd={(e) => { if (e.animationName === "oveToastOut") setToast(null); }}>{toast.text}</div>}
      {start.noteOn && <NotePlace start={start} area={area} />}
    </div>
  );
}

/** One panel in the setup: its white frame, the turn knob and the size corner; rows with a grip
 *  on hover; rows sliding to their new places (FLIP) when the order changes. */
function GroupFrame({ g, d, rows, hole, style, area, bump, selected, target, armed, lifted, reg, onGrab, onGrip, onMenu, onLive, onCommit, current, onSelect, onFit }: {
  g: OverlayGroup; d: Data; rows: string[]; hole?: string; style: string; area: React.RefObject<HTMLElement | null>; bump: number;
  selected: boolean; target: boolean; armed: boolean; lifted: boolean;
  reg: (el: HTMLDivElement | null) => void; onGrab: (e: React.PointerEvent) => void; onGrip: (row: string, e: React.PointerEvent) => void;
  onMenu: (e: React.MouseEvent) => void; onLive: (g: OverlayGroup) => void;
  onCommit: (g: OverlayGroup, before?: Layout, key?: string) => void; current: () => Layout; onSelect: () => void; onFit: (g: OverlayGroup) => void;
}) {
  const { L } = useStore();
  const el = useRef<HTMLDivElement | null>(null);
  const body = useRef<HTMLDivElement | null>(null);
  const [grab, setGrab] = useState(false);
  const gRef = useRef(g);
  gRef.current = g;

  // rows slide from where they were to where they are now; a row new to the panel pops in
  const prev = useRef(new Map<string, [number, number]>());
  useLayoutEffect(() => {
    const items = body.current?.querySelectorAll<HTMLElement>(".ov__item") ?? [];
    const next = new Map<string, [number, number]>();
    const had = prev.current.size > 0;
    items.forEach((it) => {
      const id = it.dataset.id!;
      const at: [number, number] = [it.offsetLeft, it.offsetTop];
      next.set(id, at);
      const was = prev.current.get(id);
      if (was) {
        const dx = was[0] - at[0], dy = was[1] - at[1];
        if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) it.animate([{ translate: `${dx}px ${dy}px` }, { translate: "0 0" }], { duration: 340, easing: "cubic-bezier(.2,1.25,.35,1)" });
      } else if (had) {
        it.animate([{ opacity: 0, scale: 0.5 }, { opacity: 1, scale: 1.12, offset: 0.6 }, { opacity: 1, scale: 1 }], { duration: 420, easing: "cubic-bezier(.2,1,.3,1)" });
      }
    });
    prev.current = next;
  });

  const vp = useViewport();
  // kept fully on the screen, knob included: after a resize, a turn, new rows or a new look the
  // panel slides back in (not while it is being dragged — then it settles on release)
  const [settle, setSettle] = useState(false);
  useLayoutEffect(() => {
    // (on the first render the setup's own box isn't hooked up yet: its parent is the same box)
    const box = area.current ?? el.current?.parentElement;
    if (grab || lifted || !el.current || !box) return;
    const a = box.getBoundingClientRect();
    let L0 = Infinity, T0 = Infinity, R0 = -Infinity, B0 = -Infinity;
    for (const x of [el.current, ...el.current.querySelectorAll<HTMLElement>(".ove__turn, .ove__size")]) {
      const r = x.getBoundingClientRect();
      L0 = Math.min(L0, r.left); T0 = Math.min(T0, r.top); R0 = Math.max(R0, r.right); B0 = Math.max(B0, r.bottom);
    }
    const pad = 6;
    const shift = (lo: number, hi: number, min: number, max: number) =>
      hi - lo > max - min - 2 * pad ? (min + max) / 2 - (lo + hi) / 2 : lo < min + pad ? min + pad - lo : hi > max - pad ? max - pad - hi : 0;
    const dx = shift(L0, R0, a.left, a.right), dy = shift(T0, B0, a.top, a.bottom);
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    const g0 = gRef.current;
    setSettle(true);
    window.setTimeout(() => setSettle(false), 320);
    onFit({ ...g0, x: clamp01(g0.x + dx / a.width), y: clamp01(g0.y + dy / a.height) });
  }, [g.scale, g.rot, rows.join(), style, grab, lifted, vp]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Size (the corner) or turn (the knob): live while dragging, one step for Ctrl+Z. */
  const handle = (kind: "size" | "turn") => (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    onSelect();
    const before = current();
    const g0 = gRef.current;
    const r = area.current?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight);
    const cx = r.left + g0.x * r.width, cy = r.top + g0.y * r.height;
    const d0 = Math.hypot(e.clientX - cx, e.clientY - cy) || 1;
    let last = g0;
    const move = (ev: PointerEvent) => {
      if (kind === "size") {
        let sc = Math.min(3, Math.max(0.5, g0.scale * (Math.hypot(ev.clientX - cx, ev.clientY - cy) / d0)));
        // sticks to 50%, 100%, 150%… when close (Shift: free)
        const near = Math.round(sc * 2) / 2;
        if (!ev.shiftKey && Math.abs(sc - near) < 0.045) sc = near;
        last = { ...g0, scale: Math.round(sc * 100) / 100 };
      } else {
        let a = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180) / Math.PI + 90;
        a = ((a + 540) % 360) - 180;
        // Shift: steps of 15°; otherwise it sticks to straight angles when close
        if (ev.shiftKey) a = Math.round(a / 15) * 15;
        else { const near = Math.round(a / 90) * 90; if (Math.abs(a - near) < 7) a = near; }
        if (a === -180) a = 180;
        last = { ...g0, rot: Math.round(a) };
      }
      onLive(last);
    };
    setGrab(true);
    const up = () => {
      setGrab(false);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      onCommit(last, before);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  // the wheel over a panel: a little bigger or smaller (a run of turns is one Ctrl+Z step)
  const wheel = (e: React.WheelEvent) => {
    e.stopPropagation();
    onSelect();
    const g0 = gRef.current;
    const sc = Math.round(Math.min(3, Math.max(0.5, g0.scale - Math.sign(e.deltaY) * 0.05)) * 20) / 20;
    onCommit({ ...g0, scale: sc }, undefined, `wheel-${g0.id}`);
  };

  return (
    <div ref={(x) => { el.current = x; reg(x); }} key={bump}
      className={`ove__panel ${grab || lifted ? "ove__panel--grab" : ""} ${selected ? "ove__panel--sel" : ""} ${target ? "ove__panel--target" : ""} ${armed ? "ove__panel--armed" : ""} ${ACROSS(style) ? "ove__panel--across" : ""} ${settle ? "ove__panel--settle" : ""}`}
      style={{ left: `${g.x * 100}%`, top: `${g.y * 100}%`, transform: `translate(-50%, -50%) rotate(${g.rot}deg)` }}
      onPointerDown={onGrab} onContextMenu={onMenu} onWheel={wheel}>
      {/* only the numbers grow: the frame keeps its size, easy to grab; the grips grow with them */}
      <div ref={body} style={{ zoom: g.scale }}><PanelBody d={d} edit only={rows} style={style} grip={onGrip} hole={hole} /></div>
      <i className="ove__turn" onPointerDown={handle("turn")} aria-label={L("Повернуть", "Turn")} />
      <i className="ove__size" onPointerDown={handle("size")} aria-label={L("Размер", "Size")} />
      {armed && <span className="ove__join">{L("Отпустите — объединить", "Release to join")}</span>}
      {(grab && (g.rot !== 0 || g.scale !== 1)) && <div className="ove__val" key={`${Math.round(g.scale * 20)}-${Math.round(g.rot / 15)}`}>{Math.round(g.scale * 100)}% · {g.rot}°</div>}
    </div>
  );
}

/** Right click on a panel: its look (six live previews to the side), the common look, split it
 *  into single rows, hide its rows. */
function GroupMenu({ g, d, at, area, current, own, base, canSplit, rows, onStyle, onCommon, onSplit, onHide }: {
  g: OverlayGroup; d: Data; at: { x: number; y: number }; area: React.RefObject<HTMLElement | null>; current: string; own: boolean; base: OverlayStyle; canSplit: boolean; rows: string[];
  onStyle: (st: OverlayStyle) => void; onCommon: () => void; onSplit: () => void; onHide: () => void;
}) {
  const { L } = useStore();
  const [sub, setSub] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: at.x, top: at.y, flip: false });
  const subBox = useRef<HTMLDivElement | null>(null);
  const [subY, setSubY] = useState(0);
  // the looks stay on the screen: near the bottom they open upwards, as far as needed
  useLayoutEffect(() => {
    if (!sub) { setSubY(0); return; }
    const r = area.current?.getBoundingClientRect();
    const sb = subBox.current, it = sb?.parentElement;
    if (!r || !sb || !it) return;
    // where it would open (next to "Look", 8px up), from the layout, not mid-animation
    const top = pos.top + it.offsetTop - 8, h = sb.offsetHeight;
    let y = 0;
    if (top + h > r.height - 8) y = r.height - 8 - h - top;
    if (top + y < 8) y = 8 - top;
    if (Math.abs(y - subY) > 0.5) setSubY(y);
  }, [sub, pos.top]); // eslint-disable-line react-hooks/exhaustive-deps
  // kept on the screen; the looks open to the left when there's no room on the right
  useLayoutEffect(() => {
    const r = area.current?.getBoundingClientRect();
    const m = box.current;
    if (!r || !m) return;
    // its own size, not the one mid-animation (it grows in from 82%)
    const b = { width: m.offsetWidth, height: m.offsetHeight };
    const left = Math.min(at.x, r.width - b.width - 8);
    const top = Math.min(at.y, r.height - b.height - 8);
    setPos({ left: Math.max(8, left), top: Math.max(8, top), flip: left + b.width + 330 > r.width });
  }, [at.x, at.y]); // eslint-disable-line react-hooks/exhaustive-deps
  const names: Record<OverlayStyle, [string, string]> = { stack: ["Столбик", "Stack"], line: ["Строка", "Line"], plate: ["Плашка", "Plate"], chips: ["Чипы", "Chips"], mini: ["Мини", "Mini"], big: ["Крупный", "Big"] };
  const sample = rows.length ? rows.slice(0, 3) : ["fps", "ping"];
  return (
    <div ref={box} className="ovm" style={{ left: pos.left, top: pos.top }} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      <div className="ovm__head">{g.id === "main" ? L("Главная панель", "Main panel") : L("Панель", "Panel")}</div>
      <div className={`ovm__it ${sub ? "ovm__it--open" : ""}`} onPointerEnter={() => setSub(true)} onClick={() => setSub((s) => !s)}>
        <span>{L("Стиль", "Look")}</span><i className="ovm__arrow" />
        {sub && (
          <div ref={subBox} className={`ovm__sub ${pos.flip ? "ovm__sub--left" : ""}`} style={{ marginTop: subY }} onClick={(e) => e.stopPropagation()}>
            {STYLES.map((st, i) => (
              <button key={st} className={`ovm__look ${current === st ? "ovm__look--on" : ""}`} style={{ ["--i" as string]: i }} onClick={() => onStyle(st)}>
                <span className="ovm__lv"><span style={{ zoom: 0.72 }}><PanelBody d={d} only={ACROSS(st) ? sample.slice(0, 2) : sample} style={st} /></span></span>
                <span className="ovm__ln">{L(names[st][0], names[st][1])}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      {own && (
        <div className="ovm__it" onPointerEnter={() => setSub(false)} onClick={onCommon}
          title={L("Базовый стиль выбирается в настройках оверлея; панели без своего стиля меняются вместе с ним", "The base look is chosen in the overlay settings; panels without a look of their own follow it")}>
          <span>{L("Базовый стиль", "Base look")}</span><small className="ovm__note">{L(names[base]?.[0] ?? "", names[base]?.[1] ?? "")}</small>
        </div>
      )}
      {canSplit && <div className="ovm__it" onPointerEnter={() => setSub(false)} onClick={onSplit}><span>{L("Разгруппировать", "Ungroup")}</span></div>}
      <div className="ovm__sep" />
      <div className="ovm__it ovm__it--quiet" onPointerEnter={() => setSub(false)} onClick={onHide}><span>{L("Скрыть строки", "Hide rows")}</span></div>
    </div>
  );
}
