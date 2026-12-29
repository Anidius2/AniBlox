import { useEffect, useMemo, useRef, useState } from "react";
import qrcode from "qrcode-generator";
import { api, type MonitorInfo, type SecondInfo } from "../api";
import { useStore } from "../store";
import { Toggle } from "../pages/SettingsParts";
import { Icon } from "./Icon";

/** The QR code as dark squares (drawn here, the address never leaves the PC). */
function Qr({ text }: { text: string }) {
  const cells = useMemo(() => {
    const q = qrcode(0, "M");
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    const out: Array<[number, number]> = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) out.push([c, r]);
    return { n, out };
  }, [text]);
  const m = 2;
  return (
    <svg className="sscr__qr" viewBox={`${-m} ${-m} ${cells.n + 2 * m} ${cells.n + 2 * m}`} shapeRendering="crispEdges" role="img" aria-label="QR">
      <rect x={-m} y={-m} width={cells.n + 2 * m} height={cells.n + 2 * m} fill="#fff" />
      <path d={cells.out.map(([x, y]) => `M${x} ${y}h1v1h-1z`).join("")} fill="#000" />
    </svg>
  );
}

/** The numbers in an AniBlox window on another monitor of this PC: drag the panel onto a monitor
 *  (or click one). The in-game overlay hides while the window is open. */
function DeskScreens() {
  const { L, fail } = useStore();
  const [mons, setMons] = useState<MonitorInfo[] | null>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; over: number | null } | null>(null);
  const map = useRef<HTMLDivElement>(null);
  const load = () => api.secondMonitors().then(setMons).catch(() => setMons([]));
  useEffect(() => {
    void load();
    const t = window.setInterval(() => void load(), 2000);
    return () => window.clearInterval(t);
  }, []);
  if (!mons) return null;
  const open = async (i?: number) => {
    try { await api.secondDeskOpen(i); await load(); } catch (e) { fail(e); }
  };
  const close = async () => { try { await api.secondDeskClose(); await load(); } catch (e) { fail(e); } };
  const isOpen = mons.some((m) => m.desk);
  const minX = Math.min(...mons.map((m) => m.x)), minY = Math.min(...mons.map((m) => m.y));
  const maxX = Math.max(...mons.map((m) => m.x + m.w)), maxY = Math.max(...mons.map((m) => m.y + m.h));
  const W = Math.max(1, maxX - minX), H = Math.max(1, maxY - minY);
  const under = (x: number, y: number) => {
    const els = map.current?.querySelectorAll<HTMLElement>(".desk__mon");
    let hit: number | null = null;
    els?.forEach((el, i) => { const r = el.getBoundingClientRect(); if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) hit = i; });
    return hit;
  };
  const start = (e: React.PointerEvent) => {
    e.preventDefault();
    setDrag({ x: e.clientX, y: e.clientY, over: null });
    const move = (ev: PointerEvent) => setDrag({ x: ev.clientX, y: ev.clientY, over: under(ev.clientX, ev.clientY) });
    const up = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const hit = under(ev.clientX, ev.clientY);
      setDrag(null);
      if (hit != null) void open(hit);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const single = mons.length < 2;

  return (
    <div className="desk">
      <div className="setting__text">
        <span className="strong">{L("На мониторе компьютера", "On a monitor of this PC")}</span>
        <span className="muted small">{single
          ? L("Второй монитор не найден. Окно с цифрами можно открыть рядом с лаунчером.", "No second monitor found. The numbers can open in a window next to the launcher.")
          : L("Перетащите цифры на монитор или нажмите на него. Окно откроется на весь экран, а оверлей в игре спрячется.", "Drag the numbers onto a monitor or click it. The window opens full screen and the in-game overlay hides.")}</span>
      </div>
      <div className="desk__row">
        {!single && (
          <div className="desk__map" ref={map} style={{ aspectRatio: `${W} / ${H}` }}>
            {mons.map((m, i) => (
              <button key={i} type="button" title={`${m.w}×${m.h}`}
                className={`desk__mon ${m.desk ? "desk__mon--on" : ""} ${drag?.over === i ? "desk__mon--over" : ""}`}
                style={{ left: `${((m.x - minX) / W) * 100}%`, top: `${((m.y - minY) / H) * 100}%`, width: `${(m.w / W) * 100}%`, height: `${(m.h / H) * 100}%` }}
                onClick={() => void open(i)}>
                <b>{i + 1}</b>
                <span>{m.desk ? L("Цифры здесь", "Numbers here") : m.main ? "AniBlox" : m.primary ? L("Основной", "Main") : `${m.w}×${m.h}`}</span>
              </button>
            ))}
          </div>
        )}
        <div className="desk__side">
          {!single && !isOpen && (
            <span className={`desk__chip ${drag ? "desk__chip--lift" : ""}`} onPointerDown={start} role="button" tabIndex={0}>
              <Icon name="activity" size={15} /> {L("Цифры", "Numbers")}
            </span>
          )}
          {single && !isOpen && <button className="btn" onClick={() => void open()}><Icon name="activity" size={15} /> {L("Открыть окном", "Open in a window")}</button>}
          {isOpen && <button className="btn btn--ghost" onClick={() => void close()}>{L("Закрыть окно", "Close the window")}</button>}
        </div>
      </div>
      {drag && (
        <span className="desk__chip desk__chip--ghost" style={{ left: drag.x, top: drag.y }}><Icon name="activity" size={15} /> {L("Цифры", "Numbers")}</span>
      )}
    </div>
  );
}

