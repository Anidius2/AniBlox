import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, type Logged, verText } from "../api";
import { usePresence } from "../presence";
import { useStore } from "../store";
import { Icon } from "./Icon";

/**
 * The notification centre: every pop-up AniBlox showed (or would have, with pop-ups off) —
 * friends who started playing, cheaper wishes, crashes, updates — so a missed one isn't lost.
 */
export function Bell() {
  const { L, lang, fail, setFocusMod, go } = useStore();
  const [list, setList] = useState<Logged[]>([]);
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement | null>(null);
  const pres = usePresence(open, 200);
  const [now, setNow] = useState(Date.now() / 1000);

  useEffect(() => {
    const load = () => void api.notesList().then((x) => setList(x ?? [])).catch(() => {});
    load();
    const off = listen("notes", load);
    return () => void off.then((f) => f());
  }, []);
  useEffect(() => {
    if (!open) return;
    setNow(Date.now() / 1000);
    void api.notesSeen().then(() => setList((l) => l.map((x) => ({ ...x, read: true })))).catch(() => {});
    const close = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open]);

  const unread = list.filter((x) => !x.read).length;
  const ago = (at: number) => {
    const s = Math.max(0, now - at);
    if (s < 60) return L("только что", "just now");
    if (s < 3600) return L(`${Math.floor(s / 60)} мин назад`, `${Math.floor(s / 60)} min ago`);
    if (s < 86400) return L(`${Math.floor(s / 3600)} ч назад`, `${Math.floor(s / 3600)} h ago`);
    return new Date(at * 1000).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-US", { day: "numeric", month: "short" });
  };

  const row = (x: Logged) => {
    const n = x.note;
    let img = "", icon = "bell", title = "", text = "", act: (() => void) | null = null;
    if (n.friend) {
      const f = n.friend;
      img = f.avatar;
      icon = "user";
      title = f.displayName || f.name;
      text = n.own ? L(`с другого устройства: ${f.game}`, `on another device: ${f.game}`) : L(`играет в ${f.game}`, `is playing ${f.game}`);
      if (n.joinable) act = () => void api.notifyJoin(f.placeId, f.jobId).catch(fail);
    } else if (n.wish) {
      img = n.wish.icon;
      icon = "heart";
      title = L("Желаемое", "Wishlist");
      text = n.wish.text;
      const url = n.wish.url;
      act = () => void openUrl(url).catch(() => {});
    } else if (n.crash) {
      const c = n.crash;
      img = c.icon;
      icon = "games";
      title = L("Roblox вылетел", "Roblox crashed");
      text = c.placeId ? L(`${c.name} · перезайти`, `${c.name} · rejoin`) : L("Открыть лог", "Open the log");
      act = c.placeId ? () => void api.notifyJoin(c.placeId, c.jobId).catch(fail) : () => void api.openFolder("logs").catch(fail);
    } else if (n.game) {
      const g = n.game;
      img = g.icon;
      icon = "games";
      title = L("Игра обновилась", "Game updated");
      text = L(`${g.name} · играть`, `${g.name} · play`);
      act = () => void api.notifyJoin(g.placeId, "").catch(fail);
    } else if (n.mods) {
      const md = n.mods;
      img = md.icon;
      icon = "mods";
      title = md.count > 1 ? L(`Новые моды в каталоге: ${md.count}`, `New mods in the catalog: ${md.count}`) : L("Новый мод в каталоге", "New mod in the catalog");
      text = md.names.join(", ") + (md.count > md.names.length ? "…" : "");
      act = () => { setFocusMod(md.id); go("mods"); };
    } else if (n.update) {
      icon = "upload";
      title = n.update.beta ? L(`Бета AniBlox ${verText(n.update.version, true)}`, `AniBlox ${verText(n.update.version, false)}`) : L(`Вышел AniBlox ${n.update.version}`, `AniBlox ${n.update.version} is out`);
      text = L("Открыть", "Open");
      act = () => void api.openUpdateWindow().catch(fail);
    } else return null;
    return (
      <button key={x.id} className={`bell__row ${x.read ? "" : "bell__row--new"} ${act ? "" : "bell__row--still"}`} onClick={() => { if (act) { setOpen(false); act(); } }}>
        <span className={`bell__pic ${n.friend ? "bell__pic--round" : ""}`}>{img ? <img src={img} alt="" loading="lazy" /> : <Icon name={icon} size={16} />}</span>
        <span className="bell__body">
          <span className="bell__title ellipsis">{title}</span>
          {text && <span className="bell__text">{text}</span>}
        </span>
        <span className="bell__time muted">{ago(x.at)}</span>
      </button>
    );
  };

  const r = btn.current?.getBoundingClientRect();
  return (
    <>
      <button ref={btn} className={`gear bell ${open ? "bell--open" : ""}`} aria-label={L("Уведомления", "Notifications")} title={L("Уведомления", "Notifications")} onClick={() => setOpen((o) => !o)}>
        <Icon name="bell" size={18} />
        {unread > 0 && <span key={unread} className="bell__badge">{unread > 9 ? "9+" : unread}</span>}
      </button>
      {pres.shown && r && createPortal(
        <div className="bell__shade" onMouseDown={() => setOpen(false)}>
          <div className={`bell__panel ${pres.leaving ? "bell__panel--out" : ""}`} style={{ top: r.bottom + 8, right: Math.max(12, innerWidth - r.right - 8) }} onMouseDown={(e) => e.stopPropagation()}>
            <div className="bell__head">
              <b>{L("Уведомления", "Notifications")}</b>
              {list.length > 0 && <button className="linkbtn" onClick={() => void api.notesClear().then(() => setList([])).catch(fail)}>{L("Очистить", "Clear")}</button>}
            </div>
            <div className="bell__list">
              {list.length === 0 ? <p className="bell__empty muted">{L("Уведомлений нет. Здесь хранятся: друзья в игре, скидки из желаемого, обновления игр, новые моды, вылеты.", "No notifications. Kept here: friends playing, wishlist deals, game updates, new mods, crashes.")}</p> : list.map(row)}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
