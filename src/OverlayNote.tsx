import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { api, type Note, type NoteStyle, verText } from "./api";
import { useStore } from "./store";
import { Icon } from "./components/Icon";
import { sfx } from "./sfx";

const FRIEND_MS = 6500;
const INFO_MS = 3200;
const OTHER_MS = 8000;

/** What a pop-up says over the game: a picture, a title, a line, and a hint (a hotkey). */
function parts(n: Note, L: (ru: string, en: string) => string, joinKey: string) {
  if (n.friend) {
    const f = n.friend;
    return {
      img: f.avatar, icon: "user", title: f.displayName || f.name,
      text: `${n.own ? L("играет с другого устройства в", "is playing on another device:") : L("играет в", "is playing")} ${f.game}`,
      hint: n.joinable && joinKey ? L(`${joinKey} — зайти`, `${joinKey} to join`) : "",
    };
  }
  if (n.update) return { img: "", icon: "download", title: n.update.beta ? L(`Бета AniBlox ${verText(n.update.version, true)}`, `AniBlox ${verText(n.update.version, false)}`) : L(`Вышел AniBlox ${n.update.version}`, `AniBlox ${n.update.version} is out`), text: n.update.beta ? L("Тестовая версия, обновляться не обязательно", "A test version, updating is optional") : L("Подробнее — в лаунчере", "Details in the launcher"), hint: "" };
  if (n.game) return { img: n.game.icon, icon: "refresh", title: L("Игра обновилась", "Game updated"), text: n.game.name, hint: "" };
  if (n.wish) return { img: n.wish.icon, icon: "heart", title: L("Желаемое", "Wishlist"), text: n.wish.text, hint: "" };
  if (n.crash) return { img: n.crash.icon, icon: "close", title: L("Roblox вылетел", "Roblox crashed"), text: n.crash.name, hint: "" };
  return { img: "", icon: "", title: n.text ?? "", text: "", hint: "" };
}

/** One pop-up in one of the three looks: card, line, text. Also the sample in the settings. */
export function NoteCard({ note, look, leaving = false, ms }: { note: Note; look: NoteStyle; leaving?: boolean; ms?: number }) {
  const { L, settings } = useStore();
  const p = parts(note, L, settings?.hotkeys?.friend ?? "");
  const pic = p.img ? <img src={p.img} alt="" /> : p.icon ? <Icon name={p.icon} size={look === "card" ? 22 : 15} /> : <span className="note__mark"><span /><span /><span /><span /></span>;
  return (
    <div className={`gn gn--${look} ${leaving ? "gn--out" : ""}`}>
      <div className="gn__pic">{pic}</div>
      <div className="gn__body">
        <b className="gn__title">{p.title}</b>
        {p.text && <span className="gn__text">{p.text}</span>}
        {p.hint && look !== "line" && <small className="gn__hint">{p.hint}</small>}
      </div>
      {ms != null && look === "card" && <i className="gn__bar" style={{ animationDuration: `${ms}ms` }} />}
    </div>
  );
}

/** A sample friend card, for the settings and for placing the pop-ups. */
export const SAMPLE_NOTE = (ru: boolean): Note => ({
  friend: { id: 0, name: "Builderman", displayName: ru ? "Друг" : "Friend", avatar: "", placeId: 1, rootPlaceId: 1, jobId: "x", game: ru ? "Пример игры" : "Sample game" },
  text: null, joinable: true, own: false, update: null, wish: null, crash: null, game: null,
});

/** The pop-up window over the game (overlay.rs → show_note): click-through, one card at a
 *  time, closes itself when nothing is left. */
export function OverlayNote() {
  const { settings } = useStore();
  const [note, setNote] = useState<Note | null>(null);
  const [leaving, setLeaving] = useState(false);
  const current = useRef<Note | null>(null);
  current.current = note;

  const next = useCallback(async () => {
    const n = await api.notifyNext().catch(() => null);
    if (!n) return void getCurrentWindow().destroy();
    setLeaving(false);
    setNote(n);
  }, []);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void next();
  }, [next]);

  useEffect(() => {
    const off = listen("notify:more", () => { if (!current.current) void next(); });
    return () => void off.then((f) => f());
  }, [next]);

  const ms = note ? (note.friend ? FRIEND_MS : note.text ? INFO_MS : OTHER_MS) : 0;
  useEffect(() => {
    if (!note || !settings) return;
    if (!note.text && settings.notify.sound && settings.sounds) sfx.notify();
    const out = setTimeout(() => setLeaving(true), ms);
    const go = setTimeout(() => { setNote(null); void next(); }, ms + 280);
    return () => { clearTimeout(out); clearTimeout(go); };
  }, [note, settings, ms, next]);

  if (!note || !settings) return null;
  return (
    <div className="gnw">
      <NoteCard key={JSON.stringify(note).length + (note.friend?.id ?? 0) + (note.text ?? "")} note={note} look={settings.overlay.notes?.style ?? "card"} leaving={leaving} ms={ms} />
    </div>
  );
}
