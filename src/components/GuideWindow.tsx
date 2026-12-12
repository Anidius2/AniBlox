import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePresence } from "../presence";
import { useStore } from "../store";
import { Icon } from "./Icon";

/** A glass window for step-by-step guides; opens and leaves with an animation. */
export function GuideWindow({ open, onClose, title, icon, children }: {
  open: boolean; onClose: () => void; title: string; icon: string; children: ReactNode;
}) {
  const { L } = useStore();
  const { shown, leaving } = usePresence(open, 240);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open, onClose]);
  if (!shown) return null;
  return createPortal(
    <div className={`modal guide ${leaving ? "is-leaving" : ""}`} role="dialog" aria-modal="true"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal__box guide__box">
        <div className="guide__head">
          <h2><Icon name={icon} size={19} /> {title}</h2>
          <button className="btn btn--ghost btn--icon" onClick={onClose} aria-label={L("Закрыть", "Close")}><Icon name="close" size={18} /></button>
        </div>
        <div className="guide__body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}
