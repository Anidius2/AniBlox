import { useEffect, useMemo, useState } from "react";
import qrcode from "qrcode-generator";
import { api, type SecondInfo } from "../api";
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

/** Settings → Overlay → Second screen: the panel's numbers on a phone in the home network. */
export function SecondScreen() {
  const { L, settings, update, fail, confirm, toast } = useStore();
  const [info, setInfo] = useState<SecondInfo | null>(null);
  const on = settings?.secondScreen ?? false;
  useEffect(() => {
    let alive = true;
    const tick = () => void api.secondScreenInfo().then((v) => alive && setInfo(v)).catch(() => {});
    tick();
    const t = window.setInterval(tick, 1500);
    return () => { alive = false; window.clearInterval(t); };
  }, [on]);
  if (!settings) return null;

  return (
    <section className="tile sscr">
      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Второй экран", "Second screen")}</span>
          <span className="muted small">{L(
            "Цифры оверлея на телефоне: отсканируйте код камерой. Только для телефона в той же Wi-Fi сети, только чтение — с телефона ничего нельзя изменить.",
            "The overlay's numbers on your phone: scan the code with the camera. Only for a phone on the same Wi-Fi, read only — nothing can be changed from the phone.",
          )}</span>
        </div>
        <Toggle on={on} label="second-screen" onChange={(v) => void update({ secondScreen: v })} />
      </div>
      {on && (
        <div className="sscr__body">
          {info?.url ? (
            <>
              <Qr text={info.url} />
              <div className="sscr__side">
                <span className={`sscr__state ${info.watching ? "sscr__state--on" : ""}`}><i /> {info.watching ? L("Телефон подключён", "A phone is connected") : L("Ждёт телефон", "Waiting for a phone")}</span>
                <code className="sscr__url" title={info.url}>{info.url.replace(/\/s\/.+$/, "/s/•••")}</code>
                <div className="row">
                  <button className="btn btn--ghost" onClick={() => void navigator.clipboard.writeText(info.url!).then(() => toast(L("Ссылка скопирована", "Link copied"), "ok"))}><Icon name="copy" size={15} /> {L("Ссылка", "Link")}</button>
                  <button className="btn btn--ghost" onClick={async () => {
                    if (!(await confirm(L("Отвязать все телефоны? Старый код и ссылки перестанут работать.", "Unlink every phone? The old code and links stop working.")))) return;
                    try { await api.secondScreenUnlink(); setInfo(await api.secondScreenInfo()); toast(L("Новый код готов", "New code ready"), "ok"); } catch (e) { fail(e); }
                  }}>{L("Отвязать всех", "Unlink all")}</button>
                </div>
                <ul className="sscr__notes muted small">
                  <li>{L("Показывает строки, включённые в оверлее. Сам оверлей при этом должен быть включён.", "Shows the rows turned on in the overlay. The overlay itself must be on.")}</li>
                  <li>{L("Если Windows спросит про доступ к сети — разрешите для частных (домашних) сетей.", "If Windows asks about network access — allow it for private (home) networks.")}</li>
                  <li>{L("Страница открывается по http (так работает домашняя сеть): добавьте её в закладки. «Не гасить экран» — кнопка внизу страницы.", "The page opens over http (that's how a home network works): bookmark it. \"Keep screen on\" is the button at the bottom of the page.")}</li>
                </ul>
              </div>
            </>
          ) : info?.error ? <p className="warn small">⚠ {info.error}</p> : <div className="loading"><span /><span /><span /></div>}
        </div>
      )}
    </section>
  );
}
