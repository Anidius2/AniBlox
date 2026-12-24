import { NumStep } from "../components/NumStep";
import { useEffect, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, type HooksView, type HookEvents } from "../api";
import { Icon } from "../components/Icon";
import { useStore } from "../store";
import { Toggle } from "./SettingsParts";
import { GuideWindow } from "../components/GuideWindow";

const TOKENS_PAGE = "https://dash.cloudflare.com/profile/api-tokens";
const WORKERS_PAGE = "https://dash.cloudflare.com/?to=/:account/workers-and-pages";

/** Settings → Discord: the webhook, which events, who and what to watch, and the cloud. */
export function DiscordHooks() {
  const { L, fail, toast, confirm, account } = useStore();
  const [v, setV] = useState<HooksView | null>(null);
  const [hook, setHook] = useState("");
  const [busy, setBusy] = useState("");
  const [hookGuide, setHookGuide] = useState(false);
  useEffect(() => void api.hooksGet().then(setV).catch(fail), [fail]);
  useEffect(() => { if (v) setWatched(v); }, [v]);

  const run = async (what: string, fn: () => Promise<unknown>) => {
    setBusy(what);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  };
  const save = (patch: Partial<Pick<HooksView, "events" | "people" | "games">>) => {
    if (!v) return;
    const next = { ...v, ...patch };
    setV(next);
    void api.hooksSet(next.events, next.people, next.games).then(setV).catch(fail);
  };
  const ev = (k: keyof HookEvents, on: boolean) => v && save({ events: { ...v.events, [k]: on } });

  if (!v) return <section className="tile"><div className="loading"><span /><span /><span /></div></section>;

  const EVENTS: [keyof HookEvents, string, boolean][] = [
    ["game", L("Друг зашёл в игру", "A friend started playing"), false],
    ["session", L("Мои игровые сессии (сколько играл)", "My sessions (how long I played)"), false],
    ["online", L("Друг или игрок появился в сети", "A friend or player came online"), true],
    ["update", L("Игра обновилась", "A game was updated"), true],
    ["players", L("В игре больше N игроков", "A game passed N players"), true],
    ["wish", L("Вещь из желаемого подешевела", "A wishlist item got cheaper"), false],
  ];

  return (
    <>
      <section className="tile hk">
        <h2 className="tile__title"><Icon name="discord" size={17} /> {L("Вебхук Discord", "Discord webhook")}</h2>
        {v.hasWebhook ? (
          <div className="hk__row">
            <span className="hk__hook ellipsis">{v.webhookHint}</span>
            <button className="btn btn--ghost" disabled={!!busy} onClick={() => void run("test", async () => { await api.hooksTest(); toast(L("Отправил проверку в Discord", "Sent a test to Discord"), "ok"); })}>
              <Icon name="check" size={15} /> {L("Проверить", "Test")}
            </button>
            <button className="btn btn--ghost" disabled={!!busy} onClick={() => void run("del", async () => setV(await api.hooksSetWebhook("")))}>{L("Убрать", "Remove")}</button>
          </div>
        ) : (
          <>
            <p className="muted small">{L("Уведомления отправляются в канал Discord через вебхук.", "Notifications are sent to a Discord channel through a webhook.")}</p>
            <button className="btn hk__start" onClick={() => setHookGuide(true)}><Icon name="plus" size={15} /> {L("Подключить вебхук", "Connect a webhook")}</button>
          </>
        )}
      </section>

      <GuideWindow open={hookGuide && !v.hasWebhook} onClose={() => setHookGuide(false)} title={L("Вебхук Discord", "Discord webhook")} icon="discord">
        <ol className="kguide__steps">
          {[
            L("Discord → настройки канала (шестерёнка) → «Интеграции» → «Вебхуки»", "Discord → channel settings (gear) → Integrations → Webhooks"),
            L("«Новый вебхук» → «Копировать URL вебхука»", "“New Webhook” → “Copy Webhook URL”"),
            L("Ссылка на вебхук", "Webhook link"),
          ].map((t, i) => <li key={i} style={{ ["--i" as string]: i }}><span className="kguide__num">{i + 1}</span><span>{t}</span></li>)}
        </ol>
        <form className="hk__row" onSubmit={(e) => { e.preventDefault(); void run("hook", async () => { setV(await api.hooksSetWebhook(hook)); setHook(""); setHookGuide(false); toast(L("Вебхук сохранён", "Webhook saved"), "ok"); }); }}>
          <input className="input grow" type="password" value={hook} onChange={(e) => setHook(e.target.value)} placeholder="https://discord.com/api/webhooks/…" spellCheck={false} autoFocus />
          <button className="btn" disabled={!hook.trim() || !!busy}>{L("Сохранить", "Save")}</button>
        </form>
      </GuideWindow>
      {v.hasWebhook && (
        <section className="tile hk">
          <h2 className="tile__title"><Icon name="bell" size={17} /> {L("Что присылать", "What to send")}</h2>
          {EVENTS.map(([k, label, cloudOnly]) => (
            <div key={k} className="setting">
              <div className="setting__text">
                <span className="strong">{label}</span>
                {cloudOnly && !v.cloud && <span className="muted small">{L("работает через облако", "works through the cloud")}</span>}
              </div>
              <Toggle on={!!v.events[k]} label={label} onChange={(on) => ev(k, on)} />
            </div>
          ))}
          <div className="setting">
            <div className="setting__text">
              <span className="strong">{L("Когда компьютер используется", "While the PC is in use")}</span>
              <span className="muted small">{L("AniBlox открыт, и за последние 5 минут было движение мыши или нажатие клавиши. Уведомления в Windows приходят как обычно.", "AniBlox is open and the mouse or keyboard was used in the last 5 minutes. Windows notifications come as usual.")}</span>
            </div>
            <div className="seg">
              {([["silent", L("Без звука", "Silent")], ["skip", L("Не отправлять", "Don't send")], ["normal", L("Как обычно", "As usual")]] as const).map(([mode, text]) => (
                <button key={mode} className={`seg__btn ${v.atPc === mode ? "seg__btn--on" : ""}`} onClick={() => void api.hooksSetAtPc(mode).then(setV).catch(fail)}>{text}</button>
              ))}
            </div>
          </div>
        </section>
      )}

      {v.hasWebhook && (v.people.length > 0 || v.games.length > 0) && (
        <section className="tile hk">
          <h2 className="tile__title"><Icon name="search" size={17} /> {L("Отслеживаются", "Watching")}</h2>
          {v.people.map((p) => (
            <div key={p.id} className="setting">
              <span className="strong grow ellipsis"><Icon name="user" size={14} /> {p.name}</span>
              <button className="btn btn--ghost btn--small" onClick={() => save({ people: v.people.filter((x) => x.id !== p.id) })}>{L("Убрать", "Remove")}</button>
            </div>
          ))}
          {v.games.map((g) => (
            <div key={g.universeId} className="setting">
              <span className="strong grow ellipsis"><Icon name="games" size={14} /> {g.name}</span>
              <label className="hk__n">
                <span className="muted small">{L("онлайн больше", "players over")}</span>
                <NumStep value={g.players} step={10} placeholder="—"
                  onChange={(n) => save({ games: v.games.map((x) => (x.universeId === g.universeId ? { ...x, players: n } : x)) })} />
              </label>
              <button className="btn btn--ghost btn--small" onClick={() => save({ games: v.games.filter((x) => x.universeId !== g.universeId) })}>{L("Убрать", "Remove")}</button>
            </div>
          ))}
          <span className="muted small">{L("Добавить: правый клик по игре или кнопка «Следить в Discord» в профиле игрока.", "Add: right-click a game, or “Watch in Discord” on a player's profile.")}</span>
        </section>
      )}

      {v.hasWebhook && <Cloud v={v} setV={setV} busy={busy} run={run} signedIn={!!account} confirm={confirm} />}
    </>
  );
}

