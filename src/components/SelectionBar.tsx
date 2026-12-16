import { useEffect } from "react";
import { folderOf, pinAll } from "../library";
import { usePresence } from "../presence";
import { clearSelection, useSelection } from "../selection";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** Shown while games are picked with Ctrl: what can be done with all of them at once. */
export function SelectionBar() {
  const { L, settings, update, toast } = useStore();
  const picked = useSelection();
  const n = picked.size;
  const pres = usePresence(n > 0, 220);

  // Esc, or a click on an empty place, lets the games go (pages can change: the pick stays)
  useEffect(() => {
    if (!n) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && clearSelection();
    const down = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (e.button !== 0 || !t?.closest) return;
      if (t.closest(".gcard, .selbar, .ctx, .tab, .top, .fcard, .folder, .hcell, button, input, a")) return;
      clearSelection();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("pointerdown", down);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("pointerdown", down);
    };
  }, [n]);

  if (!pres.shown) return null;
  const games = [...picked.values()];
  const count = L(`Выбрано: ${n}`, `${n} picked`);
  return (
    <div className={`selbar ${pres.leaving ? "selbar--out" : ""}`}>
      <span className="selbar__n"><b>{count}</b><span className="muted small">{L("тащи любую из них — поедут все", "drag any of them — they all go")}</span></span>
      <button className="btn btn--small" disabled={n < 1} onClick={() => {
        if (!settings) return;
        const p = folderOf(settings, games, L);
        void update({ folders: p.folders }, { label: L(`Папка из ${n} игр`, `Folder of ${n} games`) });
        clearSelection();
      }}><Icon name="folder" size={14} /> {L("В новую папку", "Into a new folder")}</button>
      <button className="btn btn--ghost btn--small" onClick={() => {
        if (!settings) return;
        const p = pinAll(settings, games);
        if (!p.fit) return toast(L("На главной нет свободного места", "No free place on Home"), "error");
        void update({ homeSlots: p.homeSlots }, { label: L(`На главной: ${p.fit} из ${n}`, `On Home: ${p.fit} of ${n}`) });
        clearSelection();
      }}><Icon name="pin" size={14} /> {L("На главную", "To Home")}</button>
      <button className="btn btn--ghost btn--icon" aria-label={L("Снять выбор", "Clear")} title={L("Снять выбор (Esc)", "Clear (Esc)")} onClick={clearSelection}><Icon name="close" size={15} /></button>
    </div>
  );
}
