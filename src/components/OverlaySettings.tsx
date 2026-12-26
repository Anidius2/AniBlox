import { useEffect, useRef, useState } from "react";
import { api, type NoteStyle, type OverlayRow, type OverlaySettings, type OverlayStyle } from "../api";
import { useStore } from "../store";
import { Toggle } from "../pages/SettingsParts";
import { Icon } from "./Icon";
import { OVERLAY_SAMPLE, PanelBody } from "../Overlay";
import { NoteCard, SAMPLE_NOTE } from "../OverlayNote";

const ALL_ROWS: OverlayRow[] = ["fps", "ping", "server", "players", "region", "time", "cpu", "gpu"];

/** The rows in the chosen order, every one of them (new ones at the end). */
const ordered = (o: OverlaySettings): OverlayRow[] => {
  const out: OverlayRow[] = [];
  for (const id of [...(o.order ?? []), ...ALL_ROWS]) if (ALL_ROWS.includes(id) && !out.includes(id)) out.push(id);
  return out;
};

/** Settings → Overlay: small numbers over the game, each one on or off. */
export function OverlaySettingsTile() {
  const { L, lang, settings, update, fail, toast } = useStore();
  const [helper, setHelper] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api.overlayFpsStatus().then((s) => setHelper(s.ready)).catch(() => setHelper(false)), []);
  const o = settings?.overlay;
  if (!o) return null;
  // moved by hand in the game: the corner buttons then put it back into a corner
  const custom = o.x >= 0 && o.y >= 0;
  const keys = settings?.hotkeys?.overlay || "Alt+O";
  const set = (patch: Partial<OverlaySettings>) => void update({ overlay: { ...o, ...patch } }, { label: L("Оверлей", "Overlay") });

  const setup = async () => {
    setBusy(true);
    try {
      const s = await api.overlayFpsSetup();
      setHelper(s.ready);
      if (s.ready) toast(L("Счётчик FPS готов", "The FPS counter is ready"), "ok");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      setHelper((await api.overlayFpsRemove()).ready);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const info: Record<OverlayRow, [string, string]> = {
    fps: ["FPS", L("Кадры в секунду в игре.", "Frames per second in the game.")],
    ping: [L("Пинг до сервера", "Ping to the server"), L("Измеряется AniBlox до адреса сервера. Близок к пингу Roblox, но не равен ему: Roblox меряет по своему протоколу. Если сервер не отвечает на пинг, показывается примерное значение по расстоянию, со знаком «~».", "Measured by AniBlox to the server's address. Close to Roblox's own ping, not the same: Roblox measures over its own protocol. When the server doesn't answer pings, a rough value from the distance is shown, marked \"~\".")],
    server: [L("Состояние сервера", "Server state"), L("FPS сервера и средний пинг игроков на нём, по данным Roblox. Обновляется раз в минуту. В больших играх сервер может не найтись в списке Roblox — тогда строка не показывается.", "The server's FPS and its players' average ping, as Roblox reports them. Updated once a minute. In big games the server may be missing from Roblox's list; the row is hidden then.")],
    players: [L("Игроки на сервере", "Players on the server"), L("Сколько игроков на сервере и сколько он вмещает, по данным Roblox. Обновляется раз в минуту; если сервера нет в списке Roblox, строка не показывается.", "How many players are on the server and how many it holds, as Roblox reports. Updated once a minute; hidden when the server isn't in Roblox's list.")],
    region: [L("Регион сервера", "Server region"), L("Город и страна сервера, по его адресу.", "The server's city and country, from its address.")],
    time: [L("Время в игре", "Time in the game"), L("Сколько идёт текущая игра.", "How long the current game has been going.")],
    cpu: [L("Загрузка процессора", "Processor load"), L("Всего компьютера, в процентах.", "The whole computer, in percent.")],
    gpu: [L("Загрузка видеокарты", "Graphics card load"), L("Всеми программами, как в Диспетчере задач.", "By all programs, like in Task Manager.")],
  };
  const looks: [OverlayStyle, string][] = [["stack", L("Столбик", "Stack")], ["line", L("Строка", "Line")], ["plate", L("Плашка", "Plate")], ["chips", L("Чипы", "Chips")], ["mini", L("Мини", "Mini")], ["big", L("Крупный", "Big")]];
  const noteLooks: [NoteStyle, string][] = [["card", L("Карточка", "Card")], ["line", L("Строка", "Line")], ["text", L("Текст", "Text")]];
  const order = ordered(o);
  const shown = order.filter((id) => o[id]);
  const notes = o.notes ?? { on: true, x: 0.5, y: 0.1, scale: 1, style: "card" as NoteStyle };

  const corners: [OverlaySettings["corner"], string][] = [["tl", L("Слева сверху", "Top left")], ["tr", L("Справа сверху", "Top right")], ["bl", L("Слева снизу", "Bottom left")], ["br", L("Справа снизу", "Bottom right")]];

  return (
    <section className="tile">
      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Оверлей в игре", "In-game overlay")}</span>
          <span className="muted small">{L("Цифры поверх окна Roblox. Это отдельное окно поверх игры: в Roblox ничего не внедряется, мышь и клавиатуру панель не перехватывает — только пока её двигают.", "Numbers over the Roblox window. It is a separate window over the game: nothing is injected into Roblox, and the panel doesn't take the mouse or keyboard, only while it is being moved.")}</span>
        </div>
        <Toggle on={o.on} label="overlay" onChange={(v) => set({ on: v })} />
      </div>
      {o.on && (
        <>
          <div className="setting setting--col">
            <div className="setting__text">
              <span className="strong">{L("Вид", "Look")}</span>
              <span className="muted small">{L("Как выглядит панель. На примерах — те строки, что включены ниже.", "How the panel looks. The samples show the rows turned on below.")}</span>
            </div>
            <div className="ovlooks">
              {looks.map(([id, label], i) => (
                <button key={id} className={`ovlook ${o.style === id ? "ovlook--on" : ""}`} style={{ ["--i" as string]: i }} onClick={() => set({ style: id })}>
                  <span className="ovlook__view"><PanelBody d={{ ...OVERLAY_SAMPLE, rows: (shown.length ? shown : ["fps"]).slice(0, id === "line" || id === "chips" ? 3 : 4), style: id }} /></span>
                  <span className="ovlook__name">{label}</span>
                </button>
              ))}
            </div>
          </div>
          <div className="setting setting--col">
            <div className="setting__text">
              <span className="strong">{L("Что показывать", "What to show")}</span>
              <span className="muted small">{L("Порядок меняется перетаскиванием за ручку слева.", "Drag the handle on the left to change the order.")}</span>
            </div>
            <RowList order={order} on={(id) => Boolean(o[id])} info={info} onToggle={(id, v) => set({ [id]: v })} onOrder={(ids) => set({ order: ids })} />
          </div>
          {o.fps && helper === false && (
            <div className="ovnote">
              <Icon name="shield" size={18} />
              <div>
                <b>{L("Счётчику FPS нужно разрешение Windows", "The FPS counter needs a Windows permission")}</b>
                <p className="muted small">{L("Кадры считает сама Windows, как это делают MSI Afterburner и PresentMon. Это доступно только с правами администратора, поэтому AniBlox один раз создаёт задание в Планировщике заданий Windows. Windows покажет окно «Разрешить этому приложению вносить изменения?», это ожидаемо. В Roblox ничего не меняется, на аккаунт это не влияет. Перезагрузка не нужна. Удалить задание можно здесь же.", "Frames are counted by Windows itself, the way MSI Afterburner and PresentMon do it. That is only allowed with administrator rights, so AniBlox creates a Task Scheduler task once. Windows will ask \u201cAllow this app to make changes?\u201d \u2014 that is expected. Nothing in Roblox changes and the account isn't affected. No restart is needed. The task can be removed here.")}</p>
                <button className="btn" disabled={busy} onClick={() => void setup()}>{busy ? <span className="dots" /> : L("Разрешить", "Allow")}</button>
              </div>
            </div>
          )}
          {o.fps && helper === true && (
            <div className="setting">
              <div className="setting__text">
                <span className="muted small">{L("Счётчик FPS настроен. Он включается сам, когда идёт игра.", "The FPS counter is set up. It starts by itself while a game is on.")}</span>
              </div>
              <button className="btn btn--ghost" disabled={busy} onClick={() => void remove()}>{L("Удалить задание", "Remove the task")}</button>
            </div>
          )}
          <div className="setting">
            <div className="setting__text">
              <span className="strong">{L("Положение", "Position")}</span>
              <span className="muted small">
                {L(`Панель можно перетащить, изменить её размер и повернуть прямо на экране: кнопкой «Настроить» или в игре — ${keys}. Экран затемняется, панель обводится рамкой. Esc — готово.`, `The panel can be dragged, resized and turned right on the screen: with "Set up", or in the game with ${keys}. The screen darkens and the panel gets a frame. Esc when done.`)}
                {custom && ` ${L("Сейчас панель стоит там, куда её перенесли.", "The panel is where it was moved to now.")}`}
              </span>
            </div>
            <div className="pf-acts">
              <button className="btn btn--small" onClick={() => void api.overlayEdit(true).catch(fail)}>{L("Настроить", "Set up")}</button>
              {(custom || o.scale !== 1 || o.rot !== 0) && <button className="btn btn--small btn--ghost" onClick={() => set({ x: -1, y: -1, scale: 1, rot: 0 })}>{L("Вернуть в угол", "Back to the corner")}</button>}
            </div>
          </div>
          <div className="setting">
            <span className="strong">{L("Угол", "Corner")}</span>
            <div className="seg">
              {corners.map(([c, label]) => (
                <button key={c} className={`seg__btn ${!custom && o.corner === c ? "seg__btn--on" : ""}`} onClick={() => set({ corner: c, x: -1, y: -1 })}>{label}</button>
              ))}
            </div>
          </div>
          <div className="setting">
            <div className="setting__text">
              <span className="strong">{L("Уведомления в игре", "Pop-ups in the game")}</span>
              <span className="muted small">{L(`Пока открыта игра, уведомления AniBlox (друг зашёл в игру, обновления) приходят поверх неё, а не в угол экрана. Мышь они не перехватывают. Место и размер — кнопкой «Настроить» выше или ${keys} в игре.`, `While a game is open, AniBlox's pop-ups (a friend started playing, updates) come over it instead of the screen corner. They don't take the mouse. Place and size: "Set up" above, or ${keys} in the game.`)}</span>
            </div>
            <Toggle on={notes.on} label="notes" onChange={(v) => set({ notes: { ...notes, on: v } })} />
          </div>
          {notes.on && (
            <div className="setting setting--col">
              <div className="setting__text">
                <span className="strong">{L("Вид уведомлений", "Pop-up look")}</span>
              </div>
              <div className="ovlooks ovlooks--notes">
                {noteLooks.map(([id, label], i) => (
                  <button key={id} className={`ovlook ${notes.style === id ? "ovlook--on" : ""}`} style={{ ["--i" as string]: i }} onClick={() => set({ notes: { ...notes, style: id } })}>
                    <span className="ovlook__view"><span className="gnbox"><NoteCard note={SAMPLE_NOTE(lang === "ru")} look={id} /></span></span>
                    <span className="ovlook__name">{label}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}


/** The panel's rows: on/off, and their order by dragging the handle. */
function RowList({ order, on, info, onToggle, onOrder }: {
  order: OverlayRow[]; on: (id: OverlayRow) => boolean; info: Record<OverlayRow, [string, string]>;
  onToggle: (id: OverlayRow, v: boolean) => void; onOrder: (ids: OverlayRow[]) => void;
}) {
  const [list, setList] = useState(order);
  const [dragging, setDragging] = useState<OverlayRow | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  // a new order from the settings (another window, undo): shown, unless a drag is on
  const key = order.join();
  useEffect(() => { if (!dragging) setList(order); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const grab = (id: OverlayRow) => (e: React.PointerEvent) => {
    e.preventDefault();
    setDragging(id);
    let cur = list;
    const move = (ev: PointerEvent) => {
      const items = [...(box.current?.querySelectorAll<HTMLElement>(".ovrow") ?? [])];
      // the place: after every row whose middle is above the pointer
      let at = 0;
      items.forEach((el) => { const r = el.getBoundingClientRect(); if (el.dataset.id !== id && ev.clientY > r.top + r.height / 2) at++; });
      const rest = cur.filter((x) => x !== id);
      const next = [...rest.slice(0, at), id, ...rest.slice(at)];
      if (next.join() !== cur.join()) { cur = next; setList(next); }
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setDragging(null);
      if (cur.join() !== order.join()) onOrder(cur);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div className="ovrows" ref={box}>
      {list.map((id) => (
        <div key={id} data-id={id} className={`ovrow ${dragging === id ? "ovrow--drag" : ""} ${on(id) ? "" : "ovrow--off"}`}>
          <button className="ovrow__grip" onPointerDown={grab(id)} aria-label="↕"><i /><i /><i /></button>
          <div className="setting__text">
            <span className="strong">{info[id][0]}</span>
            <span className="muted small">{info[id][1]}</span>
          </div>
          <Toggle on={on(id)} label={id} onChange={(v) => onToggle(id, v)} />
        </div>
      ))}
    </div>
  );
}
