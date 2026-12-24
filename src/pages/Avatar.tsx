import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, type InvItem, type Look, type SavedLook, type Wardrobe, type Worn } from "../api";
import { ColorPick } from "../components/ColorPick";
import { Icon } from "../components/Icon";
import { useStore } from "../store";
import { usePresence } from "../presence";
import { sfx } from "../sfx";
import { outfitLink, readOutfit } from "../share";
import { useWishes, toggleWish, isWished, priceText, bestPrice, setWishes, restoreWish } from "../wishlist";
import type { CatItem, Wish } from "../api";

/** Asset types: id → label. "multi" ones stack (hats, layered clothing), the rest take one slot. */
const CATS: { id: number; ru: string; en: string; multi?: boolean; rnd?: boolean }[] = [
  { id: 8, ru: "Шапки", en: "Hats", multi: true, rnd: true },
  { id: 41, ru: "Волосы", en: "Hair", multi: true, rnd: true },
  { id: 42, ru: "На лицо", en: "Face acc.", multi: true, rnd: true },
  { id: 43, ru: "Шея", en: "Neck", multi: true },
  { id: 44, ru: "Плечи", en: "Shoulder", multi: true },
  { id: 45, ru: "Спереди", en: "Front", multi: true },
  { id: 46, ru: "Спина", en: "Back", multi: true, rnd: true },
  { id: 47, ru: "Пояс", en: "Waist", multi: true },
  { id: 11, ru: "Рубашки", en: "Shirts", rnd: true },
  { id: 12, ru: "Штаны", en: "Pants", rnd: true },
  { id: 2, ru: "Футболки", en: "T-shirts" },
  { id: 67, ru: "Куртки 3D", en: "Jackets", multi: true },
  { id: 68, ru: "Свитеры 3D", en: "Sweaters", multi: true },
  { id: 65, ru: "Рубашки 3D", en: "3D shirts", multi: true },
  { id: 64, ru: "Футболки 3D", en: "3D T-shirts", multi: true },
  { id: 66, ru: "Штаны 3D", en: "3D pants", multi: true },
  { id: 69, ru: "Шорты 3D", en: "Shorts", multi: true },
  { id: 72, ru: "Платья 3D", en: "Dresses", multi: true },
  { id: 70, ru: "Обувь", en: "Shoes", multi: true },
  { id: 18, ru: "Лица", en: "Faces", rnd: true },
  { id: 17, ru: "Головы", en: "Heads" },
  { id: 51, ru: "Стойка", en: "Idle" },
  { id: 55, ru: "Ходьба", en: "Walk" },
  { id: 53, ru: "Бег", en: "Run" },
  { id: 52, ru: "Прыжок", en: "Jump" },
  { id: 50, ru: "Падение", en: "Fall" },
  { id: 48, ru: "Лазанье", en: "Climb" },
  { id: 54, ru: "Плавание", en: "Swim" },
];

/** Categories grouped, so the row stays short: a group opens its own sub-row. */
const GROUPS: { key: string; ru: string; en: string; icon: string; cats: number[] }[] = [
  { key: "acc", ru: "Аксессуары", en: "Accessories", icon: "star", cats: [8, 42, 43, 44, 45, 46, 47] },
  { key: "clothes", ru: "Одежда", en: "Clothing", icon: "user", cats: [11, 12, 2, 67, 68, 65, 64, 66, 69, 72, 70] },
  { key: "head", ru: "Голова", en: "Head", icon: "smile", cats: [41, 18, 17] },
  { key: "anim", ru: "Анимации", en: "Animations", icon: "activity", cats: [51, 55, 53, 52, 50, 48, 54] },
];
const MULTI = new Set(CATS.filter((c) => c.multi).map((c) => c.id).concat([71]));

const PARTS: { key: string; ru: string; en: string }[] = [
  { key: "headColor3", ru: "Голова", en: "Head" },
  { key: "torsoColor3", ru: "Торс", en: "Torso" },
  { key: "leftArmColor3", ru: "Левая рука", en: "Left arm" },
  { key: "rightArmColor3", ru: "Правая рука", en: "Right arm" },
  { key: "leftLegColor3", ru: "Левая нога", en: "Left leg" },
  { key: "rightLegColor3", ru: "Правая нога", en: "Right leg" },
];
const SKIN = ["FFCC99", "EAB892", "D7C59A", "CC8E69", "A16E4C", "7C5C46", "56423A", "F8F8F8", "A3A2A5", "1B2A35", "F5CD30", "DA8541", "C4281C", "0D69AC", "4B974B", "6B327C"];
const SCALES: { key: string; ru: string; en: string; min: number; max: number; step: number }[] = [
  { key: "height", ru: "Рост", en: "Height", min: 0.9, max: 1.05, step: 0.01 },
  { key: "width", ru: "Ширина", en: "Width", min: 0.7, max: 1, step: 0.01 },
  { key: "head", ru: "Голова", en: "Head", min: 0.95, max: 1, step: 0.01 },
  { key: "proportion", ru: "Пропорции", en: "Proportions", min: 0, max: 1, step: 0.05 },
  { key: "bodyType", ru: "Тип тела", en: "Body type", min: 0, max: 1, step: 0.05 },
];

type Tab = "items" | "body" | "looks" | "shop";

/** The avatar editor: Roblox's own options plus undo, unlimited saved looks, a look per game,
 *  random looks with locks, and dressing like a friend. */