function SigninWarn({ signedIn }: { signedIn: boolean }) {
  const { L } = useStore();
  return (
    <div className="hk__warn pop">
      <Icon name="shield" size={18} />
      <div>
        <div className="strong">{L("Прочитай перед включением", "Read before turning this on")}</div>
        <ul>
          <li>{L("Вход шифруется на этом ПК (AES-256). В облаке шифр и ключ лежат отдельно; ключ Cloudflare никому не показывает. Утечка одного из них ничего не даёт.", "The sign-in is encrypted on this PC (AES-256). In the cloud the ciphertext and the key are kept apart; Cloudflare never shows the key. A leak of one of them gives nothing.")}</li>
          <li>{L("Но если взломают сам аккаунт Cloudflare — там есть и то, и другое. Для него нужен сложный пароль и двухфакторная защита.", "But if the Cloudflare account itself is hacked, both are there. Give it a strong password and two-factor sign-in.")}</li>
          <li>{L("Roblox может заметить вход из дата-центра и завершить этот сеанс — тогда облако напишет в Discord, а AniBlox обновит вход сам.", "Roblox may notice a sign-in from a data centre and end that session — the cloud will say so in Discord, and AniBlox renews it by itself.")}</li>
          <li>{L("Если что-то пошло не так: Roblox → Настройки → Безопасность → «Выйти из всех сеансов». Это сразу обнуляет любой украденный вход.", "If anything goes wrong: Roblox → Settings → Security → “Log out of all other sessions”. That kills any stolen sign-in at once.")}</li>
        </ul>
        {!signedIn && <div className="pad__error">{L("Сначала нужен вход в аккаунт Roblox в AniBlox.", "Sign in to Roblox in AniBlox first.")}</div>}
      </div>
    </div>
  );
}

