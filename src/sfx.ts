// Interface sounds, synthesized on the fly with Web Audio: no sound files, nothing to license.
let ctx: AudioContext | null = null;
let enabled = true;
let lastHover = 0;

export function setSoundsEnabled(on: boolean) {
  enabled = on;
}

function ac(): AudioContext | null {
  if (!enabled) return null;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

/** A short tone that glides from f1 to f2. */
function tone(f1: number, f2: number, dur: number, vol: number, type: OscillatorType = "sine", delay = 0) {
  const a = ac();
  if (!a) return;
  const t = a.currentTime + delay;
  const o = a.createOscillator();
  const g = a.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f1, t);
  o.frequency.exponentialRampToValueAtTime(f2, t + dur);
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  o.connect(g).connect(a.destination);
  o.start(t);
  o.stop(t + dur + 0.02);
}

export const sfx = {
  hover() {
    const now = performance.now();
    if (now - lastHover < 60) return;
    lastHover = now;
    tone(1900, 2300, 0.035, 0.018);
  },
  click() {
    tone(620, 380, 0.07, 0.07, "triangle");
  },
  tab() {
    tone(420, 780, 0.11, 0.05, "sine");
    tone(840, 1200, 0.08, 0.018, "sine", 0.03);
  },
  toggle(on: boolean) {
    tone(on ? 500 : 760, on ? 900 : 420, 0.09, 0.06, "triangle");
  },
  play() {
    tone(330, 660, 0.16, 0.08, "triangle");
    tone(660, 1320, 0.2, 0.05, "sine", 0.09);
    tone(990, 1980, 0.22, 0.03, "sine", 0.17);
  },
  ok() {
    tone(660, 660, 0.09, 0.05, "sine");
    tone(990, 990, 0.14, 0.05, "sine", 0.08);
  },
  /** friend pop-up: two soft bell-like notes */
  notify() {
    tone(880, 880, 0.22, 0.05, "sine");
    tone(1318, 1318, 0.32, 0.045, "sine", 0.11);
    tone(2636, 2636, 0.18, 0.008, "sine", 0.11);
  },
  error() {
    tone(300, 180, 0.2, 0.07, "sawtooth");
  },
};

/** One listener for the whole app: buttons click and tick on hover. */
export function installUiSounds() {
  // a light ripple from the click point on buttons
  document.addEventListener("pointerdown", (e) => {
    const b = (e.target as HTMLElement).closest?.(".btn") as HTMLElement | null;
    if (!b || (b as HTMLButtonElement).disabled) return;
    const r = b.getBoundingClientRect();
    b.style.setProperty("--rx", `${e.clientX - r.left}px`);
    b.style.setProperty("--ry", `${e.clientY - r.top}px`);
    b.classList.remove("rip");
    void b.offsetWidth;
    b.classList.add("rip");
  });
  document.addEventListener("pointerover", (e) => {
    const el = (e.target as HTMLElement).closest?.("button:not(:disabled), .hover-sfx");
    const from = (e.relatedTarget as HTMLElement | null)?.closest?.("button, .hover-sfx");
    if (el && el !== from) sfx.hover();
  });
  document.addEventListener("pointerdown", (e) => {
    const el = (e.target as HTMLElement).closest?.("button:not(:disabled)");
    if (el && !el.matches(".tab, .key, [role=switch]")) sfx.click();
  });
}
