import { useEffect, useRef, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, type ProfileSettings, type SiteStatus } from "../api";
import { useStore } from "../store";
import { Toggle } from "../pages/SettingsParts";
import { Icon } from "./Icon";

/** Backgrounds of the profile page: the same set as on the site (u/u.css), as small previews. */
const BGS: { id: string; ru: string; en: string; css: string }[] = [
  { id: "aurora", ru: "Сияние", en: "Aurora", css: "radial-gradient(60% 70% at 15% 20%, #14b8a6cc, transparent 70%), radial-gradient(60% 70% at 90% 40%, #7c3aedcc, transparent 70%), radial-gradient(70% 60% at 50% 110%, #22c55e99, transparent 70%), #061018" },
  { id: "night", ru: "Ночь", en: "Night", css: "radial-gradient(1px 1px at 20% 30%, #fff, transparent), radial-gradient(1px 1px at 70% 20%, #fff, transparent), radial-gradient(1px 1px at 45% 70%, #fff, transparent), radial-gradient(70% 70% at 30% 10%, #1e3a8acc, transparent 70%), radial-gradient(60% 60% at 90% 80%, #312e81cc, transparent 70%), #05071a" },
  { id: "sunset", ru: "Закат", en: "Sunset", css: "radial-gradient(60% 60% at 20% 20%, #f97316aa, transparent 70%), radial-gradient(60% 60% at 85% 50%, #db2777aa, transparent 70%), linear-gradient(180deg, #1b1035, #4a1d4f 45%, #8a2f3c)" },
  { id: "ocean", ru: "Океан", en: "Ocean", css: "radial-gradient(60% 60% at 20% 20%, #0ea5e9aa, transparent 70%), radial-gradient(60% 60% at 85% 60%, #2dd4bfaa, transparent 70%), linear-gradient(180deg, #021626, #04344d 60%, #075a73)" },
  { id: "forest", ru: "Лес", en: "Forest", css: "radial-gradient(60% 60% at 20% 20%, #16a34aaa, transparent 70%), radial-gradient(60% 60% at 85% 60%, #65a30daa, transparent 70%), linear-gradient(180deg, #05110a, #0f2b18 60%, #1d4a26)" },
  { id: "neon", ru: "Неон", en: "Neon", css: "radial-gradient(60% 60% at 20% 20%, #ec4899cc, transparent 70%), radial-gradient(60% 60% at 85% 60%, #06b6d4cc, transparent 70%), radial-gradient(60% 60% at 40% 110%, #8b5cf6aa, transparent 70%), #0a0014" },
  { id: "candy", ru: "Конфета", en: "Candy", css: "radial-gradient(60% 60% at 20% 20%, #f9a8d4cc, transparent 70%), radial-gradient(60% 60% at 85% 60%, #c4b5fdcc, transparent 70%), linear-gradient(135deg, #3b1d3f, #2a2350 55%, #1b3150)" },
  { id: "ember", ru: "Угли", en: "Ember", css: "radial-gradient(60% 60% at 20% 20%, #dc2626cc, transparent 70%), radial-gradient(60% 60% at 85% 60%, #ea580ccc, transparent 70%), #120604" },
  { id: "mono", ru: "Графит", en: "Graphite", css: "radial-gradient(60% 60% at 30% 20%, #ffffff22, transparent 70%), linear-gradient(180deg, #0b0b0b, #1c1c1c)" },
];

