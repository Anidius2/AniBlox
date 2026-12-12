import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open, save } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  bytes, studio, type BackupItem, type LocalFile, type PluginsView, type RojoState, type StudioEntry, type StudioPrefs, type StudioStatus, type Uploaded,
} from "../api";
import { Icon } from "../components/Icon";
import { GuideWindow } from "../components/GuideWindow";
import { useStore } from "../store";
import { ago, span } from "./StudioProjects";

/** Files dropped on the window while the page is open (Tauri gives real paths). */
function useFileDrop(onDrop: (paths: string[]) => void) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    let off: (() => void) | undefined;
    void getCurrentWebview()
      .onDragDropEvent((e) => {
        if (e.payload.type === "over" || e.payload.type === "enter") setOver(true);
        else if (e.payload.type === "leave") setOver(false);
        else if (e.payload.type === "drop") {
          setOver(false);
          if (e.payload.paths.length) onDrop(e.payload.paths);
        }
      })
      .then((f) => { off = f; })
      .catch(() => {});
    return () => off?.();
  }, [onDrop]);
  return over;
}

// ───────────────────────────── plugins ─────────────────────────────

export function Plugins() {
  const { L, lang, fail, toast, confirm, openMenu } = useStore();
  const [view, setView] = useState<PluginsView | null>(null);
  const [naming, setNaming] = useState<string | null>(null);

  useEffect(() => { void studio.plugins().then(setView).catch(fail); }, [fail]);

  const studioOpen = async () => (await studio.status().catch(() => null))?.running;
  const changed = async (v: PluginsView) => {
    setView(v);
    if (await studioOpen()) toast(L("Studio подхватит это при следующем запуске", "Studio picks this up on its next start"));
  };
  const add = useCallback((paths: string[]) => void studio.pluginAdd(paths).then((v) => { setView(v); toast(L("Плагины добавлены", "Plugins added"), "ok"); }).catch(fail), [fail, toast, L]);
  const over = useFileDrop(add);
  const pick = async () => {
    const p = await open({ multiple: true, filters: [{ name: "Studio plugin", extensions: ["rbxm", "rbxmx", "lua", "luau"] }] });
    if (Array.isArray(p) && p.length) add(p);
    else if (typeof p === "string") add([p]);
  };

  if (!view) return <div className="page" />;
  const on = view.list.filter((p) => p.on).map((p) => p.name).sort().join("|");
  const profiles = Object.keys(view.profiles);
  const matches = (name: string) => [...(view.profiles[name] ?? [])].sort().join("|") === on;

  return (
    <div className={`page ${over ? "page--drop" : ""}`}>
      <div className="headline headline--row">
        <h1>{L("Плагины", "Plugins")}</h1>
        <div className="row">
          <button className="btn btn--ghost" onClick={() => void studio.openFolder("plugins").catch(fail)}><Icon name="folder" size={15} /> {L("Папка", "Folder")}</button>
          <button className="btn" onClick={() => void pick().catch(fail)}><Icon name="plus" size={15} /> {L("Добавить", "Add")}</button>
        </div>
      </div>

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="flags" size={17} /> {L("Профили", "Profiles")}</h2>
        </div>
        <div className="row wrap">
          {profiles.map((name) => (
            <button key={name} className={`pchip ${view.active === name && matches(name) ? "pchip--on" : ""}`}
              onClick={() => void studio.profileApply(name).then(changed).catch(fail)}
              onContextMenu={(e) => openMenu(e, [
                { label: L("Перезаписать текущими", "Overwrite with current"), icon: "refresh", onClick: () => void studio.profileSave(name).then(setView).catch(fail) },
                { label: L("Удалить профиль", "Delete profile"), icon: "trash", danger: true, onClick: async () => {
                  if (await confirm(L(`Удалить профиль «${name}»? Плагины останутся.`, `Delete the “${name}” profile? The plugins stay.`))) void studio.profileDelete(name).then(setView).catch(fail);
                } },
              ])}>
              {name} <span className="pchip__games">{view.profiles[name]?.length ?? 0}</span>
            </button>
          ))}
          {naming === null ? (
            <button className="pchip pchip--add" onClick={() => setNaming("")}><Icon name="plus" size={13} /> {L("Сохранить текущие", "Save current")}</button>
          ) : (
            <form className="row" onSubmit={(e) => { e.preventDefault(); void studio.profileSave(naming).then((v) => { setView(v); setNaming(null); }).catch(fail); }}>
              <input className="input input--sm" autoFocus value={naming} maxLength={32} placeholder={L("Например, «Скриптинг»", "e.g. “Scripting”")}
                onChange={(e) => setNaming(e.target.value)} onKeyDown={(e) => e.key === "Escape" && setNaming(null)} />
              <button className="btn" type="submit" disabled={!naming.trim()}>{L("Сохранить", "Save")}</button>
            </form>
          )}
        </div>
      </section>

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="plug" size={17} /> {L("Локальные плагины", "Local plugins")} <span className="muted">· {view.list.length}</span></h2>
        </div>
        {view.list.length === 0 ? (
          <div className="empty-row"><Icon name="upload" size={18} /> {L("Перетащи сюда .rbxm или .lua", "Drop .rbxm or .lua files here")}</div>
        ) : (
          <div className="hist">
            {view.list.map((p) => (
              <div key={p.name} className={`hrow ${p.on ? "" : "hrow--off"}`} onContextMenu={(e) => openMenu(e, [
                { label: L("Удалить плагин", "Delete plugin"), icon: "trash", danger: true, onClick: async () => {
                  if (await confirm(L(`Удалить «${p.name}» с компьютера?`, `Delete “${p.name}” from this PC?`))) void studio.pluginRemove(p.name).then(changed).catch(fail);
                } },
              ])}>
                <div className="hrow__art hrow__art--icon"><Icon name="plug" size={19} /></div>
                <div className="hrow__main">
                  <span className="strong ellipsis">{p.name.replace(/\.(rbxmx?|luau?)$/i, "")}</span>
                  <span className="muted small">{p.name.split(".").pop()?.toUpperCase()} · {bytes(p.size, lang)}</span>
                </div>
                <button role="switch" aria-checked={p.on} aria-label={p.name} className={`toggle ${p.on ? "toggle--on" : ""}`}
                  onClick={() => void studio.pluginSet(p.name, !p.on).then(changed).catch(fail)}>
                  <span className="toggle__knob" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ───────────────────────────── safety: auto-saves and backups ─────────────────────────────

const EVERY = [5, 10, 30, 60];
const KEEP = [10, 20, 50];

export function Safety() {
  const { L, lang, fail, toast, confirm } = useStore();
  const ru = lang === "ru";
  const [autos, setAutos] = useState<LocalFile[] | null>(null);
  const [files, setFiles] = useState<LocalFile[]>([]);
  const [prefs, setPrefs] = useState<StudioPrefs | null>(null);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [backups, setBackups] = useState<BackupItem[]>([]);

  const load = useCallback(() => {
    void studio.autosaves().then(setAutos).catch(() => setAutos([]));
    void studio.files().then((f) => setFiles(f.filter((x) => x.pinned))).catch(() => {});
    void studio.prefs().then(setPrefs).catch(() => {});
  }, []);
  useEffect(load, [load]);
  useEffect(() => { if (openFile) void studio.backups(openFile).then(setBackups).catch(fail); }, [openFile, fail]);

  const rescue = async (f: LocalFile) => {
    const to = await save({ defaultPath: f.name.replace(/_AutoRecovery_\d+/i, ""), filters: [{ name: "Roblox place", extensions: ["rbxl", "rbxlx"] }] });
    if (!to) return;
    await studio.saveCopy(f.path, to);
    await studio.pin(to, true);
    toast(L("Сохранено и закреплено", "Saved and pinned"), "ok");
    load();
  };
  const setBackup = (patch: Partial<StudioPrefs["backup"]>) => prefs && void studio.setPrefs({ backup: { ...prefs.backup, ...patch } }).then(setPrefs).catch(fail);
  const restore = async (path: string, b: BackupItem) => {
    const when = new Date(b.at * 1000).toLocaleString(ru ? "ru-RU" : "en-GB");
    if (!(await confirm(L(`Вернуть копию от ${when}? Закрой файл в Studio. Текущая версия сначала сохранится в копии.`, `Restore the copy from ${when}? Close the file in Studio first. The current version is backed up before that.`)))) return;
    setBackups(await studio.restore(path, b.file));
    toast(L("Копия возвращена", "Copy restored"), "ok");
    load();
  };

  return (
    <div className="page">
      <div className="headline"><h1>{L("Защита работы", "Safety")}</h1></div>

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="history" size={17} /> {L("Автосохранения Studio", "Studio auto-saves")}</h2>
          <button className="linkbtn" onClick={() => void studio.openFolder("autosaves").catch(fail)}>{L("Папка", "Folder")}</button>
        </div>
        {autos === null ? null : autos.length === 0 ? (
          <div className="empty">{L("Автосохранений нет — значит, ничего не терялось", "No auto-saves — nothing was lost")}</div>
        ) : (
          <div className="hist">
            {autos.slice(0, 10).map((f) => (
              <div key={f.path} className="hrow">
                <div className="hrow__art hrow__art--icon"><Icon name="file" size={20} /></div>
                <div className="hrow__main">
                  <span className="strong ellipsis">{f.name}</span>
                  <span className="muted small">{ago(f.modified, ru)} · {bytes(f.size, lang)}</span>
                </div>
                <button className="btn btn--ghost" onClick={() => void rescue(f).catch(fail)}><Icon name="file" size={14} /> {L("Сохранить как…", "Save as…")}</button>
                <button className="btn" onClick={() => void studio.open({ path: f.path }).catch(fail)}><Icon name="box" size={14} /> {L("Открыть", "Open")}</button>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="shield" size={17} /> {L("Резервные копии", "Backups")}</h2>
          {prefs && (
            <button role="switch" aria-checked={prefs.backup.enabled} aria-label={L("Резервные копии", "Backups")} className={`toggle ${prefs.backup.enabled ? "toggle--on" : ""}`}
              onClick={() => setBackup({ enabled: !prefs.backup.enabled })}><span className="toggle__knob" /></button>
          )}
        </div>
        {prefs?.backup.enabled && (
          <div className="row wrap gap-l">
            <div className="row">
              <span className="muted small">{L("Не чаще, чем раз в", "At most every")}</span>
              <div className="seg">
                {EVERY.map((m) => <button key={m} className={`seg__btn ${prefs.backup.everyMin === m ? "seg__btn--on" : ""}`} onClick={() => setBackup({ everyMin: m })}>{m} {L("мин", "min")}</button>)}
              </div>
            </div>
            <div className="row">
              <span className="muted small">{L("Хранить", "Keep")}</span>
              <div className="seg">
                {KEEP.map((n) => <button key={n} className={`seg__btn ${prefs.backup.keep === n ? "seg__btn--on" : ""}`} onClick={() => setBackup({ keep: n })}>{n}</button>)}
              </div>
            </div>
          </div>
        )}
        {files.length === 0 ? (
          <div className="empty">{L("Закреплённые на вкладке «Проекты» файлы копируются сами", "Files pinned on the Projects tab are backed up automatically")}</div>
        ) : (
          <div className="hist">
            {files.map((f) => (
              <div key={f.path} className="bk">
                <div className="hrow hrow--click" role="button" tabIndex={0} onClick={() => setOpenFile(openFile === f.path ? null : f.path)}>
                  <div className="hrow__art hrow__art--icon"><Icon name="file" size={20} /></div>
                  <div className="hrow__main">
                    <span className="strong ellipsis">{f.name}</span>
                    <span className="muted small">{L("копий", "backups")}: {f.backups}{f.exists ? ` · ${L("изменён", "changed")} ${ago(f.modified, ru)}` : ` · ${L("файл не найден", "file not found")}`}</span>
                  </div>
                  <button className="btn btn--ghost" disabled={!f.exists} onClick={(e) => {
                    e.stopPropagation();
                    void studio.backupNow(f.path).then((b) => { if (openFile === f.path) setBackups(b); toast(L("Копия сделана", "Backup made"), "ok"); load(); }).catch(fail);
                  }}><Icon name="copy" size={14} /> {L("Копия сейчас", "Back up now")}</button>
                  <span className={`chev ${openFile === f.path ? "chev--open" : ""}`}><Icon name="back" size={14} /></span>
                </div>
                {openFile === f.path && (
                  <div className="bk__list">
                    {backups.length === 0 ? <div className="muted small">{L("Копий пока нет", "No backups yet")}</div> : backups.map((b) => (
                      <div key={b.file} className="bk__row">
                        <Icon name="clock" size={13} />
                        <span className="grow">{new Date(b.at * 1000).toLocaleString(ru ? "ru-RU" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
                        <span className="muted small">{bytes(b.size, lang)}</span>
                        <button className="linkbtn" onClick={() => void restore(f.path, b).catch(fail)}>{L("Вернуть", "Restore")}</button>
                      </div>
                    ))}
                    <button className="linkbtn" onClick={() => void studio.openFolder("backups", f.path).catch(fail)}>{L("Открыть папку с копиями", "Open the backups folder")}</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ───────────────────────────── tools: assets and Rojo ─────────────────────────────

const KEYS_PAGE = "https://create.roblox.com/dashboard/credentials";

/** Step by step: creating an Open Cloud key that can upload assets (Creator Hub is in English). */
function KeyGuide() {
  const { L, fail } = useStore();
  const steps: Array<[string, string]> = [
    [L("Открой страницу API-ключей в Creator Hub", "Open the API Keys page in Creator Hub"), ""],
    [L("Нажми", "Click") + " «Create API Key»", ""],
    ["Name", L("любое, например «AniBlox»", "anything, e.g. “AniBlox”")],
    ["Access Permissions", L("в «Select API System» выбери «Assets», затем в операциях отметь Read и Write. Если просит выбрать игру — выключи «Restrict by Experience»", "in “Select API System” pick “Assets”, then tick Read and Write in its operations. If it asks for a game, turn off “Restrict by Experience”")],
    ["Security", L("«Restrict IP addresses» не включай. Если поле IP обязательно — впиши 0.0.0.0/0", "leave “Restrict IP addresses” off. If the IP field is required, enter 0.0.0.0/0")],
    ["Expiration", L("по желанию, можно без срока", "optional, can be left empty")],
    [L("Нажми", "Click") + " «Save & Generate Key»", L("и сразу скопируй появившийся ключ", "and copy the key it shows right away")],
  ];
  return (
    <div className="kguide">
      <ol className="kguide__steps">
        {steps.map(([head, text], i) => (
          <li key={i} style={{ ["--i" as string]: i }}>
            <span className="kguide__num">{i + 1}</span>
            <span><span className="strong">{head}</span>{text && <span className="muted"> — {text}</span>}</span>
            {i === 0 && <button className="btn btn--ghost kguide__open" onClick={() => void openUrl(KEYS_PAGE).catch(fail)}>{L("Открыть", "Open")} ↗</button>}
          </li>
        ))}
        <li style={{ ["--i" as string]: steps.length }}>
          <span className="kguide__num">{steps.length + 1}</span>
          <span className="strong">{L("Вставь ключ ниже и нажми «Сохранить»", "Paste the key below and click Save")}</span>
        </li>
      </ol>
      <span className="muted small">{L("Для загрузки в группу у твоего аккаунта должны быть права на ассеты этой группы.", "To upload to a group, your account needs asset permissions in that group.")}</span>
    </div>
  );
}

const ASSET_EXT = ["png", "jpg", "jpeg", "bmp", "tga", "mp3", "ogg", "wav", "flac", "fbx", "gltf", "glb", "rbxm", "rbxmx", "mp4", "mov"];

export function Tools() {
  const { L, fail, toast, account } = useStore();
  const [prefs, setPrefs] = useState<StudioPrefs | null>(null);
  const [key, setKey] = useState("");
  const [groups, setGroups] = useState<Array<[number, string]>>([]);
  const [busy, setBusy] = useState<string[]>([]);
  const [done, setDone] = useState<Uploaded[]>([]);
  const [rojo, setRojo] = useState<RojoState | null>(null);
  const [keyGuide, setKeyGuide] = useState(false);

  useEffect(() => {
    void studio.prefs().then(setPrefs).catch(() => {});
    void studio.rojo().then(setRojo).catch(() => {});
  }, []);
  useEffect(() => { if (account) void studio.groups().then(setGroups).catch(() => {}); }, [account]);

  const upload = useCallback((paths: string[]) => {
    if (!prefs?.hasKey) { toast(L("Сначала добавь ключ Open Cloud", "Add an Open Cloud key first"), "error"); return; }
    for (const path of paths) {
      const name = path.split(/[\\/]/).pop() ?? path;
      setBusy((b) => [...b, name]);
      studio.upload(path)
        .then((u) => { setDone((d) => [u, ...d].slice(0, 20)); toast(L(`Загружено, ID скопирован: ${u.assetId}`, `Uploaded, ID copied: ${u.assetId}`), "ok"); })
        .catch(fail)
        .finally(() => setBusy((b) => b.filter((x) => x !== name)));
    }
  }, [prefs, fail, toast, L]);
  const over = useFileDrop(upload);
  const pick = async () => {
    const p = await open({ multiple: true, filters: [{ name: "Asset", extensions: ASSET_EXT }] });
    if (Array.isArray(p)) upload(p);
    else if (typeof p === "string") upload([p]);
  };
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); toast(L("Скопировано", "Copied"), "ok"); } catch (e) { fail(e); }
  };
  const startRojo = async (folder?: string) => {
    const dir = folder ?? (await open({ directory: true, multiple: false }));
    if (typeof dir === "string") setRojo(await studio.rojoStart(dir));
  };

  return (
    <div className={`page ${over ? "page--drop" : ""}`}>
      <div className="headline"><h1>{L("Инструменты", "Tools")}</h1></div>
      <GuideWindow open={keyGuide && !!prefs && !prefs.hasKey} onClose={() => setKeyGuide(false)} title={L("Ключ для загрузки ассетов", "Asset upload key")} icon="upload">
        <KeyGuide />
        <form className="row" onSubmit={(e) => { e.preventDefault(); void studio.setKey(key).then((p) => { setPrefs(p); setKey(""); setKeyGuide(false); }).catch(fail); }}>
          <input className="input grow" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={L("Вставь сюда скопированный ключ", "Paste the copied key here")} spellCheck={false} autoComplete="off" autoFocus />
          <button className="btn" type="submit" disabled={!key.trim()}>{L("Сохранить", "Save")}</button>
        </form>
        <span className="muted small"><Icon name="shield" size={12} /> {L("Ключ хранится зашифрованным на этом компьютере и отправляется только в Roblox.", "The key is stored encrypted on this PC and is only sent to Roblox.")}</span>
      </GuideWindow>

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="upload" size={17} /> {L("Загрузка ассетов", "Asset upload")}</h2>
          {prefs?.hasKey && <button className="linkbtn" onClick={() => void studio.setKey("").then(setPrefs).catch(fail)}>{L("Сменить ключ", "Change key")}</button>}
        </div>
        {prefs && !prefs.hasKey ? (
          <div className="keybox">
            <p className="muted small">{L("Для загрузки нужен ключ Open Cloud из Creator Hub.", "Uploading needs an Open Cloud key from Creator Hub.")}</p>
            <button className="btn hk__start" onClick={() => setKeyGuide(true)}><Icon name="plus" size={15} /> {L("Добавить ключ", "Add a key")}</button>
          </div>
        ) : prefs ? (
          <>
            <div className="row wrap">
              <span className="muted small">{L("Куда:", "Upload to:")}</span>
              <div className="seg">
                <button className={`seg__btn ${prefs.uploadGroup === 0 ? "seg__btn--on" : ""}`} onClick={() => void studio.setPrefs({ uploadGroup: 0 }).then(setPrefs).catch(fail)}>{L("Мой аккаунт", "My account")}</button>
                {groups.map(([id, name]) => (
                  <button key={id} className={`seg__btn ${prefs.uploadGroup === id ? "seg__btn--on" : ""}`} onClick={() => void studio.setPrefs({ uploadGroup: id }).then(setPrefs).catch(fail)}>{name}</button>
                ))}
              </div>
            </div>
            <button className={`dropzone ${over ? "dropzone--over" : ""}`} onClick={() => void pick().catch(fail)}>
              <Icon name="upload" size={26} />
              <span className="strong">{busy.length ? L(`Загружаю: ${busy.join(", ")}`, `Uploading: ${busy.join(", ")}`) : L("Перетащи файлы сюда или нажми", "Drop files here or click")}</span>
              <span className="muted small">PNG, JPG · MP3, OGG, WAV · FBX, GLB, RBXM · MP4 — {L("до 20 МБ", "up to 20 MB")}</span>
            </button>
            {done.length > 0 && (
              <div className="hist">
                {done.map((u) => (
                  <div key={u.assetId} className="hrow">
                    <div className="hrow__art hrow__art--icon"><Icon name={u.kind === "Audio" ? "sound" : u.kind === "Image" ? "file" : "box"} size={19} /></div>
                    <div className="hrow__main">
                      <span className="strong ellipsis">{u.name}</span>
                      <span className="muted small">{u.kind} · rbxassetid://{u.assetId}</span>
                    </div>
                    <button className="icon-btn" title={L("Скопировать ID", "Copy ID")} onClick={() => void copy(`rbxassetid://${u.assetId}`)}><Icon name="copy" size={15} /></button>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : null}
      </section>

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="code" size={17} /> Rojo</h2>
          {rojo?.running && <span className="pill"><span className="live-dot" /> {L("порт", "port")} {rojo.port}</span>}
        </div>
        {!rojo ? null : !rojo.found ? (
          <div className="row wrap">
            <span className="muted">{L("Rojo не установлен.", "Rojo isn't installed.")}</span>
            <button className="linkbtn" onClick={() => void openUrl("https://rojo.space/docs/v7/getting-started/installation/").catch(fail)}>{L("Как установить", "How to install")} ↗</button>
          </div>
        ) : rojo.running ? (
          <div className="hrow">
            <div className="hrow__art hrow__art--icon"><Icon name="code" size={19} /></div>
            <div className="hrow__main">
              <span className="strong ellipsis">{rojo.folder.split(/[\\/]/).pop()}</span>
              <span className="muted small ellipsis">{rojo.folder}</span>
            </div>
            <button className="btn btn--ghost" onClick={() => void studio.rojoStop().then(setRojo).catch(fail)}>{L("Остановить", "Stop")}</button>
          </div>
        ) : (
          <div className="row wrap">
            <button className="btn" onClick={() => void startRojo().catch(fail)}><Icon name="folder" size={15} /> {L("Запустить для папки…", "Serve a folder…")}</button>
            {rojo.folders.map((f) => (
              <button key={f} className="chipbtn" title={f} onClick={() => void startRojo(f).catch(fail)}><Icon name="play" size={12} /> {f.split(/[\\/]/).pop()}</button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

// ───────────────────────────── activity ─────────────────────────────

export function StudioActivity() {
  const { L, lang, fail, confirm, settings } = useStore();
  const ru = lang === "ru";
  const [st, setSt] = useState<StudioStatus | null>(null);
  const [history, setHistory] = useState<StudioEntry[]>([]);
  const [prefs, setPrefs] = useState<StudioPrefs | null>(null);
  const [now, setNow] = useState(Date.now() / 1000);

  const loadHistory = useCallback(() => void studio.history().then(setHistory).catch(() => {}), []);
  useEffect(() => {
    void studio.status().then(setSt).catch(() => {});
    void studio.prefs().then(setPrefs).catch(() => {});
    loadHistory();
    const a = listen<StudioStatus>("studio", (e) => setSt(e.payload));
    const h = listen("studio:history", () => loadHistory());
    const timer = setInterval(() => setNow(Date.now() / 1000), 20000);
    return () => { void a.then((f) => f()); void h.then((f) => f()); clearInterval(timer); };
  }, [loadHistory]);

  const day = 86400;
  const today = Math.floor(Date.now() / 1000 / day);
  const days = Array.from({ length: 7 }, (_, i) => today - 6 + i).map((d) => ({
    d, sec: history.filter((h) => Math.floor(h.start / day) === d).reduce((a, h) => a + Math.max(0, h.end - h.start), 0),
  }));
  const week = days.reduce((a, x) => a + x.sec, 0);
  const total = history.reduce((a, h) => a + Math.max(0, h.end - h.start), 0);
  const maxDay = Math.max(1, ...days.map((x) => x.sec));
  const byName = new Map<string, number>();
  for (const h of history) byName.set(h.name, (byName.get(h.name) ?? 0) + Math.max(0, h.end - h.start));
  const top = [...byName.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const maxTop = Math.max(1, top[0]?.[1] ?? 1);
  const dayName = (d: number) => new Date(d * day * 1000).toLocaleDateString(ru ? "ru-RU" : "en-GB", { weekday: "short" });
  const live = st?.session;
  const discordOn = !!settings?.discord.enabled;

  return (
    <div className="page">
      <div className="headline"><h1>{L("Активность", "Activity")}</h1></div>
      <div className="agrid">
        <section className={`now ${live ? "now--live" : ""}`}>
          {live ? (
            <>
              <div className="now__art now__art--studio"><Icon name="box" size={40} /></div>
              <div className="now__body">
                <span className="eyebrow">{L("Сейчас в Studio", "Now in Studio")}</span>
                <h2 className="ellipsis">{live.name || L("Стартовая страница", "Start page")}</h2>
                <div className="facts-row"><span className="pill"><Icon name="clock" size={13} /> {span(now - live.since, ru)}</span></div>
              </div>
            </>
          ) : (
            <div className="now__idle"><Icon name="box" size={28} /><span className="strong">{L("Studio сейчас закрыта", "Studio is closed")}</span></div>
          )}
        </section>
        <section className="tile discord">
          <div className="tile__head">
            <h2 className="tile__title"><Icon name="discord" size={17} /> Discord</h2>
            {prefs && (
              <button role="switch" aria-checked={prefs.discord && discordOn} aria-label="Discord" disabled={!discordOn} className={`toggle ${prefs.discord && discordOn ? "toggle--on" : ""}`}
                onClick={() => void studio.setPrefs({ discord: !prefs.discord }).then(setPrefs).catch(fail)}><span className="toggle__knob" /></button>
            )}
          </div>
          <span className="muted small">{discordOn ? L("«Разрабатывает: название проекта» и время в Studio", "“Developing <project>” and time in Studio") : L("Статус Discord выключен в игровом режиме", "Discord status is off in play mode")}</span>
        </section>
      </div>

      {history.length > 0 && (
        <section className="stats">
          <div className="tile stat">
            <span className="eyebrow">{L("Всего в Studio", "Total in Studio")}</span>
            <span className="stat__big">{span(total, ru)}</span>
            <span className="muted small">{L(`За неделю: ${span(week, ru)}`, `This week: ${span(week, ru)}`)}</span>
            <div className="week">
              {days.map((x) => (
                <div key={x.d} className="week__col" title={span(x.sec, ru)}>
                  <i style={{ height: `${Math.max(4, (x.sec / maxDay) * 100)}%`, opacity: x.sec ? 1 : 0.25 }} />
                  <span>{dayName(x.d)}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="tile stat">
            <span className="eyebrow">{L("Больше всего времени", "Most time")}</span>
            {top.map(([name, sec]) => (
              <div key={name} className="topg">
                <div className="topg__art topg__art--icon"><Icon name="box" size={16} /></div>
                <div className="topg__main">
                  <div className="row"><span className="strong ellipsis grow">{name}</span><span className="muted small">{span(sec, ru)}</span></div>
                  <span className="topg__bar"><i style={{ width: `${(sec / maxTop) * 100}%` }} /></span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <section className="tile">
        <div className="tile__head">
          <h2 className="tile__title"><Icon name="clock" size={17} /> {L("История", "History")} <span className="muted">· {history.length}</span></h2>
          {history.length > 0 && (
            <button className="linkbtn" onClick={async () => {
              if (!(await confirm(L("Очистить историю Studio?", "Clear the Studio history?")))) return;
              await studio.clearHistory().catch(fail);
              loadHistory();
            }}>{L("Очистить", "Clear")}</button>
          )}
        </div>
        {history.length === 0 ? (
          <p className="empty">{L("Пока пусто", "Empty for now")}</p>
        ) : (
          <div className="hist">
            {history.slice(0, 50).map((h, i) => (
              <div key={`${h.start}-${i}`} className="hrow">
                <div className="hrow__art hrow__art--icon"><Icon name="box" size={19} /></div>
                <div className="hrow__main">
                  <span className="strong ellipsis">{h.name}</span>
                  <span className="muted small">{new Date(h.start * 1000).toLocaleString(ru ? "ru-RU" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · {span(h.end - h.start, ru)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