function Cloud({ v, setV, busy, run, signedIn, confirm }: {
  v: HooksView; setV: (v: HooksView) => void; busy: string; run: (what: string, fn: () => Promise<unknown>) => Promise<void>;
  signedIn: boolean; confirm: (text: string) => Promise<boolean>;
}) {
  const { L, fail, toast } = useStore();
  const [token, setToken] = useState("");
  const [signin, setSignin] = useState(false);
  const [open, setOpen] = useState(false);
  // the switch moves at once; the cloud catches up in the background (or it flips back)
  const [want, setWant] = useState<boolean | null>(null);
  const shownOn = want ?? v.cloudSignin;
  const flip = (on: boolean) => {
    setWant(on);
    api.cloudSetSignin(on).then((x) => {
      setV(x);
      toast(on ? L("Облако теперь следит за друзьями", "The cloud now watches your friends") : L("Вход удалён из облака", "Sign-in removed from the cloud"), "ok");
    }).catch(fail).finally(() => setWant(null));
  };

  const connected = v.cloud && (
      <section className="tile hk hk--cloud">
        <h2 className="tile__title"><Icon name="globe" size={17} /> {L("Облако", "Cloud")} <span className="hk__on"><i />{L("работает", "running")}</span></h2>
        <p className="muted small">
          {shownOn
            ? L("Друзья, игроки и игры отслеживаются круглосуточно, даже когда ПК выключен.", "Friends, players and games are watched around the clock, even with the PC off.")
            : L("Игроки и игры отслеживаются круглосуточно. Друзья — только пока запущен AniBlox.", "Players and games are watched around the clock. Friends — only while AniBlox runs.")}
        </p>
        <label className={`hk__signin ${shownOn ? "hk__signin--on" : ""}`}>
          <Toggle on={shownOn} label={L("Дать облаку вход в Roblox", "Give the cloud the Roblox sign-in")} onChange={(on) => {
            if (want !== null) return;
            if (on) { setSignin(true); return; }
            flip(false);
          }} />
          <div>
            <div className="strong">{L("Друзья, даже когда ПК выключен", "Friends even with the PC off")}</div>
            <div className="muted small">{L("Требуется вход в Roblox", "Requires a Roblox sign-in")}</div>
          </div>
        </label>
        <button className="btn btn--danger" disabled={!!busy} onClick={async () => {
          if (!(await confirm(L("Отключить облако? Скрипт и всё, что он хранил (в том числе зашифрованный вход), удалится из твоего Cloudflare.", "Disconnect the cloud? The script and everything it stored (the encrypted sign-in too) is deleted from your Cloudflare.")))) return;
          await run("off", async () => { setV(await api.cloudDisconnect()); toast(L("Облако отключено, всё удалено", "Cloud disconnected, everything deleted"), "ok"); });
        }}>
          <Icon name="trash" size={15} /> {L("Отключить и удалить всё из облака", "Disconnect and delete everything")}
        </button>
      </section>
  );

  const steps: [string, string, string?][] = [
    [L("Зарегистрируйся в Cloudflare", "Sign up at Cloudflare"), L("бесплатно, карта не нужна. Подтверди почту из письма", "free, no card needed. Confirm your email from the letter"), "https://dash.cloudflare.com/sign-up"],
    [L("Откройте «Workers & Pages» один раз", "Open “Workers & Pages” once"), L("если запрашивается имя поддомена — введите любое и нажмите «Set up». Это включает Workers в аккаунте", "if a subdomain name is requested, enter any and click “Set up”. This turns Workers on for the account"), WORKERS_PAGE],
    [L("Откройте страницу токенов и нажмите «Create token»", "Open the tokens page and click “Create token”"), L("это «My Profile → API Tokens». В новом виде: «Settings → User settings → API credentials → API tokens»", "that's “My Profile → API Tokens”. In the newer view: “Settings → User settings → API credentials → API tokens”"), TOKENS_PAGE],
    ["Token name", L("впиши «AniBlox»", "type “AniBlox”")],
    [L("Внизу списка шаблонов нажмите «Start from scratch»", "Below the templates click “Start from scratch”"), L("шаблон не нужен", "no template needed")],
    [L("Выберите «Start with an Account policy»", "Pick “Start with an Account policy”"), L("не Zone и не User", "not Zone, not User")],
    [L("Ресурсы: «Include» → ваш аккаунт", "Resources: “Include” → the account"), L("в списке он один, обычно назван по адресу почты", "it's the only one, usually named after the email")],
    [L("Права: найдите и отметьте две строки", "Permissions: find and tick two rows"), L("«Workers Scripts» → Edit и «Workers KV Storage» → Edit. Больше ничего не отмечай", "“Workers Scripts” → Edit and “Workers KV Storage” → Edit. Nothing else")],
    [L("«Token expiration» и «Client IP address filtering» не трогай", "Leave “Token expiration” and “Client IP address filtering” as they are"), L("со сроком токен потом перестанет работать, а IP облака заранее неизвестен", "a token with an end date stops working later, and the cloud's IP isn't known in advance")],
    [L("«Continue to summary» → «Create token»", "“Continue to summary” → “Create token”"), L("в сводке должно быть ровно два права из шага 8", "the summary should list exactly the two permissions from step 8")],
    [L("Сразу скопируйте токен", "Copy the token right away"), L("он начинается с cfut_ и показывается один раз. Вставьте его ниже", "it starts with cfut_ and is shown only once. Paste it below")],
  ];


  return (
    <>
    {connected || <section className="tile hk hk--cloud">
      <h2 className="tile__title"><Icon name="globe" size={17} /> {L("Облако — когда ПК выключен", "Cloud — while the PC is off")}</h2>
      <p className="muted small">{L("Бесплатный скрипт в собственном аккаунте Cloudflare каждые 15 секунд проверяет Roblox и отправляет уведомления в Discord. Данные хранятся только в этом аккаунте.", "A free script in your own Cloudflare account checks Roblox every 15 seconds and posts to Discord. The data is stored only in that account.")}</p>
      <button className="btn hk__start" onClick={() => setOpen(true)}><Icon name="plus" size={15} /> {L("Подключить облако", "Connect the cloud")}</button>
    </section>}
      <GuideWindow open={open && !v.cloud} onClose={() => busy !== "cloud" && setOpen(false)} title={L("Облако — когда ПК выключен", "Cloud — while the PC is off")} icon="globe">
          <ol className="kguide__steps">
            {steps.map(([head, text, url], i) => (
              <li key={i} style={{ ["--i" as string]: i }}>
                <span className="kguide__num">{i + 1}</span>
                <span><span className="strong">{head}</span>{text && <span className="muted"> — {text}</span>}</span>
                {url && <button className="btn btn--ghost kguide__open" onClick={() => void openUrl(url).catch(fail)}>{L("Открыть", "Open")} ↗</button>}
              </li>
            ))}
          </ol>

          <label className={`hk__signin ${signin ? "hk__signin--on" : ""}`}>
            <Toggle on={signin} label={L("Дать облаку вход в Roblox", "Give the cloud the Roblox sign-in")} onChange={setSignin} />
            <div>
              <div className="strong">{L("Друзья, даже когда ПК выключен", "Friends even with the PC off")}</div>
              <div className="muted small">{L("Требуется вход в Roblox", "Requires a Roblox sign-in")}</div>
            </div>
          </label>
          {signin && <SigninWarn signedIn={signedIn} />}

          <form className="hk__row" onSubmit={(e) => {
            e.preventDefault();
            void run("cloud", async () => {
              setV(await api.cloudConnect(token, signin));
              setToken("");
              setSignin(false);
              setOpen(false);
              toast(L("Облако подключено — первые уведомления придут через пару минут", "Cloud connected — first notifications in a couple of minutes"), "ok");
            });
          }}>
            <input className="input grow" type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder={L("Токен Cloudflare", "Cloudflare token")} spellCheck={false} />
            <button className="btn" disabled={token.trim().length < 20 || !!busy || (signin && !signedIn)}>
              {busy === "cloud" ? L("Подключаю…", "Connecting…") : L("Подключить", "Connect")}
            </button>
          </form>
      </GuideWindow>
        <GuideWindow open={signin && v.cloud && !shownOn} onClose={() => setSignin(false)} title={L("Вход Roblox для облака", "Roblox sign-in for the cloud")} icon="shield">
          <SigninWarn signedIn={signedIn} />
          <div className="modal__btns">
            <button className="btn btn--ghost" onClick={() => setSignin(false)}>{L("Отмена", "Cancel")}</button>
            <button className="btn" disabled={!signedIn} onClick={() => { setSignin(false); flip(true); }}>{L("Включить", "Turn on")}</button>
          </div>
        </GuideWindow>
    </>
  );
}

