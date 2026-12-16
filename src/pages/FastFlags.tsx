import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { api, type FlagStore, type FlagValue } from "../api";
import { Icon } from "../components/Icon";
import { useStore } from "../store";
import { GamePicker } from "../components/GamePicker";
import { ALLOWLIST, PRESETS, QUICK, applyOption, applyPreset, currentOption, parseFlagJson, type Flags } from "../flags";

type Naming = { mode: "new" | "copy" | "rename"; value: string } | null;

export function FastFlags() {
  const { t, L, fail, toast, lang, openMenu, remember } = useStore();
  const [picking, setPicking] = useState<string | null>(null);
  const [store, setStore] = useState<FlagStore | null>(null);
  const [naming, setNaming] = useState<Naming>(null);
  const [newName, setNewName] = useState("");
  const [newValue, setNewValue] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");

  useEffect(() => {
    api.flagsGet().then(setStore).catch(fail);
    const off = listen("fflags", () => void api.flagsGet().then(setStore).catch(() => {}));
    return () => void off.then((f) => f());
  }, [fail]);

  if (!store) return <div className="page" />;
  const flags: Flags = store.profiles[store.active] ?? {};

  const save = async (next: FlagStore) => {
    setStore(next);
    try {
      setStore(await api.flagsSave(next));
    } catch (e) {
      fail(e);
    }
  };
  const setFlags = (f: Flags) => void save({ ...store, profiles: { ...store.profiles, [store.active]: f } });

  const finishNaming = () => {
    if (!naming) return;
    const name = naming.value.trim();
    if (!name) return setNaming(null);
    if (store.profiles[name] && naming.mode !== "rename") return fail(L("Такой профиль уже есть", "That profile already exists"));
    const profiles = { ...store.profiles };
    if (naming.mode === "new") profiles[name] = {};
    if (naming.mode === "copy") profiles[name] = { ...flags };
    if (naming.mode === "rename") {
      if (name !== store.active && profiles[name]) return fail(L("Такой профиль уже есть", "That profile already exists"));
      delete profiles[store.active];
      profiles[name] = flags;
    }
    const old = store.active;
    const games = naming.mode === "rename" ? store.games.map((g) => (g.profile === old ? { ...g, profile: name } : g)) : store.games;
    void save({ active: name, profiles, games });
    setNaming(null);
  };

  const remove = async () => {
    if (Object.keys(store.profiles).length <= 1) return;
    // undoable, so no "are you sure"
    const before = store;
    const profiles = { ...store.profiles };
    delete profiles[store.active];
    const after = { active: Object.keys(profiles)[0], profiles, games: store.games.filter((g) => g.profile !== store.active) };
    void save(after);
    remember(L(`Профиль «${before.active}» удалён`, `Profile "${before.active}" deleted`), () => save(before), () => save(after));
  };

  const addFlag = () => {
    const name = newName.trim();
    if (!/^[A-Za-z0-9_]+$/.test(name)) return fail(L("Имя флага — латиница, цифры и _", "Flag names use letters, digits and _"));
    setFlags({ ...flags, [name]: newValue.trim() });
    setNewName("");
    setNewValue("");
  };

  const doImport = () => {
    try {
      const add = parseFlagJson(importText);
      setFlags({ ...flags, ...add });
      toast(t("flags.imported", { n: Object.keys(add).length }), "ok");
      setImportText("");
      setImportOpen(false);
    } catch {
      fail(t("flags.importBad"));
    }
  };

  const exportJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(flags, null, 2));
      toast(t("flags.copied"), "ok");
    } catch (e) {
      fail(e);
    }
  };

  const entries = Object.entries(flags).sort(([a], [b]) => a.localeCompare(b));

  return (
    <div className="page">
      <div className="headline">
        <h1>{t("flags.title")}</h1>
      </div>

      <section className="profilebar">
        {naming ? (
          <form className="row grow" onSubmit={(e) => { e.preventDefault(); finishNaming(); }}>
            <input className="input grow" autoFocus value={naming.value} placeholder={t("flags.namePrompt")} maxLength={40}
              onChange={(e) => setNaming({ ...naming, value: e.target.value })} onKeyDown={(e) => e.key === "Escape" && setNaming(null)} />
            <button className="btn">OK</button>
            <button type="button" className="btn btn--ghost" onClick={() => setNaming(null)}>{t("confirm.cancel")}</button>
          </form>
        ) : (
          <>
            <div className="profiles grow">
              {Object.keys(store.profiles).map((n) => (
                <button key={n} className={`pchip ${store.active === n ? "pchip--on" : ""}`} onClick={() => void save({ ...store, active: n })}
                  onContextMenu={(e) => openMenu(e, [{ label: L("Привязать к играм…", "Use for games…"), icon: "games", onClick: () => setPicking(n) }])}>
                  {n}
                  {store.games.some((g) => g.profile === n) && (
                    <span className="pchip__games" title={store.games.filter((g) => g.profile === n).map((g) => g.name).join(", ")}>
                      <Icon name="games" size={12} /> {store.games.filter((g) => g.profile === n).length}
                    </span>
                  )}
                </button>
              ))}
              <button className="pchip pchip--add" onClick={() => setNaming({ mode: "new", value: "" })}><Icon name="plus" size={14} /> {t("flags.new")}</button>
            </div>
            <div className="row">
              <button className="icon-btn" title={t("flags.copy")} aria-label={t("flags.copy")} onClick={() => setNaming({ mode: "copy", value: `${store.active} 2` })}><Icon name="copy" size={17} /></button>
              <button className="icon-btn" title={t("flags.rename")} aria-label={t("flags.rename")} onClick={() => setNaming({ mode: "rename", value: store.active })}><Icon name="pen" size={17} /></button>
              <button className="icon-btn icon-btn--danger" title={t("flags.delete")} aria-label={t("flags.delete")} disabled={Object.keys(store.profiles).length <= 1} onClick={() => void remove()}><Icon name="trash" size={17} /></button>
            </div>
          </>
        )}
      </section>

      <div className="fgrid">
        <section className="qgrid">
          {QUICK.map((q) => {
            const cur = currentOption(q, flags);
            return (
              <div key={q.id} className={`qtile ${cur !== "auto" ? "qtile--set" : ""}`}>
                <div className="qtile__head">
                  <span className="strong">{lang === "ru" ? q.ru : q.en}</span>
                  {cur === "custom" && <span className="chip">{t("flags.custom")}</span>}
                </div>
                <span className="muted small">{lang === "ru" ? q.hintRu : q.hintEn}</span>
                <div className="seg" role="radiogroup">
                  {q.options.map((o) => (
                    <button key={o.id} role="radio" aria-checked={cur === o.id} className={`seg__btn ${cur === o.id ? "seg__btn--on" : ""}`}
                      onClick={() => setFlags(applyOption(q, o.id, flags))}>
                      {lang === "ru" ? o.ru : o.en}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </section>

        <aside className="fside">
          <span className="eyebrow">{t("flags.presets")}</span>
          {PRESETS.map((p, i) => (
            <button key={p.id} className={`preset preset--${i}`} onClick={() => setFlags(applyPreset(p, flags))}>
              <span className="preset__name">{lang === "ru" ? p.ru : p.en}</span>
              <span className="small">{lang === "ru" ? p.descRu : p.descEn}</span>
            </button>
          ))}
          <div className="fside__tools">
            <button className="btn btn--ghost" onClick={() => setImportOpen((x) => !x)}>{t("flags.import")}</button>
            <button className="btn btn--ghost" disabled={!entries.length} onClick={() => void exportJson()}><Icon name="copy" size={16} /> {t("flags.export")}</button>
          </div>
        </aside>
      </div>

      {importOpen && (
        <section className="tile import">
          <textarea className="input mono" rows={6} value={importText} placeholder={t("flags.importPh")} onChange={(e) => setImportText(e.target.value)} spellCheck={false} />
          <button className="btn" disabled={!importText.trim()} onClick={doImport}>{t("flags.importDo")}</button>
        </section>
      )}

      <section className="tile">
        <h2 className="tile__title">{t("flags.all")} <span className="muted">· {entries.length}</span></h2>
        {entries.length === 0 ? (
          <p className="empty">{t("flags.empty")}</p>
        ) : (
          <div className="flags">
            {entries.map(([k, v]) => (
              <FlagRow key={k} name={k} value={v} allowed={ALLOWLIST.has(k)} t={t}
                onChange={(nv) => setFlags({ ...flags, [k]: nv })}
                onDelete={() => { const n = { ...flags }; delete n[k]; setFlags(n); }} />
            ))}
          </div>
        )}
        <form className="row flags__add" onSubmit={(e) => { e.preventDefault(); addFlag(); }}>
          <input className="input mono grow" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t("flags.name")} spellCheck={false} />
          <input className="input mono flags__value" value={newValue} onChange={(e) => setNewValue(e.target.value)} placeholder={t("flags.value")} spellCheck={false} />
          <button className="btn" disabled={!newName.trim()}><Icon name="plus" size={16} /> {t("flags.add")}</button>
        </form>
        {newName.trim() && (
          <p className={`small ${ALLOWLIST.has(newName.trim()) ? "ok" : "warn"}`}>
            {ALLOWLIST.has(newName.trim()) ? `✓ ${t("flags.allowed")}` : `⚠ ${t("flags.unknown")}`}
          </p>
        )}
      </section>
      {picking && (
        <GamePicker profile={picking} games={store.games} onClose={() => setPicking(null)}
          onSave={(games) => { void save({ ...store, games }); setPicking(null); }} />
      )}
    </div>
  );
}

function FlagRow({ name, value, allowed, t, onChange, onDelete }: {
  name: string; value: FlagValue; allowed: boolean; t: ReturnType<typeof useStore>["t"];
  onChange: (v: string) => void; onDelete: () => void;
}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <div className={`flag ${allowed ? "" : "flag--unknown"}`}>
      <span className={`flag__dot ${allowed ? "flag__dot--ok" : ""}`} title={allowed ? t("flags.allowed") : t("flags.unknown")} />
      <span className="flag__name mono ellipsis" title={name}>{name}</span>
      <input className="input mono flags__value" value={draft} onChange={(e) => setDraft(e.target.value)}
        onBlur={() => draft !== String(value) && onChange(draft)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} spellCheck={false} />
      <button className="icon-btn icon-btn--danger" aria-label={t("flags.delete")} title={t("flags.delete")} onClick={onDelete}><Icon name="trash" size={16} /></button>
    </div>
  );
}
