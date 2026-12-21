/** A number field with AniBlox's own − / + keys (the browser's tiny arrows are hidden). */
export function NumStep({ value, onChange, step = 1, min = 0, placeholder }: {
  value: number;
  onChange: (n: number) => void;
  step?: number;
  min?: number;
  placeholder?: string;
}) {
  const set = (n: number) => onChange(Math.max(min, n));
  return (
    <span className="numstep">
      <button type="button" className="numstep__btn" aria-label="−" disabled={value <= min} onClick={() => set((value || 0) - step)}>−</button>
      <input className="input numstep__input" type="number" min={min} step={step} value={value || ""} placeholder={placeholder}
        onChange={(e) => set(Number(e.target.value) || 0)} />
      <button type="button" className="numstep__btn" aria-label="+" onClick={() => set((value || 0) + step)}>+</button>
    </span>
  );
}
