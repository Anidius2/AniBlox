import { useEffect, useMemo, useRef, useState } from "react";
import { api, type CatalogMod, type ModSettings } from "../api";
import { Icon } from "./Icon";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useStore } from "../store";

/** Mods from the AniBlox site: installed in one click, on or off per mod set, without a browser. */
export function ModCatalog({ m, set }: { m: ModSettings; set: (patch: Partial<ModSettings>) => void }) {
  const { L, fail, update, toast, openMenu, focusMod, setFocusMod } = useStore();
  const box = useRef<HTMLElement>(null);
  const [glow, setGlow] = useState<string | null>(null);
  const [list, setList] = useState<CatalogMod[] | null>(null);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [all, setAll] = useState(false);

  const load = () => {
    setError(false);
    api.modsCatalog().then(setList).catch(() => setError(true));
  };
  useEffect(load, []);

  // a mod opened from the site: everything shown, the card scrolled to and lit up
  useEffect(() => {
    if (!focusMod || !list) return;
    setFocusMod(null);
    if (!list.some((x) => x.id === focusMod)) {
      toast(L("Мода нет в каталоге", "The mod is not in the catalog"), "error");
      return;
    }
    setQuery("");
    setAll(true);
    setGlow(focusMod);
    requestAnimationFrame(() => requestAnimationFrame(() => {
      box.current?.querySelector(`[data-mod="${CSS.escape(focusMod)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    }));
    const t = setTimeout(() => setGlow(null), 2600);
    return () => clearTimeout(t);
  }, [focusMod, list, setFocusMod, toast, L]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = list ?? [];
    const hit = q ? all.filter((x) => `${x.name} ${x.nameRu} ${x.author} ${x.description} ${x.descriptionRu}`.toLowerCase().includes(q)) : all;
    // installed ones first, then the catalog's own order
    return [...hit].sort((a, b) => Number(b.installed) - Number(a.installed));
  }, [list, query]);

  const mark = (id: string, installed: boolean) => setList((l) => l?.map((x) => (x.id === id ? { ...x, installed } : x)) ?? l);

  const install = async (x: CatalogMod) => {
    if (busy) return;
    setBusy(x.id);
    try {
      await api.modsCatalogInstall(x);
      await update({}, { silent: true });
      mark(x.id, true);
      toast(L("Применится при следующем запуске Roblox", "Applies on the next Roblox launch"), "ok");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (x: CatalogMod) => {
    try {
      await api.modsCatalogRemove(x.id);
      await update({}, { silent: true });
      mark(x.id, false);
    } catch (e) {
      fail(e);
    }
  };

  const toggle = (x: CatalogMod) => {
    const on = m.catalog.includes(x.id);
    if (on) return set({ catalog: m.catalog.filter((id) => id !== x.id) });
    // one of a group at a time (one sky, one death sound)
    const rivals = x.group ? (list ?? []).filter((o) => o.group === x.group && o.id !== x.id).map((o) => o.id) : [];
    set({ catalog: [...m.catalog.filter((id) => !rivals.includes(id)), x.id] });
  };

  const menu = (e: React.MouseEvent, x: CatalogMod) => {
    const link = `https://aniblox.pages.dev/mods/#${encodeURIComponent(x.id)}`;
    openMenu(e, [
      { label: L("Скопировать ссылку на мод", "Copy the mod's link"), icon: "link", onClick: () => void navigator.clipboard.writeText(link).then(() => toast(L("Ссылка скопирована", "Link copied"), "ok")) },
      ...(x.installed ? [{ label: L("Удалить файлы мода", "Delete the mod's files"), icon: "trash", danger: true, onClick: () => void remove(x) }] : []),
    ]);
  };

  return (
    <section className="mod mod--wide" ref={box}>
      <div className="mod__icon"><Icon name="download" size={22} /></div>
      <div className="tile__head">
        <h2 className="mod__title">{L("Каталог модов", "Mod catalog")}</h2>
        <button className="linkbtn cat__site" onClick={() => void openUrl("https://aniblox.pages.dev/mods/").catch(() => {})}><Icon name="external" size={13} /> aniblox.pages.dev/mods</button>
        <span className="grow" />
        {list && list.length > 6 && (
          <input className="input cat__search" value={query} placeholder={L("Поиск", "Search")} onChange={(e) => setQuery(e.target.value)} />
        )}
      </div>
      <p className="muted small">{L("Включённые моды действуют в текущем наборе. Свои файлы из папки модов ложатся поверх модов каталога.", "Mods that are on apply to the current set. Your own files from the mods folder go over catalog mods.")}</p>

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
        <div className="cat">
          {(all || query ? shown : shown.slice(0, 8)).map((x, i) => {
            const on = x.installed && m.catalog.includes(x.id);
            const wide = open === x.id;
            const name = L(x.nameRu || x.name, x.name);
            const desc = L(x.descriptionRu || x.description, x.description);
            return (
              <article key={x.id} data-mod={x.id} className={`catc ${on ? "catc--on" : ""} ${glow === x.id ? "catc--glow" : ""}`} style={{ animationDelay: `${Math.min(i, 12) * 35}ms` }} onContextMenu={(e) => menu(e, x)}>
                <button className="catc__img" onClick={() => setOpen(wide ? null : x.id)} aria-label={name}>
                  {x.thumbnail ? <img src={x.thumbnail} alt="" loading="lazy" onError={(e) => (e.currentTarget.style.visibility = "hidden")} /> : <Icon name="mods" size={28} />}
                  {on && <span className="catc__on"><Icon name="check" size={13} /></span>}
                </button>
                <div className="catc__body">
                  <b className="catc__name" title={name}>{name}</b>
                  <span className="muted small catc__by" title={L(`Источник: ${x.source}`, `Source: ${x.source}`)}>{x.author || x.source}</span>
                  {desc && <p className={`small catc__desc ${wide ? "catc__desc--open" : ""}`} onClick={() => setOpen(wide ? null : x.id)}>{desc}</p>}
                </div>
                <div className="catc__act">
                  {x.installed ? (
                    <>
                      <button role="switch" aria-checked={on} aria-label={x.name} className={`toggle ${on ? "toggle--on" : ""}`} onClick={() => toggle(x)}>
                        <span className="toggle__knob" />
                      </button>
                      <span className="muted small">{on ? L("Включён", "On") : L("Выключен", "Off")}</span>
                    </>
                  ) : (
                    <button className="btn catc__get" disabled={busy !== null} onClick={() => void install(x)}>
                      {busy === x.id ? <span className="dots" /> : <><Icon name="download" size={15} /> {L("Установить", "Install")}</>}
                    </button>
                  )}
                </div>
              </article>
            );
          })}
          {shown.length === 0 && <p className="muted small">{L("Ничего не найдено", "Nothing found")}</p>}
        </div>
      )}
      {list && !query && shown.length > 8 && (
        <button className="linkbtn" onClick={() => setAll(!all)}>{all ? L("Свернуть", "Collapse") : L(`Показать все (${shown.length})`, `Show all (${shown.length})`)}</button>
      )}
    </section>
  );
}