/** Settings → Overlay → Second screen: the overlay's numbers and the live session on a phone. */
export function SecondScreen() {
  const { L, settings, update, fail, confirm, toast } = useStore();
  const [info, setInfo] = useState<SecondInfo | null>(null);
  const on = settings?.secondScreen ?? false;
  const refresh = () => api.secondScreenInfo().then(setInfo).catch(() => {});
  useEffect(() => {
    let alive = true;
    const tick = () => void api.secondScreenInfo().then((v) => alive && setInfo(v)).catch(() => {});
    tick();
    const t = window.setInterval(tick, 1500);
    return () => { alive = false; window.clearInterval(t); };
  }, [on]);
  if (!settings) return null;
  const home = info?.mode === "home";
  const set = async (mode?: "internet" | "home", ip?: string) => {
    try { await api.secondScreenSet(mode, ip); await refresh(); } catch (e) { fail(e); }
  };
  const kind = (k: string) => (k === "cable" ? L("Кабель", "Cable") : k === "wifi" ? "Wi-Fi" : L("Сеть", "Network"));
  const state = info?.watching
    ? [L("Телефон подключён", "A phone is connected"), true]
    : !home && info?.link === "down"
      ? [L("Нет связи с сервером — есть интернет?", "Can't reach the server — internet on?"), false]
      : !home && info?.link !== "on"
        ? [L("Подключаюсь к серверу…", "Connecting to the server…"), false]
        : [L("Ждёт телефон", "Waiting for a phone"), false];

  return (
    <section className="tile sscr">
      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Второй экран на телефоне", "Second screen on a phone")}</span>
          <span className="muted small">{L(
            "Цифры оверлея и сессия на телефоне: отсканируйте код камерой. Только чтение — с телефона ничего нельзя изменить.",
            "The overlay's numbers and the session on your phone: scan the code with the camera. Read only — nothing can be changed from the phone.",
          )}</span>
        </div>
        <Toggle on={on} label="second-screen" onChange={(v) => void update({ secondScreen: v })} />
      </div>
      {on && info?.canInternet && (
        <div className="seg sscr__mode" role="radiogroup">
          <button role="radio" aria-checked={!home} className={`seg__btn ${!home ? "seg__btn--on" : ""}`} onClick={() => void set("internet")}>
            <Icon name="globe" size={14} /> {L("Через интернет", "Over the internet")}
          </button>
          <button role="radio" aria-checked={home} className={`seg__btn ${home ? "seg__btn--on" : ""}`} onClick={() => void set("home")}>
            <Icon name="home" size={14} /> {L("Только дома", "Home network only")}
          </button>
        </div>
      )}
      {on && (
        <div className="sscr__body" key={info?.mode ?? ""}>
          {info?.url ? (
            <>
              <Qr text={info.url} />
              <div className="sscr__side">
                <span className={`sscr__state ${state[1] ? "sscr__state--on" : ""}`}><i /> {state[0]}</span>
                {home ? (
                  info.addresses.length > 1 && (
                    <div className="sscr__ips" role="radiogroup" aria-label={L("Адрес ПК", "PC address")}>
                      {info.addresses.map((a) => (
                        <button key={a.ip} role="radio" aria-checked={info.ip === a.ip} title={a.adapter}
                          className={`chip sscr__ip ${info.ip === a.ip ? "sscr__ip--on" : ""}`} onClick={() => void set(undefined, a.ip)}>
                          <b>{kind(a.kind)}</b> {a.ip}
                        </button>
                      ))}
                    </div>
                  )
                ) : null}
                <div className="row">
                  <button className="btn btn--ghost" onClick={() => void navigator.clipboard.writeText(info.url!).then(() => toast(L("Ссылка скопирована", "Link copied"), "ok"))}><Icon name="copy" size={15} /> {L("Ссылка", "Link")}</button>
                  <button className="btn btn--ghost" onClick={async () => {
                    if (!(await confirm(L("Отвязать все телефоны? Старый код и ссылки перестанут работать.", "Unlink every phone? The old code and links stop working.")))) return;
                    try { await api.secondScreenUnlink(); await refresh(); toast(L("Новый код готов", "New code ready"), "ok"); } catch (e) { fail(e); }
                  }}>{L("Отвязать всех", "Unlink all")}</button>
                </div>
                <ul className="sscr__notes muted small">
                  {home ? (
                    <>
                      <li>{L("Телефон должен быть в той же сети, что и ПК. Если роутеров несколько — выберите адрес выше или включите «Через интернет».", "The phone has to be on the PC's network. With several routers, pick an address above or switch to \"Over the internet\".")}</li>
                      <li>{L("Если Windows спросит про доступ к сети — разрешите для частных (домашних) сетей.", "If Windows asks about network access — allow it for private (home) networks.")}</li>
                      <li>{L("Страница открывается по http, поэтому телефон может гасить экран. Через интернет такого нет.", "The page opens over http, so the phone may dim its screen. Over the internet it doesn't.")}</li>
                    </>
                  ) : (
                    <>
                      <li>{L("Работает в любой сети: другой роутер, мобильный интернет, VPN на ПК. Экран телефона не гаснет.", "Works on any network: another router, mobile data, a VPN on the PC. The phone's screen stays on.")}</li>
                      <li>{L("Цифры шифруются на ПК ключом из этого кода: сервер AniBlox передаёт их, но прочитать не может и ничего не хранит.", "The numbers are encrypted on the PC with a key from this code: the AniBlox server passes them on but can't read them and keeps nothing.")}</li>
                    </>
                  )}
                  <li>{L("Показывает строки, включённые в оверлее, и сессию.", "Shows the rows turned on in the overlay, and the session.")}</li>
                </ul>
              </div>
            </>
          ) : info?.error ? <p className="warn small">⚠ {info.error}</p> : <div className="loading"><span /><span /><span /></div>}
        </div>
      )}
      <DeskScreens />
    </section>
  );
}