// who and what is watched, shared with the game menu and profiles (to offer "stop watching")
let watched: HooksView | null = null;
const watchers = new Set<() => void>();
function setWatched(v: HooksView) {
  watched = v;
  watchers.forEach((f) => f());
}
export function useWatched(): HooksView | null {
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((x) => x + 1);
    watchers.add(f);
    if (!watched) void api.hooksGet().then(setWatched).catch(() => {});
    return () => void watchers.delete(f);
  }, []);
  return watched;
}
export const isWatchedGame = (v: HooksView | null, g: { placeId: number; universeId?: number }) =>
  !!v?.games.some((x) => x.placeId === g.placeId || (!!g.universeId && x.universeId === g.universeId));
export const isWatchedPerson = (v: HooksView | null, id: number) => !!v?.people.some((x) => x.id === id);

/** Stops watching a player or a game. */
/** Stops watching; returns how to put it back (for undo). */
export async function unwatchInDiscord(item: { personId?: number; game?: { placeId: number; universeId?: number } }): Promise<() => Promise<void>> {
  const v = await api.hooksGet();
  const people = item.personId ? v.people.filter((p) => p.id !== item.personId) : v.people;
  const games = item.game ? v.games.filter((g) => !isWatchedGame({ ...v, games: [g] }, item.game!)) : v.games;
  const next = await api.hooksSet(v.events, people, games);
  setWatched(next);
  return async () => {
    const now = await api.hooksGet();
    const back = await api.hooksSet(now.events, [...now.people, ...v.people.filter((p) => !now.people.some((x) => x.id === p.id))], [...now.games, ...v.games.filter((g) => !now.games.some((x) => x.universeId === g.universeId))]);
    setWatched(back);
  };
}

/** "Watch in Discord" for a player or a game (adds to the list in Settings → Discord). */
export async function watchInDiscord(item: { person?: { id: number; name: string }; game?: { universeId: number; placeId: number; name: string } }): Promise<HooksView> {
  const v = await api.hooksGet();
  if (!v.hasWebhook) throw new Error(document.documentElement.lang === "en" ? "Connect a webhook first: Settings → Discord" : "Сначала подключи вебхук: Настройки → Discord");
  const people = item.person && !v.people.some((p) => p.id === item.person!.id) ? [...v.people, item.person] : v.people;
  const games = item.game && !v.games.some((g) => g.universeId === item.game!.universeId) ? [...v.games, { ...item.game, players: 0 }] : v.games;
  const next = await api.hooksSet(v.events, people, games);
  setWatched(next);
  return next;
}
