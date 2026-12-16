import { useEffect, useState } from "react";
import { api } from "../api";
import { Notes } from "../Update";
import { useStore } from "../store";
import { GuideWindow } from "./GuideWindow";

/**
 * After an update, once: what's new in this version (its GitHub release notes).
 * A fresh install shows nothing; the version seen last is kept in the settings.
 */
export function WhatsNew() {
  const { settings, status, update, L } = useStore();
  const [notes, setNotes] = useState<{ version: string; text: string } | null>(null);
  const [open, setOpen] = useState(false);
  const version = status?.appVersion ?? "";
  const seen = (settings as unknown as { seenVersion?: string } | null)?.seenVersion;
  useEffect(() => {
    if (!settings || !version || seen === version || status?.test) return;
    const mark = () => void update({ seenVersion: version } as never, { silent: true });
    // first start of AniBlox on this PC: nothing to compare with
    if (!seen) return mark();
    let alive = true;
    void api.releaseNotes(version).then((text) => {
      if (!alive) return;
      if (text && text.trim()) {
        setNotes({ version, text });
        setOpen(true);
      }
      mark();
    }).catch(() => {});
    return () => { alive = false; };
  }, [settings, version, seen, status?.test, update]);
  return (
    <GuideWindow open={open} onClose={() => setOpen(false)} icon="star" title={L(`Что нового в AniBlox ${notes?.version ?? ""}`, `What's new in AniBlox ${notes?.version ?? ""}`)}>
      {notes && <div className="whatsnew"><Notes text={notes.text} /></div>}
      <button className="btn" onClick={() => setOpen(false)}>{L("Понятно", "Got it")}</button>
    </GuideWindow>
  );
}
