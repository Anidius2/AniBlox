import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useStore } from "../store";

/** AniBlox's own colour picker (instead of Windows' grey colour dialog): a saturation/brightness
 *  square, a hue strip, a hex field and the last colours picked. A drag applies when the mouse is let go. */

type Hsv = { h: number; s: number; v: number };

const clamp = (n: number, a = 0, b = 1) => Math.min(b, Math.max(a, n));

function hexToHsv(hex: string): Hsv {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0xa855f7;
  const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max ? d / max : 0, v: max };
}

function hsvToHex({ h, s, v }: Hsv): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return "#" + [f(5), f(3), f(1)].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("");
}

const RECENT_KEY = "aniblox.recentColors";
function recent(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}
function remember(hex: string) {
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify([hex, ...recent().filter((c) => c !== hex)].slice(0, 8)));
  } catch {
    /* storage can be off: the picker still works */
  }
}

export function ColorPick({ value, onChange, className, title, children }: {
  value: string;
  onChange: (hex: string) => void;
  className?: string;
  title?: string;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={btn} type="button" className={className} title={title} aria-label={title} onClick={() => setOpen((o) => !o)}>
        {children}
      </button>
      {open && btn.current && <Popover anchor={btn.current} value={value} onChange={onChange} onClose={() => setOpen(false)} />}
    </>
  );
}

function Popover({ anchor, value, onChange, onClose }: { anchor: HTMLElement; value: string; onChange: (hex: string) => void; onClose: () => void }) {
  const { L } = useStore();
  const [hsv, setHsv] = useState<Hsv>(() => hexToHsv(value));
  const [text, setText] = useState(() => hsvToHex(hexToHsv(value)));
  const [pos, setPos] = useState<{ left: number; top: number; up: boolean } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const sv = useRef<HTMLDivElement>(null);
  const hue = useRef<HTMLDivElement>(null);
  const last = useRef(hsvToHex(hsv));
  const [list] = useState(recent);

  // below the button, or above it when there's no room; kept inside the window
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const w = box.current?.offsetWidth ?? 252, h = box.current?.offsetHeight ?? 300;
    const left = clamp(r.left + r.width / 2 - w / 2, 8, innerWidth - w - 8);
    const up = r.bottom + 8 + h > innerHeight - 8 && r.top - 8 - h > 8;
    setPos({ left, top: up ? r.top - 8 - h : r.bottom + 8, up });
  }, [anchor]);

  const close = useCallback(() => {
    setLeaving(true);
    setTimeout(onClose, 140);
  }, [onClose]);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    addEventListener("pointerdown", down, true);
    addEventListener("keydown", key);
    return () => {
      removeEventListener("pointerdown", down, true);
      removeEventListener("keydown", key);
    };
  }, [anchor, close]);

  // while dragging only the picker follows; the colour is applied when the mouse is let go
  // (a new theme on every move made the whole window flicker)
  const apply = (next: Hsv, commit = false) => {
    setHsv(next);
    const hex = hsvToHex(next);
    setText(hex);
    last.current = hex;
    if (commit) {
      onChange(hex);
      remember(hex);
    }
  };

  const drag = (ref: React.RefObject<HTMLDivElement>, move: (x: number, y: number) => void) => (e: React.PointerEvent) => {
    const el = ref.current;
    if (!el) return;
    el.setPointerCapture(e.pointerId);
    const at = (ev: { clientX: number; clientY: number }) => {
      const r = el.getBoundingClientRect();
      move(clamp((ev.clientX - r.left) / r.width), clamp((ev.clientY - r.top) / r.height));
    };
    at(e);
    const mv = (ev: PointerEvent) => at(ev);
    // pointercancel (a touch taken over by the system, the window losing the mouse) ends the drag too
    const up = () => {
      el.removeEventListener("pointermove", mv);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      onChange(last.current);
      remember(last.current);
    };
    el.addEventListener("pointermove", mv);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const typed = (t: string) => {
    setText(t);
    const v = t.trim().startsWith("#") ? t.trim() : `#${t.trim()}`;
    if (/^#[0-9a-f]{6}$/i.test(v)) {
      const next = hexToHsv(v);
      setHsv(next);
      last.current = v.toLowerCase();
      onChange(v.toLowerCase());
      remember(v.toLowerCase());
    }
  };

  const pure = hsvToHex({ h: hsv.h, s: 1, v: 1 });
  const cur = hsvToHex(hsv);
  return createPortal(
    <div ref={box} className={`cpk ${pos?.up ? "cpk--up" : ""} ${leaving ? "is-leaving" : ""}`}
      style={pos ? { left: pos.left, top: pos.top } : { visibility: "hidden", left: 0, top: 0 }}>
      <div ref={sv} className="cpk__sv" style={{ background: pure }}
        onPointerDown={drag(sv, (x, y) => apply({ ...hsv, s: x, v: 1 - y }))}>
        <span className="cpk__knob" style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%`, background: cur }} />
      </div>
      <div ref={hue} className="cpk__hue" onPointerDown={drag(hue, (x) => apply({ ...hsv, h: Math.min(359.9, x * 360) }))}>
        <span className="cpk__knob cpk__knob--hue" style={{ left: `${(hsv.h / 360) * 100}%`, background: pure }} />
      </div>
      <div className="cpk__row">
        <span className="cpk__prev" style={{ background: cur }} />
        <input className="input cpk__hex" value={text} spellCheck={false} maxLength={7} aria-label="HEX"
          onChange={(e) => typed(e.target.value)} onBlur={() => setText(cur)}
          onKeyDown={(e) => { if (e.key === "Enter") close(); }} />
      </div>
      {list.length > 0 && (
        <div className="cpk__recent">
          <span className="cpk__label">{L("Недавние", "Recent")}</span>
          <div className="cpk__dots">
            {list.map((c) => (
              <button key={c} type="button" className={`cpk__dot ${c === cur ? "cpk__dot--on" : ""}`} style={{ background: c }} aria-label={c}
                onClick={() => apply(hexToHsv(c), true)} />
            ))}
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}
