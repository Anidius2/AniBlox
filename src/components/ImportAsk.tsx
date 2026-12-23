import { useEffect, useState } from "react";
import { api, type ImportSource } from "../api";
import { useStore } from "../store";
import { GuideWindow } from "./GuideWindow";
import { Icon } from "./Icon";

/** Bloxstrap / Fishstrap with something to move over; null while looking. */
function useSources(on: boolean) {
  const [list, setList] = useState<ImportSource[] | null>(null);
  useEffect(() => {
    if (on) void api.importSources().then(setList).catch(() => setList([]));
  }, [on]);
  return list;
}

function useImport() {
  const { L, toast, fail, update } = useStore();
  const [busy, setBusy] = useState(false);
  const run = async (from: string) => {
    setBusy(true);
    try {
      const r = await api.importRun(from);
      await update({}, { silent: true });
      const parts = [
        r.flags ? L(`флаги → профиль «${r.profile}»`, `flags → profile "${r.profile}"`) : "",
        r.mods ? L(`модов: ${r.mods}`, `mods: ${r.mods}`) : "",
      ].filter(Boolean);
      toast(L(`Импорт из ${from}: `, `Imported from ${from}: `) + parts.join(", "), "ok");
      return true;
    } catch (e) {
      fail(e);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

const what = (s: ImportSource, L: (ru: string, en: string) => string) =>
  [s.flags ? L(`флагов: ${s.flags}`, `flags: ${s.flags}`) : "", s.mods ? L(`модов: ${s.mods}`, `mods: ${s.mods}`) : ""].filter(Boolean).join(" · ");

/**
 * First start (after the links question): Bloxstrap or Fishstrap is on this PC — offer to import
 * its flags and mods. Asked once; nothing of theirs is changed. Interface text: strict, no chat.
 */
export function ImportAsk() {
  const { settings, status, update, L } = useStore();
  const [closed, setClosed] = useState(false);
  const ready = !!settings && !!status && settings.linksAsked && !settings.importAsked && !status.test;
  const list = useSources(ready);
  const { busy, run } = useImport();
  const open = ready && !closed && !!list && list.length > 0;

  const done = async () => {
    setClosed(true);
    await update({ importAsked: true }, { silent: true });
  };

  return (
    <GuideWindow open={open} onClose={() => void done()} icon="download" title={L("Импорт из другого лаунчера", "Import from another launcher")}>
      <ul className="linksask">
        <li><Icon name="flags" size={14} />{L("Флаги → новый профиль", "Flags → a new profile")}</li>
        <li><Icon name="mods" size={14} />{L("Моды → папка модов AniBlox", "Mods → the AniBlox mods folder")}</li>
        <li><Icon name="check" size={14} />{L("Исходные файлы не изменяются", "Source files are not changed")}</li>
      </ul>
      <div className="importask">
        {list?.map((s) => (
          <button key={s.app} className="importask__row" disabled={busy} onClick={() => void run(s.app).then((ok) => { if (ok) void done(); })}>
            <span className="strong">{s.app}</span>
            <span className="muted small">{what(s, L)}</span>
            <Icon name="chev" size={16} />
          </button>
        ))}
      </div>
      <div className="linksask__act">
        <button className="btn btn--ghost" disabled={busy} onClick={() => void done()}>{L("Пропустить", "Skip")}</button>
      </div>
    </GuideWindow>
  );
}

/** Settings → Roblox: the same, any time (shown only when there's something to move). */
export function ImportRow() {
  const { L } = useStore();
  const list = useSources(true);
  const { busy, run } = useImport();
  if (!list?.length) return null;
  return (
    <>
      {list.map((s) => (
        <div className="setting" key={s.app}>
          <div className="setting__text">
            <span className="strong">{L(`Импорт из ${s.app}`, `Import from ${s.app}`)}</span>
            <span className="muted small">{what(s, L)}</span>
          </div>
          <button className="btn btn--ghost" disabled={busy} onClick={() => void run(s.app)}><Icon name="download" size={16} /> {L("Импортировать", "Import")}</button>
        </div>
      ))}
    </>
  );
}
