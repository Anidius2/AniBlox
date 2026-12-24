import { useEffect, useState } from "react";
import { api, type SiteStatus } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** Settings → Profile: the account proved on aniblox.pages.dev (needed for kept look pictures
 *  and, next, the public profile page). */
export function SiteProfile() {
  const { L, fail, toast, account } = useStore();
  const [st, setSt] = useState<SiteStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => void api.siteStatus().then(setSt).catch(() => {}), [account?.id]);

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

  return (
    <section className="tile">
      <div className="setting">
        <div className="setting__text">
          <span className="strong">{L("Аккаунт на сайте AniBlox", "Account on the AniBlox site")}</span>
          <span className="muted small">{!st?.signedIn
            ? L("Нужен вход в аккаунт Roblox в AniBlox.", "Requires signing in to Roblox in AniBlox.")
            : st.verified
              ? L(`${account?.displayName ?? ""} подтверждён. Картинки образов по ссылкам хранятся 90 дней, до 30 образов.`, `${account?.displayName ?? ""} is confirmed. Look pictures in links are kept for 90 days, up to 30 looks.`)
              : L("Подтверждение: на несколько секунд в описание профиля Roblox добавляется код, сайт его проверяет, затем описание возвращается прежним. Вход в Roblox не передаётся.", "Confirmation: a code is added to the Roblox profile's description for a few seconds, the site checks it, then the description is restored. The Roblox sign-in is never sent.")}</span>
        </div>
        {st?.signedIn && !st.verified && (
          <button className="btn" disabled={busy} onClick={() => void verify()}>{busy ? <span className="dots" /> : <><Icon name="check" size={15} /> {L("Подтвердить", "Confirm")}</>}</button>
        )}
        {st?.verified && (
          <button className="btn btn--ghost" onClick={() => void api.siteForget().then(setSt).catch(fail)}>{L("Отвязать", "Unlink")}</button>
        )}
      </div>
    </section>
  );
}
