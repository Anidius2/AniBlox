import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "./store";

interface Data {
  fps: number | null;
  ping: number | null;
  serverFps: number | null;
  serverPing: number | null;
  showFps: boolean;
  showPing: boolean;
  showServer: boolean;
  corner: string;
  fpsMissing: boolean;
}

/** The panel over the game (its own click-through window, see overlay.rs). */
export function Overlay() {
  const { L } = useStore();
  const [d, setD] = useState<Data | null>(null);
  useEffect(() => {
    const off = listen<Data>("overlay:data", (e) => setD(e.payload));
    return () => void off.then((f) => f());
  }, []);
  if (!d) return null;
  // colour: green is fine, yellow is so-so, red is bad
  const tone = (v: number | null, good: number, ok: number, higher = true) =>
    v == null ? "" : (higher ? v >= good : v <= good) ? "ov--good" : (higher ? v >= ok : v <= ok) ? "ov--ok" : "ov--bad";
  const rows: [string, string, string][] = [];
  if (d.showFps) rows.push([L("FPS", "FPS"), d.fps != null ? String(d.fps) : d.fpsMissing ? L("выкл.", "off") : "…", tone(d.fps, 55, 30)]);
  if (d.showPing) rows.push([L("Пинг", "Ping"), d.ping != null ? `${d.ping} ${L("мс", "ms")}` : "—", tone(d.ping, 80, 160, false)]);
  if (d.showServer) {
    rows.push([L("Сервер", "Server"), d.serverFps != null ? `${Math.round(d.serverFps)} FPS` : "…", tone(d.serverFps, 55, 40)]);
    if (d.serverPing != null) rows.push([L("Пинг игроков", "Players' ping"), `${d.serverPing} ${L("мс", "ms")}`, tone(d.serverPing, 100, 200, false)]);
  }
  if (!rows.length) return null;
  return (
    <div className={`ov ov--${d.corner}`}>
      {rows.map(([k, v, c]) => (
        <div key={k} className={`ov__row ${c}`}><span>{k}</span><b>{v}</b></div>
      ))}
    </div>
  );
}
