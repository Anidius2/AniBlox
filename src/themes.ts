// Six themes. Each one colours both the launcher and the loading window.
export interface Theme {
  id: string;
  name: { ru: string; en: string };
  light?: boolean;
  vars: Record<string, string>;
}

const base = (
  bg: string, side: string, panel: string, line: string, text: string, muted: string,
  accent: string, accentHi: string, onAccent: string, glow: string,
): Record<string, string> => ({
  "--bg": bg,
  "--side": side,
  "--panel": panel,
  "--line": line,
  "--text": text,
  "--muted": muted,
  "--accent": accent,
  "--accent-hi": accentHi,
  "--on-accent": onAccent,
  "--glow": glow,
});

export const themes: Theme[] = [
  { id: "black", name: { ru: "Чёрная", en: "Black" },
    vars: base("#050505", "#0b0b0b", "#141414", "#262626", "#f2f2f2", "#9a9a9a", "#e8e8e8", "#ffffff", "#0a0a0a", "rgba(255,255,255,.18)") },
  { id: "green", name: { ru: "Зелёная", en: "Green" },
    vars: base("#0b120d", "#0f1912", "#15231a", "#223a2a", "#ecfaef", "#9dbfa6", "#22c55e", "#4ade80", "#04210e", "rgba(34,197,94,.35)") },
  { id: "blue", name: { ru: "Голубая", en: "Blue" },
    vars: base("#09111a", "#0d1824", "#132233", "#20364d", "#eaf5ff", "#9db4cc", "#0ea5e9", "#38bdf8", "#03202e", "rgba(14,165,233,.35)") },
  { id: "yellow", name: { ru: "Жёлтая", en: "Yellow" },
    vars: base("#0a0a0a", "#131313", "#1c1c1c", "#2f2f2f", "#f5f5f5", "#bdbdbd", "#facc15", "#fde047", "#151100", "rgba(250,204,21,.3)") },
  { id: "orange", name: { ru: "Оранжевая", en: "Orange" },
    vars: base("#120c08", "#1a110b", "#24180f", "#3b2818", "#fff3ea", "#cdae97", "#f97316", "#fb923c", "#1f0c01", "rgba(249,115,22,.35)") },
  { id: "white", name: { ru: "Белая", en: "White" }, light: true,
    vars: base("#f3f4f6", "#ffffff", "#ffffff", "#e1e4e9", "#14161b", "#5f6672", "#16181d", "#3a3f48", "#ffffff", "rgba(0,0,0,.12)") },
];

export function themeById(id: string): Theme {
  return themes.find((t) => t.id === id) ?? themes[0];
}

function hex(c: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (r: number, g: number, b: number) => "#" + [r, g, b].map((x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, "0")).join("");

/** Mixes a colour with white (amount > 0) or black (amount < 0). */
function shade(c: [number, number, number], amount: number): string {
  const t = amount > 0 ? 255 : 0;
  const a = Math.abs(amount);
  return toHex(c[0] + (t - c[0]) * a, c[1] + (t - c[1]) * a, c[2] + (t - c[2]) * a);
}

export function applyTheme(id: string, custom?: { enabled: boolean; accent: string; bg: string }, studio = false) {
  const t = themeById(id);
  const root = document.documentElement;
  for (const [k, v] of Object.entries(t.vars)) root.style.setProperty(k, v);
  root.dataset.theme = t.id;
  root.dataset.mode = studio ? "studio" : "play";
  root.style.colorScheme = t.light ? "light" : "dark";
  if (custom?.enabled) applyCustom(t, root, custom);
  if (studio) liftForStudio(t, root);
}

/** Studio mode: the same theme, one step lighter — a workshop rather than a game room. */
function liftForStudio(t: Theme, root: HTMLElement) {
  for (const [k, amount] of [["--bg", 0.05], ["--side", 0.06], ["--panel", 0.07], ["--line", 0.07]] as const) {
    const c = hex(root.style.getPropertyValue(k) || t.vars[k]);
    if (c) root.style.setProperty(k, shade(c, t.light ? -amount * 0.6 : amount));
  }
}

function applyCustom(t: Theme, root: HTMLElement, custom: { enabled: boolean; accent: string; bg: string }) {
  const acc = hex(custom.accent);
  if (acc) {
    const light = (acc[0] * 299 + acc[1] * 587 + acc[2] * 114) / 1000 > 150;
    root.style.setProperty("--accent", custom.accent);
    root.style.setProperty("--accent-hi", shade(acc, light ? -0.12 : 0.25));
    root.style.setProperty("--on-accent", light ? "#0a0a0a" : "#ffffff");
    root.style.setProperty("--glow", `rgba(${acc[0]},${acc[1]},${acc[2]},.35)`);
    root.dataset.theme = light ? "black" : "custom";
  }
  const bg = hex(custom.bg);
  if (bg && !t.light) {
    root.style.setProperty("--bg", custom.bg);
    root.style.setProperty("--side", shade(bg, 0.04));
    root.style.setProperty("--panel", shade(bg, 0.08));
    root.style.setProperty("--line", shade(bg, 0.18));
  }
}
