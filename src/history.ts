import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type HistoryEntry, type Session } from "./api";

/** The game being played as a history entry: it shows in "recent" from the moment you join, not after you leave. */
function asEntry(s: Session): HistoryEntry {
  return {
    placeId: s.placeId,
    universeId: s.universeId,
    rootPlaceId: s.game?.placeId ?? 0,
    name: s.game?.name ?? "",
    creator: s.game?.creator ?? "",
    icon: s.game?.icon ?? "",
    jobId: s.jobId,
    serverIp: s.serverIp,
    location: s.location,
    privateServer: s.privateServer,
    start: s.since,
    end: Math.floor(Date.now() / 1000),
  };
}

/** Play history kept up to date, with the game being played right now on top. */
export function useLiveHistory(): { history: HistoryEntry[]; session: Session | null } {
  const [past, setPast] = useState<HistoryEntry[]>([]);
  const [session, setSession] = useState<Session | null>(null);
  useEffect(() => {
    const load = () => void api.history().then(setPast).catch(() => {});
    load();
    void api.session().then(setSession).catch(() => {});
    // a game that just ended moves into the history; the one being played is the session
    const offH = listen("history", load);
    const offS = listen<Session>("activity", (e) => setSession(e.payload));
    return () => { void offH.then((f) => f()); void offS.then((f) => f()); };
  }, []);
  const live = session && session.status === "playing" && session.placeId > 0 ? asEntry(session) : null;
  // the session can already be in the history for a moment after it ends: don't show it twice
  const history = live && !(past[0] && past[0].start === live.start && past[0].placeId === live.placeId) ? [live, ...past] : past;
  return { history, session };
}
