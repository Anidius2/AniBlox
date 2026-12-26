import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { api, type Note, verText } from "./api";
import { useStore } from "./store";
import { Icon } from "./components/Icon";
import { sfx } from "./sfx";
import { openUrl } from "@tauri-apps/plugin-opener";

const SHOW_MS = 9000;
const INFO_MS = 3500;
const UPDATE_MS = 15000;

/**
 * The pop-up window in the corner of the screen: one card at a time, slides in, waits
 * (longer while the pointer is on it), slides out; closes itself when nothing is left.
 */
export function Notify() {
  const { settings, L } = useStore();
  const [note, setNote] = useState<Note | null>(null);
  const [asking, setAsking] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const hover = useRef(false);
  const current = useRef<Note | null>(null);
  current.current = note;
  const left = useRef(SHOW_MS);

  const next = useCallback(async () => {
    const n = await api.notifyNext().catch(() => null);
    if (!n) return void getCurrentWindow().destroy();
    left.current = n.update || n.crash ? UPDATE_MS : n.friend || n.wish || n.game ? SHOW_MS : INFO_MS;
    setAsking(false);
    setLeaving(false);
    setNote(n);
  }, []);

  const dismiss = useCallback(() => {
    setLeaving(true);
    setTimeout(() => void next(), 260);
  }, [next]);

  // once per window, even when React runs effects twice (dev mode): a second call would take
  // the queue's "empty" answer and close the window under the card just shown
  const started = useRef(false);
  useEffect(() => {
    document.documentElement.classList.add("notify-window");
    if (started.current) return;
    started.current = true;
    void next();
  }, [next]);

  // a card arrived while the window was empty-handed: show it
  useEffect(() => {
    const off = listen("notify:more", () => { if (!current.current) void next(); });
    return () => void off.then((f) => f());
  }, [next]);

  useEffect(() => {
    if (!note || !settings) return;
    if ((note.friend || note.update || note.wish || note.crash || note.game) && settings.notify.sound && settings.sounds) sfx.notify();
    const timer = setInterval(() => {
      if (hover.current || asking) return;
      left.current -= 250;
      if (left.current <= 0) dismiss();
    }, 250);
    return () => clearInterval(timer);
  }, [note, settings, asking, dismiss]);

  if (!note || !settings) return null;
  if (note.update) {
    const open = () => { void api.openUpdateWindow().catch(() => {}); dismiss(); };
    return (
      <div className={`note note--click ${leaving ? "note--out" : ""}`} onMouseEnter={() => (hover.current = true)} onMouseLeave={() => (hover.current = false)} onClick={open}>
        <div className="note__avatar note__avatar--brand"><span className="note__mark note__mark--big"><span /><span /><span /><span /></span></div>
        <div className="note__body">
          <span className="note__title">{note.update.beta ? L(`Бета AniBlox ${verText(note.update.version, true)}`, `AniBlox ${verText(note.update.version, false)}`) : L(`Вышел AniBlox ${note.update.version}`, `AniBlox ${note.update.version} is out`)}</span>
          <span className="note__hint">{note.update.beta ? L("Тестовая версия, обновляться не обязательно", "A test version, updating is optional") : L("Открыть список изменений", "Open the changelog")}</span>
        </div>
        <button className="note__x" aria-label={L("Закрыть", "Close")} onClick={(e) => { e.stopPropagation(); dismiss(); }}><Icon name="close" size={14} /></button>
        <span className="note__bar" style={{ animationDuration: `${UPDATE_MS}ms` }} />
      </div>
    );
  }
  if (note.crash) {
    const c = note.crash;
    const log = () => { void api.openFolder("logs").catch(() => {}); dismiss(); };
    // in a game: the card rejoins it; outside a game it opens the log
    const rejoin = () => { if (c.placeId) void api.notifyJoin(c.placeId, c.jobId).catch(() => {}); else void api.openFolder("logs").catch(() => {}); dismiss(); };
    return (
      <div className={`note note--click note--crash ${leaving ? "note--out" : ""}`} key={c.code + c.placeId} onMouseEnter={() => (hover.current = true)} onMouseLeave={() => (hover.current = false)} onClick={rejoin}>
        <div className="note__avatar note__avatar--item">{c.icon ? <img src={c.icon} alt="" /> : <Icon name="games" size={26} />}<span className="note__heart note__heart--crash"><Icon name="close" size={11} /></span></div>
        <div className="note__body">
          <span className="note__title">{L("Roblox вылетел", "Roblox crashed")}</span>
          {c.placeId > 0 ? <span className="note__text ellipsis">{c.name}</span> : <span className="note__hint">{L("Открыть лог", "Open the log")}</span>}
          {c.placeId > 0 && (
            <div className="note__btns">
              <button className="btn btn--small" onClick={(e) => { e.stopPropagation(); rejoin(); }}>{L("Перезайти", "Rejoin")}</button>
              <button className="btn btn--ghost btn--small" onClick={(e) => { e.stopPropagation(); log(); }}>{L("Лог", "Log")}</button>
            </div>
          )}
        </div>
        <button className="note__x" aria-label={L("Закрыть", "Close")} onClick={(e) => { e.stopPropagation(); dismiss(); }}><Icon name="close" size={14} /></button>
        <span className="note__bar" style={{ animationDuration: `${UPDATE_MS}ms` }} />
      </div>
    );
  }
  if (note.game) {
    const g = note.game;
    const play = () => { void api.notifyJoin(g.placeId, "").catch(() => {}); dismiss(); };
    return (
      <div className={`note note--click note--game ${leaving ? "note--out" : ""}`} key={`game${g.placeId}`} onMouseEnter={() => (hover.current = true)} onMouseLeave={() => (hover.current = false)} onClick={play}>
        <div className="note__avatar note__avatar--item">{g.icon ? <img src={g.icon} alt="" /> : <Icon name="games" size={26} />}<span className="note__heart note__heart--game"><Icon name="refresh" size={11} /></span></div>
        <div className="note__body">
          <span className="note__title">{L("Игра обновилась", "Game updated")}</span>
          <span className="note__text ellipsis">{g.name}</span>
          <div className="note__btns">
            <button className="btn btn--small" onClick={(e) => { e.stopPropagation(); play(); }}>{L("Играть", "Play")}</button>
          </div>
        </div>
        <button className="note__x" aria-label={L("Закрыть", "Close")} onClick={(e) => { e.stopPropagation(); dismiss(); }}><Icon name="close" size={14} /></button>
        <span className="note__bar" style={{ animationDuration: `${SHOW_MS}ms` }} />
      </div>
    );
  }
  if (note.wish) {
    const w = note.wish;
    const open = () => { void openUrl(w.url).catch(() => {}); dismiss(); };
    return (
      <div className={`note note--click note--wish ${leaving ? "note--out" : ""}`} key={w.url + w.text} onMouseEnter={() => (hover.current = true)} onMouseLeave={() => (hover.current = false)} onClick={open}>
        <div className="note__avatar note__avatar--item">{w.icon ? <img src={w.icon} alt="" /> : <Icon name="tag" size={26} />}<span className="note__heart"><Icon name="heart" size={12} /></span></div>
        <div className="note__body">
          <span className="note__title">{L("Желаемое", "Wishlist")}</span>
          <span className="note__text">{w.text}</span>
          <span className="note__hint">{L("Открыть страницу", "Open the page")}</span>
        </div>
        <button className="note__x" aria-label={L("Закрыть", "Close")} onClick={(e) => { e.stopPropagation(); dismiss(); }}><Icon name="close" size={14} /></button>
        <span className="note__bar" style={{ animationDuration: `${SHOW_MS}ms` }} />
      </div>
    );
  }
  if (!note.friend) {
    return (
      <div className={`note note--info ${leaving ? "note--out" : ""}`} onMouseEnter={() => (hover.current = true)} onMouseLeave={() => (hover.current = false)} onClick={dismiss}>
        <div className="note__mark"><span /><span /><span /><span /></div>
        <span className="note__title note__title--info">{note.text}</span>
        <span className="note__bar" style={{ animationDuration: `${INFO_MS}ms` }} />
      </div>
    );
  }
  const f = note.friend;
  const who = f.displayName || f.name;

  const join = () => {
    void api.notifyJoin(f.placeId, f.jobId).catch(() => {});
    dismiss();
  };
  const press = () => {
    if (!note.joinable) return;
    if (settings.notify.confirmJoin) setAsking(true);
    else join();
  };

  return (
    <div className={`note ${leaving ? "note--out" : ""} ${note.joinable ? "note--click" : ""}`} key={f.id + f.game}
      onMouseEnter={() => (hover.current = true)} onMouseLeave={() => (hover.current = false)}
      onClick={asking ? undefined : press}>
      <div className="note__avatar">{f.avatar ? <img src={f.avatar} alt="" /> : <Icon name="user" size={26} />}</div>

      {asking ? (
        <div className="note__body">
          <span className="note__title">{L(`Зайти к ${who}?`, `Join ${who}?`)}</span>
          <span className="note__text ellipsis">{f.game}</span>
          <div className="note__btns">
            <button className="btn btn--small" onClick={(e) => { e.stopPropagation(); join(); }}>{L("Да", "Yes")}</button>
            <button className="btn btn--ghost btn--small" onClick={(e) => { e.stopPropagation(); setAsking(false); }}>{L("Нет", "No")}</button>
          </div>
        </div>
      ) : (
        <div className="note__body">
          <span className="note__title ellipsis">{who}{f.displayName && f.displayName !== f.name && <span className="muted"> @{f.name}</span>}</span>
          <span className="note__text"><i>{note.own ? L("играет с другого устройства в", "is playing on another device:") : L("играет в", "is playing")}</i> <b className="ellipsis">{f.game}</b></span>
          <span className="note__hint">{note.joinable ? L("Зайти на сервер", "Join the server") : L("Сервер закрыт для входа", "Their server can't be joined")}</span>
        </div>
      )}

      <button className="note__x" aria-label={L("Закрыть", "Close")} onClick={(e) => { e.stopPropagation(); dismiss(); }}><Icon name="close" size={14} /></button>
      <span className="note__bar" style={{ animationDuration: `${SHOW_MS}ms`, animationPlayState: asking ? "paused" : undefined }} />
    </div>
  );
}
