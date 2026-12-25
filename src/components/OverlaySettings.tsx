import { useEffect, useState } from "react";
import { api, type OverlaySettings } from "../api";
import { useStore } from "../store";
import { Toggle } from "../pages/SettingsParts";
import { Icon } from "./Icon";

/** Settings → Overlay: small numbers over the game, each one on or off. */
export function OverlaySettingsTile() {
  const { L, settings, update, fail, toast } = useStore();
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

  const rows: [keyof OverlaySettings, string, string][] = [
    ["ping", L("Пинг до сервера", "Ping to the server"), L("Измеряется AniBlox до адреса сервера. Близок к пингу Roblox, но не равен ему: Roblox меряет по своему протоколу. Если сервер не отвечает на пинг, показывается примерное значение по расстоянию, со знаком «~».", "Measured by AniBlox to the server's address. Close to Roblox's own ping, not the same: Roblox measures over its own protocol. When the server doesn't answer pings, a rough value from the distance is shown, marked \"~\".")],
    ["server", L("Состояние сервера", "Server state"), L("FPS сервера и средний пинг игроков на нём, по данным Roblox. Обновляется раз в минуту. В больших играх сервер может не найтись в списке Roblox — тогда строка не показывается.", "The server's FPS and its players' average ping, as Roblox reports them. Updated once a minute. In big games the server may be missing from Roblox's list; the row is hidden then.")],
  ];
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
          <div className="setting">
            <div className="setting__text">
              <span className="strong">FPS</span>
              <span className="muted small">{L("Кадры в секунду в игре.", "Frames per second in the game.")}</span>
            </div>
            <Toggle on={o.fps} label="fps" onChange={(v) => set({ fps: v })} />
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
          {rows.map(([k, t, d]) => (
            <div className="setting" key={k}>
              <div className="setting__text">
                <span className="strong">{t}</span>
                <span className="muted small">{d}</span>
              </div>
              <Toggle on={Boolean(o[k])} label={k} onChange={(v) => set({ [k]: v })} />
            </div>
          ))}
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
        </>
      )}
    </section>
  );
}

