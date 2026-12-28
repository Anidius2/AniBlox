import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, hopServer, type FavGame, type HistoryEntry } from "../api";
import { useLiveHistory } from "../history";
import { addedGames, folders } from "../library";
import { anyOf, knownPlace, placeLine, recentGames, searchGamesFor, useFriends } from "../pages/Games";
import { openFolderCentered } from "../pages/Folders";
import { openSettingsTab } from "../pages/Settings";
import { usePresence } from "../presence";
import { sfx } from "../sfx";
import { useStore, type Page } from "../store";
import { themes } from "../themes";
import { Icon } from "./Icon";

/**
 * Ctrl+K: one box for everything. Start typing and it finds games, folders, friends in a game,
 * pages, settings sections and actions; Enter does it. A Roblox link plays that link; anything
 * not found here can be searched on Roblox.
 */

interface Item {
  id: string;
  title: string;
  hint?: string;
  group: string;
  icon?: string;
  img?: string;
  /** extra words it's found by */
  words?: string;
  run: () => void;
}

let toggle: () => void = () => {};
export const openPalette = () => toggle();

const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").trim();

/** How well the query fits: 0 = not at all. Starts of the title and of words count most. */
function score(q: string, it: Item): number {
  const title = norm(it.title);
  const all = `${title} ${norm(it.hint ?? "")} ${norm(it.words ?? "")}`;
  let total = 0;
  for (const w of q.split(/\s+/).filter(Boolean)) {
    if (title.startsWith(w)) total += 6;
    else if (new RegExp(`(^|[\\s«"(.-])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(all)) total += 3;
    else if (all.includes(w)) total += 1;
    else return 0;
  }
  return total;
}

export function Palette() {
  const store = useStore();
  const { L, settings, update, go, mode, switchMode, openPeople, openAvatar, fail, toast, showGame, account } = store;
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const pres = usePresence(open, 180);
  const { history } = useLiveHistory();
  const friends = useFriends();

  toggle = () => setOpen((o) => !o);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyK") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    if (!open) return;
    setQ("");
    setSel(0);
    sfx.tab();
    const t = window.setTimeout(() => input.current?.focus(), 20);
    return () => clearTimeout(t);
  }, [open]);

  const items = useMemo<Item[]>(() => {
    if (!settings) return [];
    const out: Item[] = [];
    const G = { act: L("Действия", "Actions"), game: L("Игры", "Games"), page: L("Страницы", "Pages"), set: L("Настройки", "Settings"), friend: L("Друзья в игре", "Friends playing"), folder: L("Папки", "Folders") };
    const play = (link?: string) => void api.launch(link).catch(fail);

    // ---- actions ----
    const last: HistoryEntry | undefined = history[0];
    out.push({ id: "a:play", title: L("Играть", "Play"), hint: L("Запустить Roblox", "Start Roblox"), group: G.act, icon: "play", words: "запуск start launch roblox", run: () => play() });
    if (last) {
      out.push({ id: "a:rejoin", title: L(`Перезайти: ${last.name}`, `Rejoin: ${last.name}`), hint: L("Тот же сервер", "Same server"), group: G.act, icon: "rejoin", words: "rejoin перезайти сервер",
        run: () => play(`roblox://experiences/start?placeId=${last.placeId}&gameInstanceId=${last.jobId}`) });
      out.push({ id: "a:hop", title: L(`Другой сервер: ${last.name}`, `Other server: ${last.name}`), group: G.act, icon: "shuffle", words: "server hop другой новый",
        run: () => void hopServer(last.placeId, last.jobId).catch(fail) });
    }
    if (account) {
      out.push({ id: "a:friends", title: L("Друзья", "Friends"), group: G.act, icon: "users", words: "друзья friends люди профиль", run: () => openPeople() });
      out.push({ id: "a:avatar", title: L("Аватар", "Avatar"), hint: L("Образы и каталог", "Looks and catalog"), group: G.act, icon: "user", words: "аватар каталог желаемое одежда avatar catalog wishlist", run: () => openAvatar() });
    }
    out.push({ id: "a:mode", title: mode === "studio" ? L("Режим игры", "Play mode") : L("Режим Studio", "Studio mode"), group: G.act, icon: mode === "studio" ? "games" : "box", words: "studio студия режим mode", run: () => void switchMode(mode === "studio" ? "play" : "studio") });
    out.push({ id: "a:upd", title: L("Проверить обновление Roblox", "Check for a Roblox update"), group: G.act, icon: "refresh", words: "обновление update версия",
      run: () => void api.checkUpdate().then((u) => toast(u.upToDate ? L(`Roblox свежий (${u.latest})`, `Roblox is up to date (${u.latest})`) : L(`Есть обновление Roblox (${u.latest})`, `A Roblox update is out (${u.latest})`), "ok")).catch(fail) });
    out.push({ id: "a:folder", title: L("Открыть папку Roblox", "Open the Roblox folder"), group: G.act, icon: "folder", words: "папка folder roblox", run: () => void api.openFolder("roblox").catch(fail) });
    out.push({ id: "a:logs", title: L("Открыть логи", "Open the logs"), group: G.act, icon: "file", words: "логи logs ошибки", run: () => void api.openFolder("logs").catch(fail) });
    out.push({ id: "a:glass", title: L(`Стекло: ${settings.glass ? "выключить" : "включить"}`, `Glass: turn ${settings.glass ? "off" : "on"}`), group: G.act, icon: "settings", words: "стекло размытие glass blur", run: () => void update({ glass: !settings.glass }) });
    out.push({ id: "a:anim", title: L(`Анимации: ${settings.animations ? "выключить" : "включить"}`, `Animations: turn ${settings.animations ? "off" : "on"}`), group: G.act, icon: "settings", words: "анимации animations", run: () => void update({ animations: !settings.animations }) });
    out.push({ id: "a:sounds", title: L(`Звуки интерфейса: ${settings.sounds ? "выключить" : "включить"}`, `Interface sounds: turn ${settings.sounds ? "off" : "on"}`), group: G.act, icon: "sound", words: "звуки sounds", run: () => void update({ sounds: !settings.sounds }) });
    for (const th of themes) {
      if (th.id === settings.theme) continue;
      out.push({ id: `t:${th.id}`, title: L(`Тема: ${th.name.ru}`, `Theme: ${th.name.en}`), group: G.act, icon: "star", words: "тема цвет theme color", run: () => void update({ theme: th.id }) });
    }

    // ---- pages ----
    const pages: Array<[Page, string, string, string, string]> = mode === "studio"
      ? [["projects", "Проекты", "Projects", "box", ""], ["plugins", "Плагины", "Plugins", "plug", ""], ["safety", "Защита", "Safety", "shield", "копии backup"], ["tools", "Инструменты", "Tools", "wrench", "rojo ассеты"], ["sactivity", "Активность Studio", "Studio activity", "activity", ""]]
      : [["home", "Главная", "Home", "home", ""], ["games", "Игры", "Games", "games", "недавние папки"], ["flags", "Fast Flags", "Fast Flags", "flags", "флаги фпс fps"], ["mods", "Моды", "Mods", "mods", "курсор шрифт звуки эмодзи ярлык"], ["activity", "Активность", "Activity", "activity", "история статистика"]];
    for (const [p, ru, en, icon, words] of pages) out.push({ id: `p:${p}`, title: L(ru, en), group: G.page, icon, words, run: () => go(p) });

    // ---- settings sections ----
    const secs: Array<[Parameters<typeof openSettingsTab>[0], string, string, string]> = [
      ["look", "Внешний вид", "Look", "тема стекло язык анимации звуки трей окно загрузки theme glass language"],
      ["graphics", "Графика Roblox", "Roblox graphics", "графика качество fps graphics quality"],
      ["roblox", "Roblox", "Roblox", "ссылки ярлыки канал папка установка несколько окон полностью links channel"],
      ["notify", "Уведомления", "Notifications", "уведомления друзья всплывающие notifications pop-ups"],
      ["discord", "Discord", "Discord", "вебхук облако webhook cloud discord"],
      ["keys", "Горячие клавиши", "Hotkeys", "клавиши сочетания hotkeys keys"],
      ["cache", "Очистка", "Cleaning", "кэш логи место очистить cache logs"],
      ["net", "Сеть", "Network", "сеть пинг vpn network ping"],
      ["updates", "Обновления", "Updates", "обновления updates"],
      ["about", "О программе", "About", "версия копия настроек бэкап about backup"],
    ];
    for (const [tab, ru, en, words] of secs) out.push({ id: `s:${tab}`, title: L(ru, en), hint: L("Настройки", "Settings"), group: G.set, icon: "settings", words, run: () => { go("settings"); openSettingsTab(tab); } });

    // ---- friends in a game ----
    for (const f of friends) {
      const name = f.displayName || f.name;
      const where = f.jobId ? knownPlace(f.jobId) : null;
      const hint = [f.game, where ? placeLine(where, L("ru", "en") === "ru") : ""].filter(Boolean).join(" · ");
      out.push({ id: `f:${f.id}`, title: L(`Зайти к ${name}`, `Join ${name}`), hint, group: G.friend, img: f.avatar, icon: "users", words: `${f.name} ${f.game}`,
        run: () => play(`roblox://experiences/start?placeId=${f.placeId}&gameInstanceId=${f.jobId}`) });
    }

    // ---- folders and games ----
    const fs = folders(settings);
    for (const f of fs) out.push({ id: `d:${f.id}`, title: f.name, hint: L(`Папка · ${f.games.length}`, `Folder · ${f.games.length}`), group: G.folder, icon: "folder", words: f.games.map((g) => g.name).join(" "), run: () => { go("games"); window.setTimeout(() => openFolderCentered(f.id), 220); } });
    const games = recentGames(history, settings.favorites, addedGames(settings));
    const seen = new Set<number>();
    const addGame = (g: FavGame, hint?: string) => {
      if (seen.has(g.placeId)) return;
      seen.add(g.placeId);
      out.push({ id: `g:${g.placeId}`, title: g.name || `Place ${g.placeId}`, hint: hint ?? L("Играть", "Play"), group: G.game, img: g.icon, icon: "games", words: String(g.placeId),
        run: () => play(String(g.placeId)) });
    };
    for (const g of games) addGame(g, anyOf(new Set(fs.flatMap((f) => f.games.map((x) => x.placeId))), g) ? L("В папке · играть", "In a folder · play") : undefined);
    for (const f of fs) for (const g of f.games) addGame(g, L(`В папке «${f.name}»`, `In "${f.name}"`));
    return out;
  }, [settings, history, friends, mode, account, L, go, update, switchMode, openPeople, openAvatar, fail, toast]);

  const query = norm(q);
  const isLink = /roblox\.com|^roblox:\/\/|^\d{5,}$/i.test(q.trim());
  const shown = useMemo(() => {
    if (!query) {
      // nothing typed: a few games, then the main actions and pages
      const g = items.filter((i) => i.id.startsWith("g:")).slice(0, 5);
      const a = items.filter((i) => ["a:play", "a:rejoin", "a:hop", "a:friends", "a:avatar"].includes(i.id));
      const p = items.filter((i) => i.id.startsWith("p:"));
      return [...g, ...a, ...p];
    }
    return items
      .map((it) => ({ it, s: score(query, it) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 40)
      .map((x) => x.it);
  }, [items, query]);

  const extra: Item[] = [];
  if (isLink) extra.push({ id: "x:link", title: L("Зайти по ссылке", "Join by link"), hint: q.trim(), group: L("Ссылка", "Link"), icon: "link", run: () => void api.launch(q.trim()).catch(fail) });
  else if (query.length >= 2 && mode !== "studio") extra.push({ id: "x:search", title: L(`Найти «${q.trim()}» в Roblox`, `Search Roblox for "${q.trim()}"`), group: L("Поиск", "Search"), icon: "search", run: () => { go("games"); showGame(null); searchGamesFor(q.trim()); } });
  const all = isLink ? [...extra, ...shown] : [...shown, ...extra];

  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    list.current?.querySelector(".pal__row--on")?.scrollIntoView({ block: "nearest" });
  }, [sel]);

  const run = (it: Item | undefined) => {
    if (!it) return;
    setOpen(false);
    sfx.tab();
    it.run();
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(all.length - 1, s + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); run(all[sel]); }
    else if (e.key === "Escape") { e.preventDefault(); setOpen(false); }
  };

  if (!pres.shown) return null;
  let lastGroup = "";
  return createPortal(
    <div className={`pal ${pres.leaving ? "pal--out" : ""}`} onMouseDown={(e) => e.target === e.currentTarget && setOpen(false)}>
      <div className="pal__box" role="dialog" aria-modal="true" aria-label={L("Быстрый поиск", "Quick search")}>
        <div className="pal__in">
          <Icon name="search" size={18} />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} spellCheck={false}
            placeholder={L("Игра, друг, настройка или действие…", "A game, friend, setting or action…")} />
          <kbd>Esc</kbd>
        </div>
        <div className="pal__list" ref={list}>
          {all.length === 0 && <p className="pal__empty muted">{L("Ничего не нашлось", "Nothing found")}</p>}
          {all.map((it, i) => {
            const head = it.group !== lastGroup ? (lastGroup = it.group) : null;
            return (
              <div key={it.id}>
                {head && <span className="pal__group">{head}</span>}
                <button className={`pal__row ${i === sel ? "pal__row--on" : ""}`} onMouseMove={() => i !== sel && setSel(i)} onClick={() => run(it)}>
                  <span className="pal__ic">{it.img ? <img src={it.img} alt="" /> : <Icon name={it.icon ?? "play"} size={16} />}</span>
                  <span className="pal__title ellipsis">{it.title}</span>
                  {it.hint && <span className="pal__hint muted ellipsis">{it.hint}</span>}
                  {i === sel && <span className="pal__enter"><Icon name="back" size={14} /></span>}
                </button>
              </div>
            );
          })}
        </div>
        <div className="pal__foot muted">
          <span><kbd>↑</kbd><kbd>↓</kbd> {L("выбрать", "move")}</span>
          <span><kbd>Enter</kbd> {L("сделать", "do it")}</span>
          <span><kbd>Ctrl</kbd><kbd>K</kbd> {L("открыть и закрыть", "open and close")}</span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
