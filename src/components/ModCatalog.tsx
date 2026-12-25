import { useEffect, useMemo, useRef, useState } from "react";
import { api, type CatalogMod, type ModSettings } from "../api";
import { CatalogCard } from "./CatalogCard";
import { entries, entryOf, filtersFor, filterName, turnOn, type Entry, type Filter } from "../catalogModel";
import { GuideWindow } from "./GuideWindow";
import { readSet, setLink } from "../share";
import { sfx } from "../sfx";
import { Icon } from "./Icon";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useStore } from "../store";

/** Mods from the AniBlox site: installed in one click, on or off per mod set, without a browser. */
export function ModCatalog({ m, set }: { m: ModSettings; set: (patch: Partial<ModSettings>) => void }) {
  const { L, fail, update, toast, openMenu, focusMod, setFocusMod, sharedSet, setSharedSet, settings } = useStore();
  const ru = settings?.lang !== "en";
  const box = useRef<HTMLElement>(null);
  const [glow, setGlow] = useState<string | null>(null);
  const [list, setList] = useState<CatalogMod[] | null>(null);
  const [installed, setInstalled] = useState<string[]>([]);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");

  const load = () => {
    setError(false);
    api.modsCatalog().then((r) => { setList(r.mods); setInstalled(r.installed); }).catch(() => setError(true));
  };
  useEffect(load, []);

  // a mod opened from the site: everything shown, the card scrolled to and lit up
  useEffect(() => {
    if (!focusMod || !list) return;
    setFocusMod(null);
    const [id, part] = focusMod.split("#");
    if (!list.some((x) => x.id === id)) {
      toast(L("Мода нет в каталоге", "The mod is not in the catalog"), "error");
      return;
    }
    setQuery("");
    // a part of a pack shows under its kind's filter
    setFilter(part ? (part as Filter) : "all");
    setAll(true);
    setGlow(focusMod);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      box.current?.querySelector(`[data-mod="${CSS.escape(focusMod)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }));
    const t = setTimeout(() => setGlow(null), 2600);
    return () => clearTimeout(t);
  }, [focusMod, list, setFocusMod, toast, L]);

  const filters = useMemo(() => (list ? filtersFor(list) : []), [list]);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const mods = (list ?? []).filter((x) => !q || `${x.name} ${x.nameRu} ${x.author} ${x.description} ${x.descriptionRu}`.toLowerCase().includes(q));
    // installed ones first, then the catalog's own order
    return entries(mods, filter).sort((a, b) => Number(installed.includes(b.key)) - Number(installed.includes(a.key)));
  }, [list, query, filter, installed]);

  const install = async (e: Entry) => {
    if (busy) return;
    setBusy(e.key);
    try {
      const parts = e.partOf ? e.kinds : e.mod.allow ?? [];
      const next = await api.modsCatalogInstall(e.key, e.mod, parts);
      setInstalled((l) => (l.includes(e.key) ? l : [...l, e.key]));
      // only one sky, cursor… at a time; a slot pick would cover the new file
      set(turnOn(e.key, e.kinds, next, list ?? []));
      if (settings?.sounds) sfx.ok();
      toast(L("Применится при следующем запуске Roblox", "Applies on the next Roblox launch"), "ok");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  // a whole shared set: missing entries downloaded one by one, then all of them on, in the set's order
  const installAll = async (es: Entry[]) => {
    if (busy) return;
    setBusy("*");
    let st: ModSettings = m;
    try {
      for (const e of es) {
        if (installed.includes(e.key)) continue;
        setBusy(e.key);
        st = await api.modsCatalogInstall(e.key, e.mod, e.partOf ? e.kinds : e.mod.allow ?? []);
        setInstalled((l) => (l.includes(e.key) ? l : [...l, e.key]));
      }
      for (const e of es) st = { ...st, ...turnOn(e.key, e.kinds, st, list ?? []) };
      set({ catalog: st.catalog, cursor: st.cursor, shiftLock: st.shiftLock, deathSound: st.deathSound, font: st.font });
      if (settings?.sounds) sfx.ok();
      toast(L("Набор установлен. Применится при следующем запуске Roblox", "The set is installed. Applies on the next Roblox launch"), "ok");
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };

  // the current set's catalog mods that are on, as a link for the site and the launcher
  const share = async () => {
    const keys = m.catalog.filter((k) => installed.includes(k) && list?.some((x) => x.id === k.split("#")[0]));
    if (!keys.length) return toast(L("В наборе нет включённых модов из каталога", "No catalog mods are on in this set"), "error");
    const sets = await api.modSets().catch(() => null);
    const name = sets?.sets.find((x) => x.id === sets.active)?.name ?? "";
    try {
      await navigator.clipboard.writeText(setLink(name, keys));
      toast(L(`Ссылка на набор скопирована (${keys.length})`, `Set link copied (${keys.length})`), "ok");
    } catch (err) {
      fail(err);
    }
  };

  const shared = useMemo(() => (sharedSet ? readSet(sharedSet) : null), [sharedSet]);
  const sharedEntries = useMemo(() => (shared && list ? shared.m.map((k) => entryOf(k, list)).filter((x): x is Entry => !!x) : []), [shared, list]);
  useEffect(() => {
    if (sharedSet && !shared) {
      setSharedSet(null);
      toast(L("Ссылка на набор повреждена", "The set link is damaged"), "error");
    }
  }, [sharedSet, shared, setSharedSet, toast, L]);

  const remove = async (e: Entry) => {
    try {
      await api.modsCatalogRemove(e.key);
      await update({}, { silent: true });
      setInstalled((l) => l.filter((x) => x !== e.key));
    } catch (err) {
      fail(err);
    }
  };

  const toggle = (e: Entry) => {
    if (m.catalog.includes(e.key)) return set({ catalog: m.catalog.filter((id) => id !== e.key) });
    set(turnOn(e.key, e.kinds, m, list ?? []));
  };

  const menu = (ev: React.MouseEvent, e: Entry) => {
    const link = `https://aniblox.pages.dev/mods/#${encodeURIComponent(e.key)}`;
    openMenu(ev, [
      { label: L("Скопировать ссылку на мод", "Copy the mod's link"), icon: "link", onClick: () => void navigator.clipboard.writeText(link).then(() => toast(L("Ссылка скопирована", "Link copied"), "ok")) },
      ...(installed.includes(e.key) ? [{ label: L("Удалить файлы мода", "Delete the mod's files"), icon: "trash", danger: true, onClick: () => void remove(e) }] : []),
    ]);
  };

  return (
    <section className="mod mod--wide" ref={box}>
      <div className="mod__icon"><Icon name="download" size={22} /></div>
      <div className="tile__head">
        <h2 className="mod__title">{L("Каталог модов", "Mod catalog")}</h2>
        <button className="linkbtn cat__site" onClick={() => void openUrl("https://aniblox.pages.dev/mods/").catch(() => {})}><Icon name="external" size={13} /> aniblox.pages.dev/mods</button>
        <span className="grow" />
        {list && installed.length > 0 && (
          <button className="btn btn--ghost btn--small" onClick={() => void share()} title={L("Ссылка на включённые моды каталога этого набора", "A link to this set's catalog mods that are on")}><Icon name="link" size={14} /> {L("Поделиться набором", "Share set")}</button>
        )}
        {list && list.length > 6 && (
          <input className="input cat__search" value={query} placeholder={L("Поиск", "Search")} onChange={(e) => setQuery(e.target.value)} />
        )}
      </div>
      <p className="muted small">{L("Включённые моды действуют в текущем наборе. Свои файлы из папки модов ложатся поверх модов каталога.", "Mods that are on apply to the current set. Your own files from the mods folder go over catalog mods.")}</p>
      {filters.length > 2 && (
        <div className="cat__filters" role="tablist">
          {filters.map((f, i) => (
            <button key={f} role="tab" aria-selected={filter === f} style={{ ["--i" as string]: i }} className={`cat__f ${filter === f ? "cat__f--on" : ""}`} onClick={() => { setFilter(f); setAll(false); }}>{filterName(f, ru)}</button>
          ))}
        </div>
      )}

      {error && (
        <div className="row small">
          <span className="warn">{L("Каталог недоступен", "The catalog is unavailable")}</span>
          <button className="linkbtn" onClick={load}>{L("Повторить", "Retry")}</button>
        </div>
      )}
      {!list && !error && (
        <div className="cat">
          {[0, 1, 2, 3].map((i) => <div key={i} className="catc catc--ghost"><span className="catc__img" /><span className="shimmer" /></div>)}
        </div>
      )}
      {list && (
        <div className="cat" key={filter}>
          {(all || query ? shown : shown.slice(0, 8)).map((e, i) => {
            const has = installed.includes(e.key);
            const on = has && m.catalog.includes(e.key);
            return (
              <CatalogCard key={e.key} e={e} installed={has} on={on} glow={glow === e.key} open={open === e.key} onOpen={() => setOpen(open === e.key ? null : e.key)} onMenu={(ev) => menu(ev, e)} delay={Math.min(i, 12) * 35}>
                {has ? (
                  <>
                    <button role="switch" aria-checked={on} aria-label={e.mod.name} className={`toggle ${on ? "toggle--on" : ""}`} onClick={() => toggle(e)}>
                      <span className="toggle__knob" />
                    </button>
                    <span className="muted small">{on ? L("Включён", "On") : L("Выключен", "Off")}</span>
                  </>
                ) : (
                  <button className="btn catc__get" disabled={busy !== null} onClick={() => void install(e)}>
                    {busy === e.key ? <span className="dots" /> : <><Icon name="download" size={15} /> {L("Установить", "Install")}</>}
                  </button>
                )}
              </CatalogCard>
            );
          })}
          {shown.length === 0 && <p className="muted small">{L("Ничего не найдено", "Nothing found")}</p>}
        </div>
      )}
      {list && !query && shown.length > 8 && (
        <button className="linkbtn" onClick={() => setAll(!all)}>{all ? L("Свернуть", "Collapse") : L(`Показать все (${shown.length})`, `Show all (${shown.length})`)}</button>
      )}
      <GuideWindow open={!!shared} onClose={() => busy === null && setSharedSet(null)} icon="mods" title={shared?.n ? L(`Набор «${shared.n}»`, `Set “${shared.n}”`) : L("Набор модов", "Mod set")}>
        <p className="muted small">{list
          ? L(`Модов в наборе: ${sharedEntries.length}. Установленные отмечены галочкой.`, `Mods in the set: ${sharedEntries.length}. Installed ones are ticked.`)
          : L("Загрузка каталога…", "Loading the catalog…")}</p>
        {shared && list && sharedEntries.length < shared.m.length && (
          <p className="warn small">{L(`Нет в каталоге: ${shared.m.length - sharedEntries.length}`, `Not in the catalog: ${shared.m.length - sharedEntries.length}`)}</p>
        )}
        <div className="cat cat--set">
          {sharedEntries.map((e, i) => {
            const has = installed.includes(e.key);
            const on = has && m.catalog.includes(e.key);
            return (
              <CatalogCard key={e.key} e={e} installed={has} on={on} open={false} onOpen={() => {}} delay={Math.min(i, 12) * 35}>
                {has ? (
                  on ? <span className="muted small catc__state"><Icon name="check" size={14} /> {L("Включён", "On")}</span>
                    : <button className="btn btn--ghost catc__get" onClick={() => toggle(e)}>{L("Включить", "Turn on")}</button>
                ) : (
                  <button className="btn catc__get" disabled={busy !== null} onClick={() => void install(e)}>
                    {busy === e.key ? <span className="dots" /> : <><Icon name="download" size={15} /> {L("Установить", "Install")}</>}
                  </button>
                )}
              </CatalogCard>
            );
          })}
        </div>
        <div className="modal__btns">
          <button className="btn btn--ghost" disabled={busy !== null} onClick={() => setSharedSet(null)}>{L("Закрыть", "Close")}</button>
          <button className="btn" disabled={busy !== null || !sharedEntries.length || sharedEntries.every((e) => installed.includes(e.key) && m.catalog.includes(e.key))} onClick={() => void installAll(sharedEntries)}>
            {busy !== null ? <span className="dots" /> : <><Icon name="download" size={15} /> {L("Установить все", "Install all")}</>}
          </button>
        </div>
      </GuideWindow>
    </section>
  );
}