/** Settings → Profile: the account proved on aniblox.pages.dev and the public profile page there. */
export function SiteProfile() {
  const { L, fail, toast, account, settings, update } = useStore();
  const [st, setSt] = useState<SiteStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const pushT = useRef(0);
  useEffect(() => void api.siteStatus().then(setSt).catch(() => {}), [account?.id]);
  const p = settings?.profile;

  const verify = async () => {
    setBusy(true);
    try {
      setSt(await api.siteVerify());
      toast(L("Аккаунт подтверждён", "Account confirmed"), "ok");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  // deletes the account's data on the site (keys, profile page, kept look pictures), then the key here
  const unlink = async () => {
    setBusy(true);
    try {
      window.clearTimeout(pushT.current);
      setSt(await api.siteForget());
      if (p?.public) await update({ profile: { ...p, public: false } }, { silent: true });
      toast(L("Аккаунт отвязан, данные на сайте удалены", "Account unlinked, its data on the site deleted"), "ok");
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  // the page follows the settings; quick clicks in a row make one update
  const change = (patch: Partial<ProfileSettings>) => {
    if (!p) return;
    void update({ profile: { ...p, ...patch } }, { silent: true }).then(() => {
      window.clearTimeout(pushT.current);
      pushT.current = window.setTimeout(() => {
        api.siteProfilePush()
          .then(() => patch.public !== undefined && toast(patch.public ? L("Профиль открыт", "The profile is public") : L("Профиль закрыт", "The profile is private"), "ok"))
          .catch(fail);
      }, 900);
    });
  };

  const link = account ? `https://aniblox.pages.dev/u/${account.name}` : "";
  const shows: [keyof ProfileSettings, string, string][] = [
    ["hours", L("Время в Roblox", "Time in Roblox"), L("Всего и за последние 7 дней", "In all and in the last 7 days")],
    ["top", L("Любимые игры по времени", "Most played games"), L("До 6 игр, в которые сыграно больше всего", "Up to 6 games played the most")],
    ["favs", L("Избранные игры", "Favourite games"), L("Закреплённые игры AniBlox, до 12", "Games pinned in AniBlox, up to 12")],
    ["recent", L("Последние сессии", "Recent sessions"), L("8 последних игр и когда они были", "The last 8 games and when")],
  ];

  return (
    <>
      <section className="tile">
        <div className="setting">
          <div className="setting__text">
            <span className="strong">{L("Аккаунт на сайте AniBlox", "Account on the AniBlox site")}</span>
            <span className="muted small">{!st?.signedIn
              ? L("Нужен вход в аккаунт Roblox в AniBlox.", "Requires signing in to Roblox in AniBlox.")
              : st.verified
                ? L(`${account?.displayName ?? ""} подтверждён. Картинки образов по ссылкам хранятся 90 дней, до 30 образов. «Отвязать» удаляет с сайта всё, что связано с аккаунтом.`, `${account?.displayName ?? ""} is confirmed. Look pictures in links are kept for 90 days, up to 30 looks. Unlink deletes everything tied to the account from the site.`)
                : L("Подтверждение: на несколько секунд торс аватара Roblox окрашивается в цвет-код, сайт его проверяет, затем цвета возвращаются. Вход в Roblox не передаётся.", "Confirmation: the Roblox avatar's torso takes a code colour for a few seconds, the site checks it, then the colours come back. The Roblox sign-in is never sent.")}</span>
          </div>
          {st?.signedIn && !st.verified && (
            <button className="btn" disabled={busy} onClick={() => void verify()}>{busy ? <span className="dots" /> : L("Подтвердить", "Confirm")}</button>
          )}
          {st?.verified && (
            <button className="btn btn--ghost" disabled={busy} onClick={() => void unlink()}>{busy ? <span className="dots" /> : L("Отвязать", "Unlink")}</button>
          )}
        </div>
      </section>

      {p && st?.verified && (
        <section className="tile">
          <div className="setting">
            <div className="setting__text">
              <span className="strong">{L("Публичный профиль", "Public profile")}</span>
              <span className="muted small">{L("Страница с аватаром, значками и выбранной активностью. Выключение удаляет её с сайта.", "A page with the avatar, badges and the chosen activity. Turning it off removes it from the site.")}</span>
            </div>
            <Toggle on={p.public} label="public profile" onChange={(v) => change({ public: v })} />
          </div>
          {p.public && (
            <>
              <div className="setting">
                <div className="setting__text">
                  <span className="strong ellipsis">{link.replace("https://", "")}</span>
                  <span className="muted small">{L("Время и игры обновляются после игры, не позже чем через 20 минут.", "Time and games update after a game, within 20 minutes.")}</span>
                </div>
<div className="pf-acts">
                <button className="btn btn--ghost btn--icon" title={L("Скопировать ссылку", "Copy link")} aria-label={L("Скопировать ссылку", "Copy link")}
                  onClick={() => void navigator.clipboard.writeText(link).then(() => toast(L("Ссылка скопирована", "Link copied"), "ok"))}><Icon name="link" size={16} /></button>
                <button className="btn" onClick={() => void openUrl(link).catch(fail)}><Icon name="external" size={15} /> {L("Открыть", "Open")}</button>
                </div>
              </div>
              {shows.map(([k, t, d]) => (
                <div className="setting" key={k}>
                  <div className="setting__text">
                    <span className="strong">{t}</span>
                    <span className="muted small">{d}</span>
                  </div>
                  <Toggle on={Boolean(p[k])} label={k} onChange={(v) => change({ [k]: v })} />
                </div>
              ))}
              <div className="setting setting--col">
                <span className="strong">{L("Фон страницы", "Page background")}</span>
                <div className="pbgs">
                  {BGS.map((b, i) => (
                    <button key={b.id} className={`pbgs__b ${p.bg === b.id ? "pbgs__b--on" : ""}`} style={{ background: b.css, ["--i" as string]: i }} onClick={() => change({ bg: b.id })}
                      aria-pressed={p.bg === b.id}><span>{L(b.ru, b.en)}</span></button>
                  ))}
                </div>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
