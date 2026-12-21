import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { trayApi, type TrayState } from "./api";
import { useStore } from "./store";
import { Icon } from "./components/Icon";
import { sfx } from "./sfx";

/**
 * The tray menu: AniBlox's own window next to the tray icon (right click). Opens with a pop,
 * closes when it loses focus, after an action, on Escape or on another right click.
 */
export function Tray() {
  const { settings, L } = useStore();
  const [st, setSt] = useState<TrayState | null>(null);
  const [phase, setPhase] = useState<"hidden" | "in" | "out">("hidden");
  const [open, setOpen] = useState<"acc" | "flags" | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const placing = useRef(false);
  const sound = !!settings?.sounds;
  const leave = useRef<number>();

  const show = useCallback((s: TrayState) => {
    setOpen(null);
    setSt(s);
    placing.current = true;
  }, []);

  // after a render with new contents: fit the window to the card, then play the pop
  useLayoutEffect(() => {
    if (!card.current || !st) return;
    const h = card.current.offsetHeight; // not getBoundingClientRect: the pop scales the card
    const first = placing.current;
    placing.current = false;
    if (!first && phaseRef.current !== "in") return;
    void trayApi.place(h).then(() => {
      if (first) {
        setPhase("hidden");
        requestAnimationFrame(() => setPhase("in"));
      }
    });
  }, [st, open]);

  const close = useCallback(() => {
    if (phaseRef.current !== "in") return;
    setPhase("out");
    setTimeout(() => void trayApi.hide().then(() => setPhase("hidden")), 140);
  }, []);

  const act = (id: string) => {
    if (sound) sfx.click();
    setPhase("out");
    setTimeout(() => void trayApi.act(id).then(() => setPhase("hidden")), 120);
  };

  useEffect(() => {
    document.documentElement.classList.add("tray-window");
    const offs = [
      listen<TrayState>("tray:open", (e) => show(e.payload)),
      listen<TrayState>("tray:state", (e) => setSt(e.payload)),
      listen("tray:close", () => close()),
      getCurrentWindow().onFocusChanged(({ payload }) => { if (!payload) close(); }),
    ];
    // a right click may have come while this page was loading
    void trayApi.ready().then((s) => { if (s) show(s); });
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    addEventListener("keydown", key);
    return () => {
      removeEventListener("keydown", key);
      offs.forEach((o) => void o.then((f) => f()));
    };
  }, [show, close]);

  if (!st || !settings) return null;
  const hover = () => { if (sound) sfx.hover(); };
  const active = st.accounts.find((a) => a.active);
  const ago = (at: number) => {
    const m = Math.max(0, Math.round((Date.now() / 1000 - at) / 60));
    if (m < 1) return L("только что", "just now");
    if (m < 60) return `${m} ${L("мин", "min")}`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h} ${L("ч", "h")}`;
    return `${Math.round(h / 24)} ${L("дн", "d")}`;
  };

  return (
    <div ref={card} className={`tm tm--${phase}`}
      // Windows may refuse to give the menu focus; then a click elsewhere can't close it, so leaving it does
      onMouseLeave={() => { if (!document.hasFocus()) leave.current = window.setTimeout(close, 1200); }}
      onMouseEnter={() => clearTimeout(leave.current)}>
      <header className="tm__head">
        <span className="brandmark tm__mark" aria-hidden="true"><i /><i /><i /><i /></span>
        <span className="tm__brand">AniBlox</span>
        <button className="tm__icon" title={L("Выйти из AniBlox", "Quit AniBlox")} onMouseEnter={hover} onClick={() => act("quit")}>
          <Icon name="power" size={15} />
        </button>
      </header>

      {st.studio ? (
        <section className="tm__card tm__item">
          <div className="tm__game">
            <span className="tm__thumb tm__thumb--studio"><Icon name="code" size={20} /></span>
            <span className="tm__gtext">
              <b>{st.studio.open || "Roblox Studio"}</b>
              <small>{st.studio.open ? <><i className="tm__dot" />{L("Открыт сейчас", "Open now")}</> : L("Режим Studio", "Studio mode")}</small>
            </span>
          </div>
          <div className="tm__acts">
            <button className="tm__chip" disabled={!st.studio.last} onMouseEnter={hover} onClick={() => act("studio_last")} title={st.studio.last ?? ""}>
              <Icon name="history" size={14} />{L("Последний", "Last one")}
            </button>
            <button className="tm__chip" disabled={!st.studio.canStart} onMouseEnter={hover} onClick={() => act("studio_open")}>
              <Icon name="play" size={14} />Studio
            </button>
          </div>
        </section>
      ) : st.game ? (
        <section className="tm__card tm__item">
          <div className="tm__game">
            <span className="tm__thumb">{st.game.icon ? <img src={st.game.icon} alt="" draggable={false} /> : <Icon name="games" size={20} />}</span>
            <span className="tm__gtext">
              <b>{st.game.name || L("Игра", "Game")}</b>
              <small>
                {st.game.inGame ? <><i className="tm__dot" />{L("Играешь", "Playing")} · {ago(st.game.at)}</> : <>{L("Последняя игра", "Last played")}{st.game.at ? ` · ${ago(st.game.at)}${L(" назад", " ago")}` : ""}</>}
              </small>
            </span>
          </div>
          <div className="tm__acts">
            {!st.game.inGame && (
              <button className="tm__chip tm__chip--main" onMouseEnter={hover} onClick={() => act("play")}>
                <Icon name="play" size={14} />{L("Играть", "Play")}
              </button>
            )}
            <button className="tm__chip" disabled={!st.game.canRejoin} onMouseEnter={hover} onClick={() => act("rejoin")}
              title={st.game.inGame ? L("Перезайти на этот сервер", "Rejoin this server") : L("Вернуться на последний сервер", "Back to the last server")}>
              <Icon name="rejoin" size={14} />{st.game.inGame ? L("Перезайти", "Rejoin") : L("Тот же сервер", "Same server")}
            </button>
            {st.game.inGame && (
              <button className="tm__chip" onMouseEnter={hover} onClick={() => act("hop")} title={L("Другой сервер", "Another server")}>
                <Icon name="shuffle" size={14} />{L("Другой", "Another")}
              </button>
            )}
          </div>
        </section>
      ) : (
        <section className="tm__card tm__item tm__empty">
          <Icon name="games" size={18} />{L("Ещё нет сыгранных игр", "No games played yet")}
        </section>
      )}

      <nav className="tm__list">
        {!st.studio && st.accounts.length > 1 && (
          <>
            <button className={`tm__row tm__item ${open === "acc" ? "tm__row--open" : ""}`} onMouseEnter={hover} onClick={() => setOpen(open === "acc" ? null : "acc")}>
              <Icon name="user" size={16} />
              <span className="tm__label">{L("Аккаунт", "Account")}</span>
              <span className="tm__value">
                {active?.avatar && <img className="tm__ava" src={active.avatar} alt="" draggable={false} />}
                {active ? active.displayName || active.name : ""}
              </span>
              <span className="tm__chev"><Icon name="chev" size={14} /></span>
            </button>
            {open === "acc" && (
              <div className="tm__sub">
                {st.accounts.map((a, i) => (
                  <button key={a.id} className={`tm__opt ${a.active ? "tm__opt--on" : ""}`} style={{ animationDelay: `${i * 30}ms` }} onMouseEnter={hover} onClick={() => act(`acc:${a.id}`)}>
                    {a.avatar ? <img className="tm__ava" src={a.avatar} alt="" draggable={false} /> : <span className="tm__ava" />}
                    <span className="tm__optname">{a.displayName || a.name}<small>@{a.name}</small></span>
                    {a.active && <Icon name="check" size={14} />}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {!st.studio && st.flags.length > 1 && (
          <>
            <button className={`tm__row tm__item ${open === "flags" ? "tm__row--open" : ""}`} onMouseEnter={hover} onClick={() => setOpen(open === "flags" ? null : "flags")}>
              <Icon name="flags" size={16} />
              <span className="tm__label">{L("Флаги", "Flags")}</span>
              <span className="tm__value">{st.activeFlags}</span>
              <span className="tm__chev"><Icon name="chev" size={14} /></span>
            </button>
            {open === "flags" && (
              <div className="tm__sub">
                {st.flags.map((f, i) => (
                  <button key={f} className={`tm__opt ${f === st.activeFlags ? "tm__opt--on" : ""}`} style={{ animationDelay: `${i * 30}ms` }} onMouseEnter={hover} onClick={() => act(`ff:${f}`)}>
                    <span className="tm__optname">{f}</span>
                    {f === st.activeFlags && <Icon name="check" size={14} />}
                  </button>
                ))}
              </div>
            )}
          </>
        )}
        {st.studio?.rojo && (
          <button className="tm__row tm__item" onMouseEnter={hover} onClick={() => act("rojo_stop")}>
            <Icon name="plug" size={16} /><span className="tm__label">{L("Остановить Rojo", "Stop Rojo")}</span>
          </button>
        )}
        {st.studio && (
          <button className="tm__row tm__item" onMouseEnter={hover} onClick={() => act("mode_play")}>
            <Icon name="games" size={16} /><span className="tm__label">{L("Игровой режим", "Play mode")}</span>
          </button>
        )}
        {st.roblox && (
          <button className="tm__row tm__row--danger tm__item" onMouseEnter={hover} onClick={() => act("kill")}>
            <Icon name="close" size={16} /><span className="tm__label">{L("Закрыть Roblox", "Close Roblox")}</span>
          </button>
        )}
      </nav>

      <button className="tm__open tm__item" onMouseEnter={hover} onClick={() => act("open")}>
        {L("Открыть AniBlox", "Open AniBlox")}
      </button>
    </div>
  );
}
