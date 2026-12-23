import { useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, errText, serverLink, type Friend, type Profile } from "../api";
import { Icon } from "../components/Icon";
import { useStore } from "../store";
import { usePresence } from "../presence";
import { Toggle } from "./SettingsParts";
import { watchInDiscord, unwatchInDiscord, useWatched, isWatchedPerson } from "./DiscordHooks";

/** Friends window: the whole friend list, and anyone's profile as Roblox shows it. */
export function People() {
  const { people, closePeople, confirmReq } = useStore();
  // stays "behind" until the question has finished leaving, so the two never cross
  const asking = usePresence(confirmReq, 200).shown;
  // +1: the list is 0, and 0 would read as "closed"
  const { shown, leaving } = usePresence(people != null ? people + 1 : null, 240);
  const [view, setView] = useState<number>(0);
  useEffect(() => {
    if (people != null) setView(people);
  }, [people]);
  useEffect(() => {
    if (people == null) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && closePeople();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [people, closePeople]);
  if (!shown) return null;
  const start = shown - 1;
  return (
    // a question on top (removing a friend) takes this window away until it's answered
    <div className={`modal people ${leaving ? "is-leaving" : ""} ${asking ? "people--behind" : ""}`} role="dialog" aria-modal="true"
      onMouseDown={(e) => e.target === e.currentTarget && closePeople()}>
      <div className="modal__box people__box">
        <div className="people__view" key={view}>
          {view === 0 ? <FriendList onOpen={setView} /> : <ProfileView id={view} onBack={start === 0 || view !== start ? () => setView(0) : null} />}
        </div>
      </div>
    </div>
  );
}

const STATUS_RU = ["не в сети", "в сети", "в игре", "в Studio"];
const STATUS_EN = ["offline", "online", "in a game", "in Studio"];

function statusText(L: (ru: string, en: string) => string, s: number, game: string) {
  if (s === 2 && game) return game;
  return L(STATUS_RU[s] ?? "", STATUS_EN[s] ?? "");
}

/** Shared bits: whether random picks may land on their server, unfriending, their page. */
function usePerson() {
  const { L, settings, update, toast, confirm, fail } = useStore();
  const allowed = (id: number) => !!settings?.joinFriends?.includes(id);
  const toggleAllowed = (id: number, name: string) => {
    const list = settings?.joinFriends ?? [];
    const on = list.includes(id);
    void update({ joinFriends: on ? list.filter((x) => x !== id) : [...list, id] }, {
      label: on ? L(`Случайный сервер больше не закинет к ${name}`, `Random picks won't put you with ${name}`) : L(`Случайный сервер может закинуть к ${name}`, `Random picks may put you with ${name}`),
    });
  };
  const unfriend = async (id: number, name: string, after: () => void) => {
    if (!(await confirm(L(`Удалить ${name} из друзей? Действие выполняется в аккаунте Roblox.`, `Remove ${name} from friends? This changes your Roblox account.`)))) return;
    try {
      await api.unfriend(id);
      const list = settings?.joinFriends ?? [];
      if (list.includes(id)) void update({ joinFriends: list.filter((x) => x !== id) }, { silent: true });
      toast(L(`${name} больше не в друзьях`, `${name} is no longer your friend`), "ok");
      after();
    } catch (e) {
      fail(e);
    }
  };
  const page = (id: number) => void openUrl(`https://www.roblox.com/users/${id}/profile`).catch(fail);
  return { allowed, toggleAllowed, unfriend, page };
}

function FriendList({ onOpen }: { onOpen: (id: number) => void }) {
  const { L, fail, closePeople, openMenu } = useStore();
  const person = usePerson();
  const [list, setList] = useState<Friend[] | null>(null);
  const [find, setFind] = useState("");
  const load = () => void api.friendsAll().then(setList).catch((e) => { setList([]); fail(e); });
  useEffect(load, []);

  // anyone on Roblox: searched a moment after typing stops
  const [people, setPeople] = useState<Friend[] | null>(null);
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const q = find.trim();
    if (q.length < 3) { setPeople(null); return; }
    setSearching(true);
    const t = setTimeout(() => {
      api.searchUsers(q).then(setPeople).catch(() => setPeople([])).finally(() => setSearching(false));
    }, 500);
    return () => clearTimeout(t);
  }, [find]);
  const friendIds = useMemo(() => new Set((list ?? []).map((f) => f.id)), [list]);
  const strangers = (people ?? []).filter((p) => !friendIds.has(p.id));

  const shown = useMemo(() => {
    const q = find.trim().toLowerCase();
    return (list ?? []).filter((f) => !q || f.displayName.toLowerCase().includes(q) || f.name.toLowerCase().includes(q));
  }, [list, find]);
  const groups: [string, Friend[]][] = [
    [L("В игре", "Playing"), shown.filter((f) => f.status === 2)],
    [L("В сети", "Online"), shown.filter((f) => f.status === 1 || f.status === 3)],
    [L("Не в сети", "Offline"), shown.filter((f) => f.status === 0)],
  ];
  let n = 0;

  return (
    <>
      <div className="people__head">
        <h2>{L("Друзья", "Friends")}{list ? <span className="muted"> · {list.length}</span> : null}</h2>
        <input className="input people__find" value={find} onChange={(e) => setFind(e.target.value)} placeholder={L("Друг или любой игрок Roblox", "A friend or any Roblox player")} spellCheck={false} autoFocus />
        <button className="btn btn--ghost btn--icon" onClick={closePeople} aria-label={L("Закрыть", "Close")}><Icon name="close" size={18} /></button>
      </div>
      <div className="people__scroll">
        {!list && <div className="loading"><span /><span /><span /></div>}
        {list && shown.length === 0 && !find.trim() && <p className="muted people__empty">{L("Друзей пока нет", "No friends yet")}</p>}
        {groups.map(([title, fs]) => fs.length > 0 && (
          <section key={title} className="people__group">
            <h3 className="eyebrow">{title} · {fs.length}</h3>
            {fs.map((f) => {
              const name = f.displayName || f.name;
              const canJoin = f.status === 2 && f.placeId > 0 && !!f.jobId;
              return (
                <div key={f.id} className="prow pop hover-sfx" style={{ ["--i" as string]: Math.min(n++, 14) }} role="button" tabIndex={0}
                  onClick={() => onOpen(f.id)}
                  onContextMenu={(e) => openMenu(e, [
                    { label: L("Профиль", "Profile"), icon: "user", onClick: () => onOpen(f.id) },
                    { label: L("Открыть на сайте", "Open on the website"), icon: "external", onClick: () => person.page(f.id) },
                    { label: L("Удалить из друзей", "Remove friend"), icon: "trash", danger: true, onClick: () => void person.unfriend(f.id, name, load) },
                  ])}>
                  <span className={`prow__ava st${f.status}`}>{f.avatar ? <img src={f.avatar} alt="" /> : null}</span>
                  <div className="prow__main">
                    <span className="strong ellipsis">{name}</span>
                    <span className="muted small ellipsis">@{f.name} · {statusText(L, f.status, f.game)}</span>
                  </div>
                  <div className="prow__side" onClick={(e) => e.stopPropagation()}>
                    {canJoin && (
                      <button className="btn btn--ghost" onClick={() => { closePeople(); void api.launch(serverLink(f.placeId, f.jobId)).catch(fail); }}>
                        {L("К другу", "Join")}
                      </button>
                    )}
                    <span className="prow__tg" title={L("Случайный сервер может закинуть к нему", "Random picks may put you with them")}>
                      <Icon name="users" size={14} />
                      <Toggle on={person.allowed(f.id)} label={L("Можно попадать к нему случайно", "May land on their server")} onChange={() => person.toggleAllowed(f.id, name)} />
                    </span>
                  </div>
                </div>
              );
            })}
          </section>
        ))}
        {find.trim().length >= 3 && (
          <section className="people__group">
            <h3 className="eyebrow">{L("Игроки Roblox", "Roblox players")}{searching ? " · …" : strangers.length ? ` · ${strangers.length}` : ""}</h3>
            {searching && !people && <div className="loading"><span /><span /><span /></div>}
            {people && strangers.length === 0 && !searching && shown.length === 0 && <p className="muted people__empty">{L("Никого не нашлось", "Nobody found")}</p>}
            {strangers.map((u, i) => (
              <div key={u.id} className="prow pop hover-sfx" style={{ ["--i" as string]: Math.min(i, 14) }} role="button" tabIndex={0} onClick={() => onOpen(u.id)}
                onContextMenu={(e) => openMenu(e, [
                  { label: L("Профиль", "Profile"), icon: "user", onClick: () => onOpen(u.id) },
                  { label: L("Открыть на сайте", "Open on the website"), icon: "external", onClick: () => person.page(u.id) },
                ])}>
                <span className="prow__ava">{u.avatar ? <img src={u.avatar} alt="" /> : null}</span>
                <div className="prow__main">
                  <span className="strong ellipsis">{u.displayName || u.name}</span>
                  <span className="muted small ellipsis">@{u.name}</span>
                </div>
                <span className="prow__go"><Icon name="user" size={15} /> {L("Профиль", "Profile")}</span>
              </div>
            ))}
          </section>
        )}
      </div>
    </>
  );
}

