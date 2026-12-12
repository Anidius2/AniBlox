import { useEffect, useRef, useState } from "react";

/**
 * Keeps something on screen a little longer after it is closed, so it can play its leaving
 * animation. `value` is what's shown (null/false = closed). Returns the last shown value
 * (kept during the exit) and whether it is leaving now.
 */
export function usePresence<T>(value: T | null | false | undefined, ms = 220): { shown: T | null; leaving: boolean } {
  const [shown, setShown] = useState<T | null>(value || null);
  const [leaving, setLeaving] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    window.clearTimeout(timer.current);
    if (value) {
      setShown(value);
      setLeaving(false);
    } else if (shown != null) {
      setLeaving(true);
      timer.current = window.setTimeout(() => {
        setShown(null);
        setLeaving(false);
      }, ms);
    }
    return () => window.clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return { shown, leaving };
}

/**
 * Closes a popup on any press outside it (also when that press starts a drag), on Escape,
 * on scrolling and when the window loses focus.
 */
export function useOutsideClose(open: boolean, el: React.RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (el.current && el.current.contains(e.target as Node)) return;
      close();
    };
    const key = (e: KeyboardEvent) => e.key === "Escape" && close();
    const wheel = (e: Event) => {
      if (el.current && el.current.contains(e.target as Node)) return;
      close();
    };
    // the press that opened it is already over; start listening on the next tick
    const t = window.setTimeout(() => {
      window.addEventListener("pointerdown", down, true);
      window.addEventListener("wheel", wheel, true);
    }, 0);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", close);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("wheel", wheel, true);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", close);
    };
  }, [open, el, close]);
}
