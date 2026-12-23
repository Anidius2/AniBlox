import { useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { GuideWindow } from "./GuideWindow";
import { Icon } from "./Icon";

/**
 * First start: AniBlox asks before it takes over Roblox's links and shortcuts (a change to
 * the system, so never silently). Closing the window without an answer asks again next time.
 */
export function LinksAsk() {
  const { settings, status, update, L, toast } = useStore();
  const [closed, setClosed] = useState(false);
  const [busy, setBusy] = useState(false);
  // test builds never take links: they'd point at a program that only runs with the dev server
  const open = !!settings && !!status && !settings.linksAsked && !status.test && !closed;

  const answer = async (on: boolean) => {
    setBusy(true);
    try {
      if (on) await api.setLinkHandler(true);
      await update({ handleLinks: on, linksAsked: true }, { silent: true });
      setClosed(true);
      if (on) toast(L("Roblox теперь запускается через AniBlox", "Roblox now starts through AniBlox"), "ok");
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };

  return (
    <GuideWindow open={open} onClose={() => setClosed(true)} icon="link" title={L("Запускать Roblox через AniBlox?", "Start Roblox through AniBlox?")}>
      <p className="muted">
        {L(
          "Тогда кнопка «Играть» на сайте Roblox и ярлыки Roblox на рабочем столе и в «Пуске» будут открывать игру через AniBlox — с твоими флагами, модами и статусом в Discord.",
          "Then “Play” on the Roblox website and the Roblox shortcuts on your desktop and in Start open the game through AniBlox — with your flags, mods and Discord status.",
        )}
      </p>
      <ul className="linksask">
        <li><Icon name="check" size={14} />{L("Можно выключить в любой момент в настройках", "You can turn it off any time in Settings")}</li>
        <li><Icon name="check" size={14} />{L("При удалении AniBlox всё вернётся обычному Roblox", "Uninstalling AniBlox gives everything back to the regular Roblox")}</li>
      </ul>
      <div className="linksask__act">
        <button className="btn" disabled={busy} onClick={() => void answer(true)}>{L("Да, через AniBlox", "Yes, through AniBlox")}</button>
        <button className="btn btn--ghost" disabled={busy} onClick={() => void answer(false)}>{L("Нет, не трогать", "No, leave them")}</button>
      </div>
    </GuideWindow>
  );
}