const GROUPS_SHOWN = 9;

function ProfileView({ id, onBack }: { id: number; onBack: (() => void) | null }) {
  const { L, lang, fail, closePeople, showGame, openAvatar, account, toast, remember } = useStore();
  const person = usePerson();
  const watched = useWatched();
  const [p, setP] = useState<Profile | null>(null);
  const [allGroups, setAllGroups] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setP(null);
    setErr(null);
    setAllGroups(false);
    api.userProfile(id).then(setP).catch((e) => setErr(errText(e)));
  }, [id]);
  const num = (x: number) => x.toLocaleString(lang === "ru" ? "ru-RU" : "en-US");
  const since = p?.created ? new Date(p.created).toLocaleDateString(lang === "ru" ? "ru-RU" : "en-US", { year: "numeric", month: "long", day: "numeric" }) : "";
  const name = p ? p.displayName || p.name : "";
  const canJoin = !!p && p.status === 2 && p.placeId > 0 && !!p.jobId;

  return (
    <>
      <div className="people__head">
        {onBack && <button className="btn btn--ghost btn--icon" onClick={onBack} aria-label={L("Назад", "Back")}><Icon name="back" size={18} /></button>}
        <h2 className="grow ellipsis">{p ? name : L("Профиль", "Profile")}</h2>
        <button className="btn btn--ghost btn--icon" onClick={closePeople} aria-label={L("Закрыть", "Close")}><Icon name="close" size={18} /></button>
      </div>
      <div className="people__scroll">
        {!p && !err && <div className="loading"><span /><span /><span /></div>}
        {err && <p className="pad__error">{err}</p>}
        {p && (
          <div className="prof">
            <div className="prof__top pop">
              <div className="prof__stage">
                <div className="prof__glow" />
                {p.avatar ? <img className="prof__avatar" src={p.avatar} alt="" /> : <span className="prof__avatar" />}
              </div>
              <div className="prof__info">
                <div className="prof__names">
                  <h1 className="prof__name">{name}{p.verified && <span className="prof__tick" title={L("Подтверждён", "Verified")}><Icon name="check" size={13} /></span>}</h1>
                  <span className="muted">@{p.name}</span>
                </div>
                <span className={`prof__status st${p.status}`}><i />{statusText(L, p.status, p.game)}</span>
                <div className="prof__stats">
                  <div><b>{num(p.friends)}</b><span>{L("друзей", "friends")}</span></div>
                  <div><b>{num(p.followers)}</b><span>{L("подписчиков", "followers")}</span></div>
                  <div><b>{num(p.following)}</b><span>{L("подписок", "following")}</span></div>
                </div>
                {since && <span className="muted small">{L("В Roblox с", "On Roblox since")} {since}</span>}
                {p.banned && <span className="pad__error">{L("Аккаунт заблокирован Roblox", "This account is banned")}</span>}
                <div className="prof__btns">
                  {canJoin && (
                    <button className="btn" onClick={() => { closePeople(); void api.launch(serverLink(p.placeId, p.jobId)).catch(fail); }}>
                      <Icon name="play" size={15} /> {L("К другу", "Join")}
                    </button>
                  )}
                  {account && account.id !== p.id && (
                    <button className="btn btn--ghost" onClick={() => openAvatar({ likeUser: { id: p.id, name } })} title={L("Надеть его вещи из инвентаря и скопировать тело", "Wear their items from the inventory and copy their body")}>
                      <Icon name="user" size={15} /> {L("Примерить образ", "Try their look")}
                    </button>
                  )}
                  <button className="btn btn--ghost" onClick={() => person.page(p.id)}><Icon name="external" size={15} /> {L("На сайте", "Website")}</button>
                  {account && account.id !== p.id && (
                    isWatchedPerson(watched, p.id) ? (
                      <button className="btn btn--ghost" onClick={() => void unwatchInDiscord({ personId: p.id }).then((undo) => remember(L(`Больше не слежу за ${name}`, `Stopped watching ${name}`), undo, () => unwatchInDiscord({ personId: p.id }))).catch(fail)}>
                        <Icon name="discord" size={15} /> {L("Не следить в Discord", "Stop watching")}
                      </button>
                    ) : (
                    <button className="btn btn--ghost" title={L("Присылать в Discord, когда он заходит в игру", "Post to Discord when they start playing")}
                      onClick={() => void watchInDiscord({ person: { id: p.id, name } }).then(() => toast(L(`Слежу за ${name} в Discord`, `Watching ${name} in Discord`), "ok")).catch(fail)}>
                      <Icon name="discord" size={15} /> {L("Следить в Discord", "Watch in Discord")}
                    </button>
                    )
                  )}
                  {p.isFriend && (
                    <span className="prof__tg">
                      <Toggle on={person.allowed(p.id)} label={L("Можно попадать к нему случайно", "May land on their server")} onChange={() => person.toggleAllowed(p.id, name)} />
                      <span className="small">{L("Можно попадать случайно", "Random picks may land here")}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            {p.description.trim() && (
              <section className="prof__sec pop" style={{ ["--i" as string]: 1 }}>
                <h3 className="eyebrow">{L("О себе", "About")}</h3>
                <p className="prof__about">{p.description.trim()}</p>
              </section>
            )}

            {p.wearing.length > 0 && (
              <section className="prof__sec pop" style={{ ["--i" as string]: 2 }}>
                <h3 className="eyebrow">{L("Надето", "Wearing")} · {p.wearing.length}</h3>
                <div className="items">
                  {p.wearing.map((it) => (
                    <button key={it.id} className="item hover-sfx" title={it.name} onClick={() => void openUrl(`https://www.roblox.com/catalog/${it.id}`).catch(fail)}>
                      <span className="item__pic">{it.icon ? <img src={it.icon} alt="" draggable={false} /> : null}</span>
                      <span className="item__name ellipsis">{it.name}</span>
                      <span className="item__kind ellipsis">{it.kind}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {p.games.length > 0 && (
              <section className="prof__sec pop" style={{ ["--i" as string]: 3 }}>
                <h3 className="eyebrow">{L("Игры", "Experiences")}</h3>
                <div className="items">
                  {p.games.map((g) => (
                    <button key={g.universeId} className="item hover-sfx" title={g.name} onClick={() => { closePeople(); showGame(g.placeId); }}>
                      <span className="item__pic">{g.icon ? <img src={g.icon} alt="" draggable={false} /> : null}</span>
                      <span className="item__name ellipsis">{g.name}</span>
                      <span className="item__kind">{num(g.visits)} {L("визитов", "visits")}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {p.groups.length > 0 && (
              <section className="prof__sec pop" style={{ ["--i" as string]: 4 }}>
                <h3 className="eyebrow">{L("Группы", "Groups")} · {p.groups.length}</h3>
                <div className="groups">
                  {(allGroups ? p.groups : p.groups.slice(0, GROUPS_SHOWN)).map((g, i) => (
                    <button key={g.id} className={`grp hover-sfx ${i >= GROUPS_SHOWN ? "pop" : ""}`} style={{ ["--i" as string]: Math.min(i - GROUPS_SHOWN, 12) }} onClick={() => void openUrl(`https://www.roblox.com/communities/${g.id}`).catch(fail)}>
                      {g.icon ? <img src={g.icon} alt="" draggable={false} /> : <span className="grp__ph" />}
                      <div className="grow">
                        <div className="strong ellipsis">{g.name}</div>
                        <div className="muted small ellipsis">{g.role} · {num(g.members)} {L("участников", "members")}</div>
                      </div>
                    </button>
                  ))}
                </div>
                {p.groups.length > GROUPS_SHOWN && (
                  <button className="btn btn--ghost btn--small groups__more" onClick={() => setAllGroups((v) => !v)}>
                    {allGroups ? L("Свернуть", "Show less") : L(`Показать все · ${p.groups.length}`, `Show all · ${p.groups.length}`)}
                  </button>
                )}
              </section>
            )}

            {p.badges.length > 0 && (
              <section className="prof__sec pop" style={{ ["--i" as string]: 5 }}>
                <h3 className="eyebrow">{L("Значки Roblox", "Roblox badges")}</h3>
                <div className="badges">
                  {p.badges.map((b) => <span key={b.name} className="badge" title={b.name}>{b.icon ? <img src={b.icon} alt={b.name} draggable={false} /> : b.name}</span>)}
                </div>
              </section>
            )}

            {p.pastNames.length > 0 && (
              <p className="muted small prof__past">{L("Прошлые ники", "Past names")}: {p.pastNames.join(", ")}</p>
            )}

            {p.isFriend && (
              <button className="btn btn--danger prof__unfriend" onClick={() => void person.unfriend(p.id, name, () => onBack ? onBack() : closePeople())}>
                <Icon name="trash" size={15} /> {L("Удалить из друзей", "Remove friend")}
              </button>
            )}
          </div>
        )}
      </div>
    </>
  );
}
