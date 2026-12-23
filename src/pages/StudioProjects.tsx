import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, errText, bytes, studio, type LocalFile, type StudioProject, type StudioRecent, type StudioStatus } from "../api";
import { Icon } from "../components/Icon";
import { useStore } from "../store";

export function ago(ts: number, ru: boolean): string {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return ru ? "только что" : "just now";
  if (s < 3600) return ru ? `${Math.floor(s / 60)} мин назад` : `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return ru ? `${Math.floor(s / 3600)} ч назад` : `${Math.floor(s / 3600)} h ago`;
  const d = Math.floor(s / 86400);
  return ru ? `${d} дн назад` : `${d} d ago`;
}

export function span(sec: number, ru: boolean): string {
  const m = Math.max(1, Math.round(sec / 60));
  if (m < 60) return ru ? `${m} мин` : `${m} min`;
  const h = Math.floor(m / 60);
  return ru ? `${h} ч ${m % 60} мин` : `${h} h ${m % 60} min`;
}

const hub = (universeId: number, part = "overview") => `https://create.roblox.com/dashboard/creations/experiences/${universeId}/${part}`;

/** Studio's state, kept fresh by the "studio" event. */
function useStudio(): StudioStatus | null {
  const [st, setSt] = useState<StudioStatus | null>(null);
  useEffect(() => {
    void studio.status().then(setSt).catch(() => {});
    const off = listen<StudioStatus>("studio", (e) => setSt(e.payload));
    return () => { void off.then((f) => f()); };
  }, []);
  return st;
}

export function Projects() {
  const { L, lang, fail, toast, openMenu, account } = useStore();
  const ru = lang === "ru";
  const st = useStudio();
  const [recent, setRecent] = useState<StudioRecent[]>([]);
  const [games, setGames] = useState<StudioProject[] | null>(null);
  const [gamesErr, setGamesErr] = useState<string | null>(null);
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [group, setGroup] = useState<string>("*");
  const [now, setNow] = useState(Date.now() / 1000);

  const loadRecent = useCallback(() => void studio.recent().then(setRecent).catch(() => {}), []);
  const loadFiles = useCallback(() => void studio.files().then(setFiles).catch(() => {}), []);
  const loadGames = useCallback(() => {
    setGamesErr(null);
    setGames(null);
    studio.games().then(setGames).catch((e) => { setGames([]); setGamesErr(errText(e)); });
  }, []);
  useEffect(() => {
    loadRecent();
    loadFiles();
    const timer = setInterval(() => setNow(Date.now() / 1000), 20000);
    return () => clearInterval(timer);
  }, [loadRecent, loadFiles]);
  useEffect(() => { if (account) loadGames(); else { setGames([]); setGamesErr(null); } }, [account, loadGames]);

  const after = (p: Promise<unknown>, msg: string) => void p.then(() => { toast(msg, "ok"); loadRecent(); loadFiles(); }).catch(fail);
  const openPlace = (g: { placeId: number; universeId: number; name: string; icon: string }) =>
    after(studio.open({ placeId: g.placeId, universeId: g.universeId, name: g.name, icon: g.icon }), L(`Открываю в Studio: ${g.name}`, `Opening in Studio: ${g.name}`));
  const openFile = (path: string, name: string) => after(studio.open({ path }), L(`Открываю в Studio: ${name}`, `Opening in Studio: ${name}`));
  const pickFile = async () => {
    const path = await open({ multiple: false, filters: [{ name: "Roblox place", extensions: ["rbxl", "rbxlx"] }] });
    if (typeof path === "string") openFile(path, path.split(/[\\/]/).pop() ?? path);
  };
  const addFile = async () => {
    const path = await open({ multiple: false, filters: [{ name: "Roblox place", extensions: ["rbxl", "rbxlx"] }] });
    if (typeof path === "string") void studio.pin(path, true).then(setFiles).catch(fail);
  };

  const groups = useMemo(() => {
    const names = new Set<string>();
    games?.forEach((g) => names.add(g.group));
    return [...names];
  }, [games]);
  const shown = (games ?? []).filter((g) => group === "*" || g.group === group);

  const projectMenu = (e: React.MouseEvent, g: StudioProject) =>
    openMenu(e, [
      { label: L("Открыть в Studio", "Open in Studio"), icon: "box", onClick: () => openPlace(g) },
      { label: L("Обзор в Creator Hub", "Creator Hub overview"), icon: "external", onClick: () => void openUrl(hub(g.universeId)).catch(fail) },
      { label: L("Настройки игры", "Game settings"), icon: "settings", onClick: () => void openUrl(hub(g.universeId, "configure")).catch(fail) },
      { label: L("Страница игры", "Game page"), icon: "games", onClick: () => void openUrl(`https://www.roblox.com/games/${g.placeId}`).catch(fail) },
    ]);
  const recentMenu = (e: React.MouseEvent, r: StudioRecent) =>
    openMenu(e, [
      r.kind === "file"
        ? { label: L("Показать в папке", "Show in folder"), icon: "folder", onClick: () => void studio.openFolder("file", r.path).catch(fail) }
        : { label: L("Обзор в Creator Hub", "Creator Hub overview"), icon: "external", onClick: () => void openUrl(hub(r.universeId)).catch(fail) },
      { label: L("Убрать из недавних", "Remove from recent"), icon: "close", danger: true, onClick: () => void studio.forget(r).then(setRecent).catch(fail) },
    ]);

  const live = st?.session;
  return (
    <div className="page">
      <div className="headline headline--row">
        <h1>{L("Проекты", "Projects")}</h1>
        <div className="row">
          <button className="btn btn--ghost" onClick={() => void pickFile().catch(fail)}><Icon name="file" size={15} /> {L("Открыть файл", "Open a file")}</button>
          <button className="btn" disabled={!st?.installed} onClick={() => void studio.open().then(() => toast(L("Запускаю Studio", "Starting Studio"), "ok")).catch(fail)}>
            <Icon name="play" size={15} /> {L("Запустить Studio", "Start Studio")}
          </button>
        </div>
      </div>

      <section className={`now now--compact ${live ? "now--live" : ""}`}>
        {live ? (
          <>
            <div className="now__art now__art--studio"><Icon name="box" size={40} /></div>
            <div className="now__body">
              <span className="eyebrow">{L("Сейчас в Studio", "Now in Studio")}</span>
              <h2 className="ellipsis">{live.name || L("Стартовая страница", "Start page")}</h2>
              <div className="facts-row">
                <span className="pill"><Icon name="clock" size={13} /> {span(now - live.since, ru)}</span>
              </div>
            </div>
          </>
        ) : (
          <div className="now__idle">
            <Icon name="box" size={28} />
            <span className="strong">{st?.running ? L("Studio открыта", "Studio is open") : L("Studio сейчас закрыта", "Studio is closed")}</span>
            {recent[0] && (
              <button className="btn" onClick={() => (recent[0].kind === "file" ? openFile(recent[0].path, recent[0].name) : openPlace(recent[0]))}>
                <Icon name="history" size={15} /> {L("Продолжить:", "Continue:")} {recent[0].name}
              </button>
            )}
          </div>
        )}
      </section>

      {recent.length > 0 && (
        <section className="tile">
          <div className="tile__head">
            <h2 className="tile__title"><Icon name="history" size={17} /> {L("Недавние", "Recent")}</h2>
          </div>
          <div className="ggrid ggrid--small">
            {recent.slice(0, 12).map((r, i) => (
              <div key={`${r.kind}${r.placeId}${r.path}`} className="gcard pop hover-sfx" style={{ ["--i" as string]: i }} role="button" tabIndex={0}
                onClick={() => (r.kind === "file" ? openFile(r.path, r.name) : openPlace(r))} onContextMenu={(e) => recentMenu(e, r)}>
                <div className="gcard__art">{r.icon ? <img src={r.icon} alt="" /> : <Icon name={r.kind === "file" ? "file" : "box"} size={28} />}</div>
                <span className="gcard__name ellipsis">{r.name || r.path}</span>
                <span className="gcard__meta">{r.kind === "file" ? L("файл", "file") : L("опубликован", "published")} · {ago(r.last, ru)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="games" size={17} /> {L("Мои игры", "My games")} {games && games.length > 0 && <span className="muted">· {games.length}</span>}</h2>
          {account && <button className="linkbtn" onClick={loadGames}>{L("Обновить", "Refresh")}</button>}
        </div>
        {!account ? (
          <div className="empty-row">
            <Icon name="user" size={18} /> {L("Для списка своих игр нужен вход в аккаунт Roblox", "Sign in to Roblox to see your games")}
            <button className="btn" onClick={() => void api.login().catch(fail)}>{L("Войти", "Sign in")}</button>
          </div>
        ) : games === null ? (
          <div className="empty">{L("Загружаю…", "Loading…")}</div>
        ) : gamesErr ? (
          <div className="empty-row"><Icon name="refresh" size={18} /> {L("Не удалось загрузить игры", "Couldn't load your games")} <button className="linkbtn" onClick={loadGames}>{L("Ещё раз", "Try again")}</button></div>
        ) : games.length === 0 ? (
          <div className="empty">{L("Пока нет ни одной игры", "No games yet")}</div>
        ) : (
          <>
            {groups.length > 1 && (
              <div className="seg">
                <button className={`seg__btn ${group === "*" ? "seg__btn--on" : ""}`} onClick={() => setGroup("*")}>{L("Все", "All")}</button>
                {groups.map((g) => (
                  <button key={g || "me"} className={`seg__btn ${group === g ? "seg__btn--on" : ""}`} onClick={() => setGroup(g)}>{g || L("Мои", "Mine")}</button>
                ))}
              </div>
            )}
            <div className="ggrid">
              {shown.map((g, i) => (
                <div key={g.universeId} className="gcard pop hover-sfx" style={{ ["--i" as string]: Math.min(i, 14) }} role="button" tabIndex={0}
                  onClick={() => openPlace(g)} onContextMenu={(e) => projectMenu(e, g)}>
                  <div className="gcard__art">{g.icon ? <img src={g.icon} alt="" /> : <Icon name="box" size={28} />}</div>
                  <span className="gcard__name ellipsis">{g.name}</span>
                  <span className="gcard__meta">
                    <span className={`live-dot ${g.public ? "" : "live-dot--off"}`} /> {g.public ? L("открыта", "public") : L("закрыта", "private")}{g.group && ` · ${g.group}`}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </section>

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="file" size={17} /> {L("Файлы на компьютере", "Files on this PC")}</h2>
          <button className="linkbtn" onClick={() => void addFile().catch(fail)}>+ {L("Добавить файл", "Add a file")}</button>
        </div>
        {files.length === 0 ? (
          <div className="empty">{L("Тут появятся .rbxl, открытые через AniBlox", "The .rbxl files you open through AniBlox show up here")}</div>
        ) : (
          <div className="hist">
            {files.map((f) => (
              <div key={f.path} className={`hrow ${f.exists ? "" : "hrow--gone"}`} onContextMenu={(e) => openMenu(e, [
                { label: L("Показать в папке", "Show in folder"), icon: "folder", onClick: () => void studio.openFolder("file", f.path).catch(fail) },
                { label: f.pinned ? L("Открепить", "Unpin") : L("Закрепить", "Pin"), icon: "pin", onClick: () => void studio.pin(f.path, !f.pinned).then(setFiles).catch(fail) },
              ])}>
                <div className="hrow__art hrow__art--icon"><Icon name="file" size={20} /></div>
                <div className="hrow__main">
                  <span className="strong ellipsis">{f.name}</span>
                  <span className="muted small ellipsis">
                    {f.exists ? `${bytes(f.size, lang)} · ${L("изменён", "changed")} ${ago(f.modified, ru)}` : L("файл не найден", "file not found")}
                    {f.pinned && ` · ${L("копий", "backups")}: ${f.backups}`}
                  </span>
                </div>
                <button className={`icon-btn ${f.pinned ? "icon-btn--on" : ""}`} title={f.pinned ? L("Открепить", "Unpin") : L("Закрепить — с резервными копиями", "Pin — with backups")}
                  onClick={() => void studio.pin(f.path, !f.pinned).then(setFiles).catch(fail)}><Icon name="pin" size={16} /></button>
                <button className="btn btn--ghost" disabled={!f.exists} onClick={() => openFile(f.path, f.name)}><Icon name="box" size={15} /> {L("Открыть", "Open")}</button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