export function AvatarEditor() {
  const { avatar, closeAvatar, confirmReq } = useStore();
  const { shown, leaving } = usePresence(avatar, 240);
  const asking = usePresence(confirmReq, 200).shown;
  useEffect(() => {
    if (!avatar) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && closeAvatar();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [avatar, closeAvatar]);
  if (!shown) return null;
  return (
    <div className={`modal av ${leaving ? "is-leaving" : ""} ${asking ? "people--behind" : ""}`} role="dialog" aria-modal="true"
      onMouseDown={(e) => e.target === e.currentTarget && closeAvatar()}>
      <div className="modal__box av__box glass">
        <Editor key={JSON.stringify(shown)} open={shown} />
      </div>
    </div>
  );
}

function Editor({ open }: { open: NonNullable<ReturnType<typeof useStore>["avatar"]> }) {
  const { L, fail, toast, closeAvatar, confirm, account } = useStore();
  const shared = useMemo(() => (open.shared ? readOutfit(open.shared) : null), [open.shared]);
  const [look, setLook] = useState<Look | null>(null);
  const [worn, setWorn] = useState<Worn[]>([]);
  const [image, setImage] = useState("");
  const [drawing, setDrawing] = useState(false);
  const [history, setHistory] = useState<{ look: Look; worn: Worn[] }[]>([]);
  const [tab, setTab] = useState<Tab>(open.forGame ? "looks" : "items");
  const [wardrobe, setWardrobe] = useState<Wardrobe | null>(null);
  const [locks, setLocks] = useState<number[]>([]);
  const [rolling, setRolling] = useState(false);
  const inv = useRef(new Map<number, InvItem[]>());
  const drawSeq = useRef(0);
  // one request to Roblox at a time; while one is running, only the newest change waits
  const busy = useRef(false);
  const queued = useRef<{ look: Look; what: Partial<Record<"assets" | "body" | "scales" | "type", boolean>> } | null>(null);
  const send = useCallback(async (next: Look, what: Partial<Record<"assets" | "body" | "scales" | "type", boolean>>) => {
    if (busy.current) {
      const q = queued.current;
      queued.current = { look: next, what: { ...(q?.what ?? {}), ...what } };
      return;
    }
    busy.current = true;
    try {
      await api.avatarApply({
        assets: next.assets,
        bodyColors: what.body ? next.bodyColors : null,
        scales: what.scales ? next.scales : null,
        avatarType: what.type ? next.avatarType : "",
      });
    } catch (e) {
      fail(e);
    } finally {
      busy.current = false;
    }
    const q = queued.current;
    queued.current = null;
    if (q) return send(q.look, q.what);
    void redraw(true);
  }, [fail]);

  const redraw = useCallback(async (again: boolean) => {
    const n = ++drawSeq.current;
    setDrawing(true);
    try {
      const url = await api.avatarImage(again);
      if (n === drawSeq.current) setImage(url);
    } catch (e) {
      if (n === drawSeq.current) fail(e);
    } finally {
      if (n === drawSeq.current) setDrawing(false);
    }
  }, [fail]);

  useEffect(() => {
    api.avatarCurrent().then((c) => { setLook(c.look); setWorn(c.worn); }).catch(fail);
    api.avatarWardrobe().then(setWardrobe).catch(() => {});
    void redraw(false);
  }, [fail, redraw]);

  /** Puts a new look on (only the parts that changed) and remembers the old one for undo. */
  const apply = async (next: Look, nextWorn: Worn[], what: Partial<Record<"assets" | "body" | "scales" | "type", boolean>>, remember = true) => {
    if (!look) return;
    if (remember) setHistory((h) => [...h.slice(-29), { look, worn }]);
    setLook(next);
    setWorn(nextWorn);
    await send(next, what);
  };

  const undo = () => {
    const prev = history[history.length - 1];
    if (!prev) return;
    sfx.play();
    setHistory((h) => h.slice(0, -1));
    void apply(prev.look, prev.worn, { assets: true, body: true, scales: true, type: true }, false);
  };

  /** Wear or take off one item. One-slot types (shirt, face…) replace what was there. */
  const toggle = (it: InvItem, typeId: number) => {
    if (!look) return;
    const on = look.assets.some((a) => a.id === it.id);
    let assets = look.assets;
    let w = worn;
    if (on) {
      assets = assets.filter((a) => a.id !== it.id);
      w = w.filter((x) => x.id !== it.id);
    } else {
      if (!MULTI.has(typeId)) {
        const same = new Set(w.filter((x) => x.typeId === typeId).map((x) => x.id));
        assets = assets.filter((a) => !same.has(a.id));
        w = w.filter((x) => !same.has(x.id));
      }
      assets = [...assets, { id: it.id }];
      w = [...w, { id: it.id, name: it.name, typeId, icon: it.icon }];
    }
    sfx.toggle(!on);
    void apply({ ...look, assets }, w, { assets: true });
  };

  const items = async (typeId: number) => {
    const have = inv.current.get(typeId);
    if (have) return have;
    const page = await api.avatarInventory(typeId);
    inv.current.set(typeId, page.items);
    return page.items;
  };

  /** A random look from your own items; locked categories keep what's on. */
  const shuffle = async () => {
    if (!look) return;
    setRolling(true);
    sfx.play();
    try {
      const rollable = CATS.filter((c) => c.rnd && !locks.includes(c.id));
      const pools = await Promise.all(rollable.map((c) => items(c.id).catch(() => [] as InvItem[])));
      const rolled = new Set(rollable.map((c) => c.id));
      let w = worn.filter((x) => !rolled.has(x.typeId));
      rollable.forEach((c, i) => {
        const pool = pools[i];
        if (!pool.length) return;
        // accessories sometimes stay empty, clothes and faces always get something
        if (c.multi && Math.random() < 0.35) return;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        w = [...w, { id: pick.id, name: pick.name, typeId: c.id, icon: pick.icon }];
      });
      const keep = new Set(w.map((x) => x.id));
      const assets = [...look.assets.filter((a) => keep.has(a.id)), ...w.filter((x) => !look.assets.some((a) => a.id === x.id)).map((x) => ({ id: x.id }))];
      await apply({ ...look, assets }, w, { assets: true });
    } finally {
      setTimeout(() => setRolling(false), 500);
    }
  };

  const save = async () => {
    if (!look) return;
    try {
      setWardrobe(await api.avatarSave("", look, image));
      toast(L("Образ сохранён в AniBlox", "Look saved in AniBlox"), "ok");
      setTab("looks");
    } catch (e) {
      fail(e);
    }
  };

  // the look that is on now, as a link: items with their names, body, rig and Roblox's render
  const share = async () => {
    if (!look) return;
    const types = new Map(worn.map((x) => [x.id, x] as const));
    const img = image.startsWith("https://") ? image : "";
    // a confirmed account keeps the picture on the site for 90 days; otherwise Roblox's link
    const kept = img ? await api.siteKeepRender(img).catch(() => "") : "";
    const link = outfitLink({
      ...(kept ? { r: kept } : {}),
      by: account?.displayName || account?.name || "",
      u: account?.id ?? 0,
      i: img,
      a: look.assets.map((x) => [x.id, types.get(x.id)?.typeId ?? 0, types.get(x.id)?.name ?? ""] as [number, number, string]),
      b: look.bodyColors,
      s: look.scales,
      t: look.avatarType,
    });
    try {
      await navigator.clipboard.writeText(link);
      toast(L("Ссылка на образ скопирована", "Look link copied"), "ok");
    } catch (e) {
      fail(e);
    }
  };

  const wearSaved = (s: SavedLook) => {
    if (!look) return;
    sfx.play();
    const types = new Map(worn.map((x) => [x.id, x.typeId]));
    void apply(s.look, s.look.assets.map((a) => ({ id: a.id, name: "", typeId: types.get(a.id) ?? 0, icon: "" })), { assets: true, body: true, scales: true, type: true })
      .then(() => api.avatarCurrent().then((c) => setWorn(c.worn)).catch(() => {}));
  };

  return (
    <div className="av__grid">
      <Stage image={image} drawing={drawing} rolling={rolling} look={look}
        onUndo={history.length ? undo : null} undoCount={history.length}
        onShuffle={() => void shuffle()} onSave={() => void save()} onShare={() => void share()}
        onType={(t) => look && look.avatarType !== t && void apply({ ...look, avatarType: t }, worn, { assets: true, type: true })} />

      <div className="av__side">
        <div className="av__head">
          <div className="av__tabs" role="tablist">
            {([["items", L("Вещи", "Items")], ["body", L("Тело", "Body")], ["looks", L("Образы", "Looks")], ["shop", L("Каталог", "Catalog")]] as [Tab, string][]).map(([k, label]) => (
              <button key={k} role="tab" aria-selected={tab === k} className={`av__tab ${tab === k ? "av__tab--on" : ""}`} onClick={() => { sfx.tab(); setTab(k); }}>{label}</button>
            ))}
            <span className="av__tabline" style={{ ["--n" as string]: ["items", "body", "looks", "shop"].indexOf(tab) }} />
          </div>
          <button className="btn btn--ghost btn--icon" onClick={closeAvatar} aria-label={L("Закрыть", "Close")}><Icon name="close" size={18} /></button>
        </div>

        {open.likeUser && look && <LikeFriend who={open.likeUser} look={look} worn={worn} onWear={(l, w, what) => void apply(l, w, what)} />}
        {open.shared && !shared && <div className="av__banner pop"><span className="warn">{L("Ссылка на образ повреждена", "The look link is damaged")}</span></div>}
        {shared && look && (
          <LikeFriend who={{ id: shared.u, name: shared.by }} given={{
            look: { assets: shared.a.map(([id]) => ({ id })), bodyColors: shared.b, scales: shared.s, avatarType: shared.t },
            worn: shared.a.map(([id, typeId, name]) => ({ id, typeId, name: name || `#${id}`, icon: "" })),
          }} look={look} worn={worn} onWear={(l, w, what) => void apply(l, w, what)} />
        )}
        {open.forGame && wardrobe && (
          <div className="av__banner pop">
            <Icon name="games" size={18} />
            <span className="grow">{L(`Образ для «${open.forGame.name}» — надевается перед запуском игры через AniBlox`, `Look for "${open.forGame.name}" — put on before the game starts through AniBlox`)}</span>
            {wardrobe.perGame[String(open.forGame.placeId)] && (
              <button className="btn btn--ghost btn--small" onClick={() => void api.avatarForGame(open.forGame!.placeId, open.forGame!.name, null).then((w) => { setWardrobe(w); toast(L("Образ отвязан от игры", "Look unbound from the game"), "ok"); }).catch(fail)}>
                {L("Без образа", "No look")}
              </button>
            )}
          </div>
        )}

        <div className="av__body" key={tab}>
          {tab === "items" && <Items worn={worn} look={look} load={items} onToggle={toggle} locks={locks}
            onLock={(id) => setLocks((l) => (l.includes(id) ? l.filter((x) => x !== id) : [...l, id]))} />}
          {tab === "shop" && <Shop />}
          {tab === "body" && look && <Body look={look} onChange={(l, what) => void apply(l, worn, { assets: true, ...what })} />}
          {tab === "looks" && (
            <Looks wardrobe={wardrobe} forGame={open.forGame ?? null}
              onWear={wearSaved}
              onSave={() => void save()}
              onDelete={async (s) => {
                if (!(await confirm(L(`Удалить образ «${s.name}»?`, `Delete the look "${s.name}"?`)))) return;
                api.avatarDelete(s.id).then(setWardrobe).catch(fail);
              }}
              onBind={(s) => open.forGame && void api.avatarForGame(open.forGame.placeId, open.forGame.name, s.id).then((w) => {
                setWardrobe(w);
                sfx.play();
                toast(L(`«${s.name}» наденется перед «${open.forGame!.name}»`, `"${s.name}" goes on before "${open.forGame!.name}"`), "ok");
              }).catch(fail)}
              onRoblox={(id) => {
                sfx.play();
                api.avatarOutfitWear(id).then(() => api.avatarCurrent()).then((c) => {
                  if (look) setHistory((h) => [...h.slice(-29), { look, worn }]);
                  setLook(c.look);
                  setWorn(c.worn);
                  void redraw(true);
                }).catch(fail);
              }} />
          )}
        </div>
      </div>
    </div>
  );
}

function Stage({ image, drawing, rolling, look, onUndo, undoCount, onShuffle, onSave, onShare, onType }: {
  image: string; drawing: boolean; rolling: boolean; look: Look | null;
  onUndo: (() => void) | null; undoCount: number; onShuffle: () => void; onSave: () => void; onShare: () => void; onType: (t: string) => void;
}) {
  const { L } = useStore();
  // the new picture fades in over the old one
  const [shots, setShots] = useState<string[]>([]);
  useEffect(() => {
    if (image) setShots((s) => (s[s.length - 1] === image ? s : [...s.slice(-1), image]));
  }, [image]);
  return (
    <div className="av__stage">
      <div className={`av__pedestal ${drawing ? "av__pedestal--busy" : ""} ${rolling ? "av__pedestal--roll" : ""}`}>
        <div className="av__floor" />
        {shots.map((s, i) => <img key={s} className={`av__img ${i === shots.length - 1 ? "av__img--new" : "av__img--old"}`} src={s} alt="" draggable={false} />)}
        {!shots.length && <div className="loading"><span /><span /><span /></div>}
        <div className="av__drawing" aria-hidden={!drawing}><span />{L("Roblox рисует…", "Roblox is drawing…")}</div>
      </div>
      <div className="av__type seg">
        {["R6", "R15"].map((t) => (
          <button key={t} className={`seg__btn ${look?.avatarType === t ? "seg__btn--on" : ""}`} onClick={() => onType(t)}>{t}</button>
        ))}
      </div>
      <div className="av__acts">
        <button className="btn btn--ghost" disabled={!onUndo} onClick={() => onUndo?.()} title={L("Отменить последнее изменение", "Undo the last change")}>
          <Icon name="undo" size={16} /> {L("Отменить", "Undo")}{undoCount ? <span className="av__count">{undoCount}</span> : null}
        </button>
        <button className={`btn btn--ghost av__dice ${rolling ? "av__dice--roll" : ""}`} onClick={onShuffle} title={L("Случайный образ из инвентаря", "A random look from the inventory")}>
          <Icon name="dice" size={16} /> {L("Случайно", "Random")}
        </button>
        <button className="btn btn--ghost btn--icon" disabled={!look} onClick={onShare} title={L("Скопировать ссылку на образ", "Copy a link to the look")} aria-label={L("Поделиться образом", "Share the look")}>
          <Icon name="link" size={16} />
        </button>
      </div>
      <button className="btn av__save" onClick={onSave}><Icon name="star" size={16} /> {L("Сохранить образ", "Save look")}</button>
    </div>
  );
}

function Items({ worn, look, load, onToggle, locks, onLock }: {
  worn: Worn[]; look: Look | null; load: (typeId: number) => Promise<InvItem[]>;
  onToggle: (it: InvItem, typeId: number) => void; locks: number[]; onLock: (id: number) => void;
}) {
  const { L, fail, openMenu } = useStore();
  const [cat, setCat] = useState<number>(0);
  const [group, setGroup] = useState<string | null>(null);
  const pickGroup = (g: (typeof GROUPS)[number]) => {
    sfx.tab();
    if (group === g.key) return;
    setGroup(g.key);
    setCat(g.cats[0]);
  };
  const [list, setList] = useState<InvItem[] | null>(null);
  const [find, setFind] = useState("");
  useEffect(() => {
    if (cat === 0) return setList(null);
    setList(null);
    let alive = true;
    load(cat).then((x) => alive && setList(x)).catch((e) => { if (alive) { setList([]); fail(e); } });
    return () => { alive = false; };
  }, [cat, load, fail]);
  const onIds = useMemo(() => new Set(look?.assets.map((a) => a.id) ?? []), [look]);
  const shown = (cat === 0 ? worn.map((w) => ({ id: w.id, name: w.name, icon: w.icon, typeId: w.typeId })) : (list ?? []).map((x) => ({ ...x, typeId: cat })))
    .filter((x) => !find.trim() || x.name.toLowerCase().includes(find.trim().toLowerCase()));
  return (
    <div className="av__items">
      <div className="av__groups">
        <button className={`av__group ${cat === 0 ? "av__group--on" : ""}`} onClick={() => { sfx.tab(); setGroup(null); setCat(0); }}>
          <Icon name="check" size={15} /> {L("Надето", "Wearing")}
        </button>
        {GROUPS.map((g) => (
          <button key={g.key} className={`av__group ${group === g.key && cat !== 0 ? "av__group--on" : ""}`} onClick={() => pickGroup(g)}>
            <Icon name={g.icon} size={15} /> {L(g.ru, g.en)}
          </button>
        ))}
      </div>
      <div className={`av__subwrap ${group && cat !== 0 ? "av__subwrap--open" : ""}`}>
        <div className="av__sub">
          <div className="av__cats" key={group ?? "none"}>
            {(GROUPS.find((g) => g.key === group)?.cats ?? []).map((id, i) => {
              const c = CATS.find((x) => x.id === id)!;
              return (
                <button key={c.id} className={`av__cat ${cat === c.id ? "av__cat--on" : ""}`} style={{ ["--i" as string]: i }} onClick={() => setCat(c.id)}
                  onContextMenu={c.rnd ? (e) => openMenu(e, [{ label: locks.includes(c.id) ? L("Снять замок", "Unlock") : L("Не менять при «Случайно»", "Keep when shuffling"), icon: "lock", onClick: () => onLock(c.id) }]) : undefined}>
                  {locks.includes(c.id) && <Icon name="lock" size={12} />} {L(c.ru, c.en)}
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <input className="input" value={find} onChange={(e) => setFind(e.target.value)} placeholder={L("Поиск по названию", "Search by name")} spellCheck={false} />
      {cat !== 0 && !list && <div className="loading"><span /><span /><span /></div>}
      {list && cat !== 0 && list.length === 0 && <p className="muted av__empty">{L("В этой категории ничего нет", "Nothing in this category")}</p>}
      <div className="av__gridItems" key={cat}>
        {shown.map((it, i) => {
          const on = onIds.has(it.id);
          return (
            <button key={it.id} className={`avit pop ${on ? "avit--on" : ""}`} style={{ ["--i" as string]: Math.min(i, 20) }} title={it.name}
              onClick={() => onToggle(it, it.typeId)}
              onContextMenu={(e) => openMenu(e, [{ label: L("Открыть в каталоге", "Open in the catalog"), icon: "external", onClick: () => void openUrl(`https://www.roblox.com/catalog/${it.id}`).catch(fail) }])}>
              <span className="avit__pic">{it.icon ? <img src={it.icon} alt="" draggable={false} /> : null}</span>
              <span className="avit__name ellipsis">{it.name}</span>
              <span className="avit__on"><Icon name="check" size={12} /></span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Body({ look, onChange }: { look: Look; onChange: (l: Look, what: { body?: boolean; scales?: boolean }) => void }) {
  const { L } = useStore();
  const [part, setPart] = useState<string>("all");
  // colours and sizes change here at once; Roblox gets them once you stop
  const [colors, setColors] = useState<Record<string, string>>(look.bodyColors ?? {});
  const [scales, setScales] = useState<Record<string, number>>(look.scales ?? {});
  useEffect(() => setColors(look.bodyColors ?? {}), [look.bodyColors]);
  useEffect(() => setScales(look.scales ?? {}), [look.scales]);
  const timer = useRef<number | undefined>(undefined);
  const later = (fn: () => void) => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(fn, 450);
  };
  const paint = (hex: string) => {
    const c = hex.replace("#", "").toUpperCase();
    const next = { ...colors };
    for (const p of PARTS) if (part === "all" || part === p.key) next[p.key] = c;
    setColors(next);
    later(() => onChange({ ...look, bodyColors: next }, { body: true }));
  };
  const slide = (key: string, v: number) => {
    const next = { ...scales, [key]: v };
    setScales(next);
    later(() => onChange({ ...look, scales: next }, { scales: true }));
  };
  const cur = part === "all" ? colors.torsoColor3 : colors[part];
  const partName = part === "all" ? L("Всё тело", "Whole body") : L(PARTS.find((p) => p.key === part)!.ru, PARTS.find((p) => p.key === part)!.en);
  return (
    <div className="av__bodyTab">
      <div className="av__parts">
        <div className={`dummy ${part === "all" ? "dummy--all" : ""}`}>
          {PARTS.map((p) => (
            <button key={p.key} className={`dummy__p dummy__${p.key.replace("Color3", "")} ${part === p.key ? "dummy--on" : ""}`}
              style={{ ["--c" as string]: `#${colors[p.key] ?? "CCCCCC"}` }} title={L(p.ru, p.en)}
              onClick={() => { sfx.toggle(true); setPart(part === p.key ? "all" : p.key); }} />
          ))}
        </div>
        <div className="av__partside">
          <div className="av__partname">
            <span className="strong">{partName}</span>
            {part !== "all" && <button className="linkbtn" onClick={() => setPart("all")}>{L("Всё тело", "Whole body")}</button>}
          </div>
          <span className="muted small">{part === "all" ? L("Клик по части тела — отдельный цвет", "Click a body part to colour it separately") : L("Цвет только для этой части", "Colour for this part only")}</span>
          <div className="avsws">
            {SKIN.map((c) => <button key={c} className={`avsw ${cur === c ? "avsw--on" : ""}`} style={{ background: `#${c}` }} onClick={() => paint(c)} aria-label={`#${c}`} />)}
            <ColorPick className="avsw avsw--pick" title={L("Любой цвет", "Any colour")} value={`#${cur ?? "CCCCCC"}`} onChange={(v) => paint(v)}>
              <Icon name="pen" size={14} />
            </ColorPick>
          </div>
        </div>
      </div>
      <div className="av__scales">
        {SCALES.map((s) => (
          <label key={s.key} className="av__scale">
            <span className="av__scaleTop"><span>{L(s.ru, s.en)}</span><b>{Math.round((scales[s.key] ?? s.min) * 100)}%</b></span>
            <input type="range" min={s.min} max={s.max} step={s.step} value={scales[s.key] ?? s.min} disabled={look.avatarType === "R6"}
              onChange={(e) => slide(s.key, Number(e.target.value))} style={{ ["--p" as string]: `${(((scales[s.key] ?? s.min) - s.min) / (s.max - s.min)) * 100}%` }} />
          </label>
        ))}
        {look.avatarType === "R6" && <p className="muted small">{L("Пропорции есть только у R15", "Proportions are R15 only")}</p>}
      </div>
    </div>
  );
}

function Looks({ wardrobe, forGame, onWear, onSave, onDelete, onBind, onRoblox }: {
  wardrobe: Wardrobe | null; forGame: { placeId: number; name: string } | null;
  onWear: (s: SavedLook) => void; onSave: () => void; onDelete: (s: SavedLook) => void; onBind: (s: SavedLook) => void; onRoblox: (id: number) => void;
}) {
  const { L, openMenu } = useStore();
  const [roblox, setRoblox] = useState<{ id: number; name: string; icon: string }[] | null>(null);
  useEffect(() => void api.avatarOutfits().then(setRoblox).catch(() => setRoblox([])), []);
  const gamesOf = (id: string) => Object.entries(wardrobe?.perGame ?? {}).filter(([, v]) => v === id).map(([k]) => wardrobe?.gameNames[k] ?? k);
  return (
    <div className="av__looks">
      <h3 className="eyebrow">{L("Образы AniBlox", "AniBlox looks")} <span className="muted">· {L("без лимита", "no limit")}</span></h3>
      <div className="looks">
        <button className="look look--new pop" onClick={onSave}>
          <span className="look__pic"><Icon name="plus" size={28} /></span>
          <span className="look__name">{L("Сохранить текущий", "Save current")}</span>
        </button>
        {(wardrobe?.saved ?? []).map((s, i) => {
          const games = gamesOf(s.id);
          const bound = forGame && wardrobe?.perGame[String(forGame.placeId)] === s.id;
          return (
            <button key={s.id} className={`look pop ${bound ? "look--bound" : ""}`} style={{ ["--i" as string]: Math.min(i + 1, 16) }}
              onClick={() => (forGame ? onBind(s) : onWear(s))}
              onContextMenu={(e) => openMenu(e, [
                { label: L("Надеть", "Wear"), icon: "check", onClick: () => onWear(s) },
                { label: L("Удалить", "Delete"), icon: "trash", danger: true, onClick: () => onDelete(s) },
              ])}>
              <span className="look__pic">{s.image ? <img src={s.image} alt="" draggable={false} /> : <Icon name="user" size={26} />}</span>
              <span className="look__name ellipsis">{s.name}</span>
              {games.length > 0 && <span className="look__game ellipsis"><Icon name="games" size={11} /> {games.join(", ")}</span>}
            </button>
          );
        })}
      </div>
      {!forGame && (
        <>
          <h3 className="eyebrow">{L("Образы в Roblox", "Roblox outfits")}</h3>
          {!roblox && <div className="loading"><span /><span /><span /></div>}
          {roblox && roblox.length === 0 && <p className="muted small">{L("Нет сохранённых в Roblox", "None saved on Roblox")}</p>}
          <div className="looks">
            {(roblox ?? []).map((o, i) => (
              <button key={o.id} className="look pop" style={{ ["--i" as string]: Math.min(i, 16) }} onClick={() => onRoblox(o.id)}>
                <span className="look__pic">{o.icon ? <img src={o.icon} alt="" draggable={false} /> : null}</span>
                <span className="look__name ellipsis">{o.name}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

/** "Dress like a friend": their body (free to copy) and those of their items you own. */
function LikeFriend({ who, given, look, worn, onWear }: {
  who: { id: number; name: string };
  /** a look from a shared link instead of the user's current one */
  given?: { look: Look; worn: Worn[] };
  look: Look; worn: Worn[];
  onWear: (l: Look, w: Worn[], what: Partial<Record<"assets" | "body" | "scales" | "type", boolean>>) => void;
}) {
  const { L, fail, openMenu, toast, remember } = useStore();
  const wishes = useWishes();
  const [their, setTheir] = useState<{ look: Look; worn: Worn[] } | null>(given ?? null);
  const [owned, setOwned] = useState<Set<number> | null>(null);
  const givenKey = given ? given.worn.map((w) => w.id).join(",") : "";
  useEffect(() => {
    const got = given ? Promise.resolve(given) : api.avatarOfUser(who.id);
    got.then((t) => {
      setTheir(t);
      return api.avatarOwned(t.worn.map((w) => w.id)).then((o) => setOwned(new Set(o)));
    }).catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [who.id, givenKey, fail]);
  if (!their) return <div className="av__banner pop"><span className="loading"><span /><span /><span /></span></div>;
  const mine = their.worn.filter((w) => owned?.has(w.id));
  const missing = their.worn.filter((w) => owned && !owned.has(w.id));
  const wearItems = () => {
    // their owned items replace yours of the same kinds
    const kinds = new Set(mine.map((m) => m.typeId));
    const keep = worn.filter((w) => !kinds.has(w.typeId));
    const w = [...keep, ...mine];
    onWear({ ...look, assets: w.map((x) => ({ id: x.id })) }, w, { assets: true });
  };
  // the shared look as far as the inventory allows: its body and rig with the owned items
  const tryAll = () => {
    const kinds = new Set(mine.map((m) => m.typeId));
    const keep = worn.filter((w) => !kinds.has(w.typeId));
    const w = [...keep, ...mine];
    onWear({ assets: w.map((x) => ({ id: x.id })), bodyColors: their.look.bodyColors ?? look.bodyColors, scales: their.look.scales ?? look.scales, avatarType: their.look.avatarType || look.avatarType }, w, { assets: true, body: !!their.look.bodyColors, scales: !!their.look.scales, type: true });
  };
  const copyBody = () => onWear({ ...look, bodyColors: their.look.bodyColors, scales: their.look.scales, avatarType: their.look.avatarType }, worn, { assets: true, body: true, scales: true, type: true });
  return (
    <div className="av__banner av__like pop">
      <div className="av__likeTop">
        <Icon name="users" size={18} />
        <span className="grow strong">{given
          ? (who.name ? L(`Образ по ссылке · ${who.name}`, `Shared look · ${who.name}`) : L("Образ по ссылке", "A shared look"))
          : L(`Образ ${who.name}`, `${who.name}'s look`)}</span>
        {given && owned && mine.length > 0 && <button className="btn btn--small" onClick={tryAll}>{L("Примерить всё", "Try it all on")}</button>}
        <button className="btn btn--small" onClick={copyBody}>{L("Скопировать тело", "Copy body")}</button>
        <button className="btn btn--small" disabled={!owned || mine.length === 0} onClick={wearItems}>
          {owned ? L(`Надеть мои (${mine.length} из ${their.worn.length})`, `Wear mine (${mine.length} of ${their.worn.length})`) : L("Проверяю вещи…", "Checking items…")}
        </button>
      </div>
      {missing.length > 0 && (
        <div className="av__missing">
          <span className="muted small">{L("Нет в инвентаре:", "Not in the inventory:")}</span>
          {missing.map((m) => (
            <button key={m.id} className={`chipbtn ${isWished(wishes, m) ? "chipbtn--wish" : ""}`} title={m.name} onClick={() => void openUrl(`https://www.roblox.com/catalog/${m.id}`).catch(fail)}
              onContextMenu={(e) => openMenu(e, [{
                label: isWished(wishes, m) ? L("Убрать из желаемого", "Remove from wishlist") : L("В желаемое", "Add to wishlist"), icon: "heart",
                onClick: () => {
                  const old = wishes?.find((w) => w.id === m.id && w.kind === "Asset");
                  void toggleWish(m).then((on) => on
                    ? toast(L(`«${m.name}» в желаемом`, `"${m.name}" is on your wishlist`), "ok")
                    : remember(L(`«${m.name}» убрано из желаемого`, `"${m.name}" removed from wishlist`), () => restoreWish(old ?? { ...m, kind: "Asset" }), () => api.wishRemove(m.id, "Asset").then(setWishes))).catch(fail);
                },
              }])}>
              {m.icon && <img src={m.icon} alt="" draggable={false} />} <span className="ellipsis">{m.name}</span>
              {isWished(wishes, m) && <Icon name="heart" size={12} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Catalog search with ♡, and the wishlist: AniBlox watches prices and says when one drops. */
function Shop() {
  const { L, fail, openMenu, toast, remember } = useStore();
  const wishes = useWishes();
  const [view, setView] = useState<"find" | "wish">("find");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<CatItem[] | null>(null);
  const [next, setNext] = useState("");
  const [more, setMore] = useState(false);
  const asked = useRef("");
  const search = useCallback((text: string) => {
    asked.current = text;
    setItems(null);
    api.catalogSearch(text, "").then((p) => {
      if (asked.current !== text) return;
      setItems(p.items);
      setNext(p.next);
    }).catch((e) => { setItems([]); fail(e); });
  }, [fail]);
  // something to look at straight away: what's popular now
  useEffect(() => search(""), [search]);
  const loadMore = () => {
    setMore(true);
    api.catalogSearch(asked.current, next).then((p) => {
      setItems((x) => [...(x ?? []), ...p.items.filter((n) => !(x ?? []).some((o) => o.id === n.id && o.kind === n.kind))]);
      setNext(p.next);
    }).catch(fail).finally(() => setMore(false));
  };
  const heart = (it: CatItem) => {
    sfx.tab();
    const old = wishes?.find((w) => w.id === it.id && w.kind === (it.kind ?? "Asset"));
    void toggleWish(it).then((on) => on
      ? toast(L(`«${it.name}» добавлено в желаемое. Уведомление придёт при снижении цены`, `"${it.name}" added to the wishlist. A notification comes when the price drops`), "ok")
      : remember(L(`«${it.name}» убрано из желаемого`, `"${it.name}" removed from wishlist`), () => restoreWish(old ?? { ...it, kind: it.kind ?? "Asset" }), () => api.wishRemove(it.id, it.kind ?? "Asset").then(setWishes))).catch(fail);
  };
  const page = (it: { id: number; kind: string }) => `https://www.roblox.com/${it.kind === "Bundle" ? "bundles" : "catalog"}/${it.id}`;
  const menu = (e: React.MouseEvent, it: CatItem) => openMenu(e, [
    { label: isWished(wishes, it) ? L("Убрать из желаемого", "Remove from wishlist") : L("В желаемое", "Add to wishlist"), icon: "heart", onClick: () => heart(it) },
    { label: L("Открыть на сайте", "Open on the website"), icon: "external", onClick: () => void openUrl(page(it)).catch(fail) },
  ]);

  return (
    <div className="av__items shop">
      <div className="seg shop__seg">
        <button className={`seg__btn ${view === "find" ? "seg__btn--on" : ""}`} onClick={() => { sfx.tab(); setView("find"); }}><Icon name="search" size={14} /> {L("Поиск", "Search")}</button>
        <button className={`seg__btn ${view === "wish" ? "seg__btn--on" : ""}`} onClick={() => { sfx.tab(); setView("wish"); }}>
          <Icon name="heart" size={14} /> {L("Желаемое", "Wishlist")}{wishes?.length ? <span className="av__count">{wishes.length}</span> : null}
        </button>
      </div>

      {view === "find" ? (
        <>
          <form className="row" onSubmit={(e) => { e.preventDefault(); search(q.trim()); }}>
            <input className="input grow" value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("Найти в каталоге Roblox", "Search the Roblox catalog")} spellCheck={false} />
            <button className="btn" type="submit"><Icon name="search" size={15} /></button>
          </form>
          {!items && <div className="loading"><span /><span /><span /></div>}
          {items && items.length === 0 && <p className="muted av__empty">{L("Ничего не нашлось", "Nothing found")}</p>}
          <div className="av__gridItems" key={asked.current}>
            {(items ?? []).map((it, i) => {
              const on = isWished(wishes, it);
              return (
                <button key={it.kind + it.id} className={`avit shopit pop ${on ? "shopit--wish" : ""}`} style={{ ["--i" as string]: Math.min(i % 30, 20) }} title={it.name}
                  onClick={() => heart(it)} onContextMenu={(e) => menu(e, it)}>
                  <span className="avit__pic">{it.icon ? <img src={it.icon} alt="" draggable={false} /> : null}</span>
                  <span className="avit__name ellipsis">{it.name}</span>
                  <span className={`shopit__price ${it.price == null && it.resale == null ? "muted" : ""}`}>{priceText(L, it)}</span>
                  <span className="shopit__heart"><Icon name="heart" size={14} /></span>
                </button>
              );
            })}
          </div>
          {items && next && <button className="btn btn--ghost shop__more" disabled={more} onClick={loadMore}>{more ? L("Гружу…", "Loading…") : L("Показать ещё", "Show more")}</button>}
        </>
      ) : (
        <WishList wishes={wishes} page={page} />
      )}
    </div>
  );
}

function WishList({ wishes, page }: { wishes: Wish[] | null; page: (it: { id: number; kind: string }) => string }) {
  const { L, fail, remember } = useStore();
  const [busy, setBusy] = useState(false);
  const refresh = () => {
    setBusy(true);
    api.wishRefresh().then(setWishes).catch(fail).finally(() => setBusy(false));
  };
  if (!wishes) return <div className="loading"><span /><span /><span /></div>;
  if (!wishes.length) {
    return (
      <div className="shop__empty pop">
        <Icon name="heart" size={30} />
        <span className="strong">{L("Тут пока пусто", "Nothing here yet")}</span>
        <span className="muted small">{L("♡ на вещи в поиске или правая кнопка на вещи друга — добавить. При снижении цены придёт уведомление.", "♡ on an item in search or right-click a friend's item to add it. A notification comes when the price drops.")}</span>
      </div>
    );
  }
  return (
    <div className="wish">
      <div className="wish__top">
        <span className="muted small">{L("Проверяю цены каждые 5 минут", "Prices are checked every 5 minutes")}</span>
        <button className="btn btn--ghost btn--small" disabled={busy} onClick={refresh}><Icon name="refresh" size={14} /> {busy ? L("Проверяю…", "Checking…") : L("Проверить", "Check now")}</button>
      </div>
      {wishes.map((w, i) => <WishRow key={w.kind + w.id} w={w} i={i} page={page(w)} onRemove={() => {
        sfx.tab();
        api.wishRemove(w.id, w.kind).then((x) => { setWishes(x); remember(L(`«${w.name}» убрано из желаемого`, `"${w.name}" removed from wishlist`), () => restoreWish(w), () => api.wishRemove(w.id, w.kind).then(setWishes)); }).catch(fail);
      }} />)}
    </div>
  );
}

function WishRow({ w, i, page, onRemove }: { w: Wish; i: number; page: string; onRemove: () => void }) {
  const { L, fail } = useStore();
  const [target, setTarget] = useState(w.target == null ? "" : String(w.target));
  useEffect(() => setTarget(w.target == null ? "" : String(w.target)), [w.target]);
  const now = bestPrice(w);
  const cheaper = now != null && w.addedPrice != null && now < w.addedPrice;
  const hit = w.target != null && now != null && now <= w.target;
  const saveTarget = () => {
    const t = target.trim() === "" ? null : Math.max(0, Math.floor(Number(target)));
    if (t === w.target || (t != null && Number.isNaN(t))) return;
    api.wishTarget(w.id, w.kind, t).then(setWishes).catch(fail);
  };
  return (
    <div className={`wish__row pop ${hit ? "wish__row--hit" : ""}`} style={{ ["--i" as string]: Math.min(i, 20) }}>
      <button className="wish__pic" onClick={() => void openUrl(page).catch(fail)} title={L("Открыть на сайте", "Open on the website")}>
        {w.icon ? <img src={w.icon} alt="" draggable={false} /> : <Icon name="tag" size={20} />}
      </button>
      <div className="wish__info">
        <span className="strong ellipsis">{w.name}</span>
        <span className="wish__price">
          <span className={cheaper || hit ? "wish__now--down" : w.price == null && w.resale == null ? "muted" : ""}>{priceText(L, w)}</span>
          {cheaper && <span className="muted small wish__was">{w.addedPrice!.toLocaleString("ru-RU")} R$</span>}
          {w.limited && <span className="wish__ltd">{L("лимитка", "limited")}</span>}
        </span>
      </div>
      <label className="wish__target" title={L("Сообщить, когда будет стоить столько или меньше", "Tell me when it costs this much or less")}>
        <span className="muted small">≤</span>
        <input className="input" inputMode="numeric" value={target} placeholder={L("любая", "any")}
          onChange={(e) => setTarget(e.target.value.replace(/[^0-9]/g, "").slice(0, 7))}
          onBlur={saveTarget} onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()} />
        <span className="muted small">R$</span>
      </label>
      <button className="btn btn--ghost btn--icon" onClick={onRemove} aria-label={L("Убрать", "Remove")} title={L("Убрать из желаемого", "Remove from wishlist")}><Icon name="close" size={15} /></button>
    </div>
  );
}
