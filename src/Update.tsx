import { useEffect, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { api, bytes, errText, verText, type AppUpdate, type UpdateProgress } from "./api";
import { useStore } from "./store";
import { Icon } from "./components/Icon";
import { sfx } from "./sfx";

type Stage = "info" | "download" | "install" | "error";

/** Release notes from GitHub (markdown) as simple blocks: headings, bullets, paragraphs. */
export function Notes({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const out: Array<{ kind: "h" | "li" | "p"; text: string }> = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim().replace(/\*\*(.+?)\*\*/g, "$1").replace(/`(.+?)`/g, "$1");
      if (!line) continue;
      if (/^#{1,6}\s/.test(line)) out.push({ kind: "h", text: line.replace(/^#+\s*/, "") });
      else if (/^[-*•]\s/.test(line)) out.push({ kind: "li", text: line.replace(/^[-*•]\s*/, "") });
      else out.push({ kind: "p", text: line });
    }
    return out;
  }, [text]);
  return (
    <div className="upd__notes">
      {blocks.map((b, i) =>
        b.kind === "h" ? <h3 key={i}>{b.text}</h3> : b.kind === "li" ? <p key={i} className="upd__li">{b.text}</p> : <p key={i}>{b.text}</p>,
      )}
    </div>
  );
}

/**
 * The update window: what's new, then the download with a progress made of the AniBlox blocks
 * (each block lights up as a quarter arrives), then "installing — AniBlox restarts by itself".
 */
export function Update() {
  const { L, status, lang } = useStore();
  const [u, setU] = useState<AppUpdate | null | undefined>(undefined);
  const [stage, setStage] = useState<Stage>("info");
  const [prog, setProg] = useState<UpdateProgress | null>(null);
  const [speed, setSpeed] = useState(0);

  useEffect(() => {
    api.appUpdateFound()
      .then((f) => f ?? api.checkAppUpdate())
      .then((f) => setU(f ?? null))
      .catch(() => setU(null));
  }, []);

  useEffect(() => {
    let lastDone = 0;
    let lastAt = performance.now();
    const off = listen<UpdateProgress>("update:progress", (e) => {
      const p = e.payload;
      setProg(p);
      if (p.phase === "download") {
        const now = performance.now();
        if (now - lastAt > 400) {
          setSpeed(((p.done - lastDone) * 1000) / (now - lastAt));
          lastDone = p.done;
          lastAt = now;
        }
      }
      if (p.phase === "install") { setStage("install"); sfx.ok(); }
      if (p.phase === "error") { setStage("error"); sfx.error(); }
    });
    return () => void off.then((f) => f());
  }, []);

  const start = () => {
    if (!u?.url) return;
    setStage("download");
    setProg({ phase: "download", done: 0, total: 0, error: null });
    sfx.play();
    void api.installAppUpdate(u.url).catch((e) => {
      setProg({ phase: "error", done: 0, total: 0, error: errText(e) });
      setStage("error");
    });
  };
  const close = () => void getCurrentWindow().destroy();

  const pct = prog && prog.total > 0 ? Math.min(1, prog.done / prog.total) : stage === "install" ? 1 : 0;
  const lit = stage === "install" ? 4 : Math.floor(pct * 4);
  const busy = stage === "download" || stage === "install";

  return (
    <div className={`upd upd--${stage}`} data-tauri-drag-region>
      {!busy && <button className="upd__x" aria-label={L("Закрыть", "Close")} onClick={close}><Icon name="close" size={16} /></button>}

      <div className="upd__mark" aria-hidden="true">
        {[0, 1, 2, 3].map((i) => (
          <i key={i} className={busy ? (i < lit ? "on" : i === lit ? "filling" : "") : "on"}
            style={i === lit && busy ? { ["--fill" as string]: `${(pct * 4 - lit) * 100}%` } : undefined} />
        ))}
      </div>

      {u === undefined && <div className="upd__body"><div className="loading"><span /><span /><span /></div></div>}

      {u === null && (
        <div className="upd__body">
          <h1>{L("Обновлений нет", "No updates")}</h1>
          <p className="muted">{L("Установлена последняя версия AniBlox", "The latest AniBlox is installed")} {verText(status?.appVersion, lang === "ru")}</p>
          <div className="upd__btns"><button className="btn" onClick={close}>OK</button></div>
        </div>
      )}

      {u && stage === "info" && (
        <div className="upd__body">
          <span className="upd__kicker">{u.beta ? L("Бета-версия", "Beta version") : L("Обновление", "Update")}{u.beta && <i className="upd__beta">{L("БЕТА", "BETA")}</i>}</span>
          <h1><span className="muted">{verText(status?.appVersion, lang === "ru") || "…"}</span> <span className="upd__arrow">→</span> {verText(u.version, lang === "ru")}</h1>
          {u.beta && <p className="upd__betanote">{L(`Тестовая версия: в ней могут быть ошибки. Обновляться не обязательно — версия ${u.version.split("-")[0]} придёт обычным обновлением.`, `A test version: it may have bugs. Updating is optional; version ${u.version.split("-")[0]} comes as a regular update.`)}</p>}
          {u.notes.trim() ? <Notes text={u.notes} /> : <p className="muted">{L("Исправления и улучшения.", "Fixes and improvements.")}</p>}
          <div className="upd__btns">
            <button className="btn btn--ghost" onClick={close}>{L("Позже", "Later")}</button>
            <button className="key key--small" disabled={!u.url} onClick={start}>
              <Icon name="refresh" size={17} /> <span>{L("ОБНОВИТЬ", "UPDATE")}</span>
            </button>
          </div>
          {!u.url && <p className="warn small">{L("В этом выпуске нет установщика", "This release has no installer")}</p>}
        </div>
      )}

      {busy && (
        <div className="upd__body upd__body--center">
          <h1>{stage === "install" ? L("Устанавливаю…", "Installing…") : L("Скачиваю", "Downloading") + ` ${verText(u?.version, lang === "ru")}`}</h1>
          <div className="upd__bar"><i style={{ width: `${Math.round(pct * 100)}%` }} className={prog?.total ? "" : "upd__bar--busy"} /></div>
          <p className="muted small">
            {stage === "install"
              ? L("AniBlox закроется и откроется сам через несколько секунд", "AniBlox closes and reopens by itself in a few seconds")
              : prog?.total
                ? `${Math.round(pct * 100)}% · ${bytes(prog.done, lang)} / ${bytes(prog.total, lang)}${speed > 0 ? ` · ${bytes(speed, lang)}/${L("с", "s")}` : ""}`
                : L("Подключаюсь…", "Connecting…")}
          </p>
        </div>
      )}

      {stage === "error" && (
        <div className="upd__body upd__body--center">
          <h1>{L("Не получилось обновить", "The update failed")}</h1>
          <p className="muted">{prog?.error}</p>
          <div className="upd__btns">
            <button className="btn btn--ghost" onClick={close}>{L("Закрыть", "Close")}</button>
            <button className="btn" onClick={start}>{L("Попробовать снова", "Try again")}</button>
          </div>
        </div>
      )}
    </div>
  );
}
