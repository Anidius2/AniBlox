import { useEffect, useState } from "react";

/**
 * A number field with AniBlox's own − / + keys (the browser's tiny arrows are hidden).
 * `lazy`: a typed number is applied on Enter or when the field loses focus (for values that
 * are written to a file), the − / + keys apply at once.
 */
export function NumStep({ value, onChange, step = 1, min = 0, max = Infinity, placeholder, disabled, lazy }: {
  value: number;
  onChange: (n: number) => void;
  step?: number;
  min?: number;
  max?: number;
  placeholder?: string;
  disabled?: boolean;
  lazy?: boolean;
}) {
  const clamp = (n: number) => Math.min(max, Math.max(min, n));
  const set = (n: number) => onChange(clamp(n));
  const [text, setText] = useState(String(value || ""));
  useEffect(() => setText(String(value || "")), [value]);
  const commit = () => {
    const n = clamp(Number(text) || 0);
    setText(String(n || ""));
    if (n !== value) onChange(n);
  };
  return (
    <span className="numstep">
      <button type="button" className="numstep__btn" aria-label="−" disabled={disabled || value <= min} onClick={() => set((value || 0) - step)}>−</button>
      {lazy ? (
        <input className="input numstep__input" type="number" min={min} max={Number.isFinite(max) ? max : undefined} step={step} value={text} placeholder={placeholder} disabled={disabled}
          onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
      ) : (
        <input className="input numstep__input" type="number" min={min} max={Number.isFinite(max) ? max : undefined} step={step} value={value || ""} placeholder={placeholder} disabled={disabled}
          onChange={(e) => set(Number(e.target.value) || 0)} />
      )}
      <button type="button" className="numstep__btn" aria-label="+" disabled={disabled || value >= max} onClick={() => set((value || 0) + step)}>+</button>
    </span>
  );
}
