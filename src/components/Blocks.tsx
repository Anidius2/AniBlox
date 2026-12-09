/**
 * Decorative tilted blocks — the AniBlox motif. Pure CSS shapes, no images.
 * `live`: the launcher background — the blocks drift slowly, lean towards the mouse
 * and turn a little on every tab change; a soft glow wanders behind them.
 */
export function Blocks({ className = "", live = false, page = 0 }: { className?: string; live?: boolean; page?: number }) {
  return (
    <div className={`blocks ${live ? "blocks--live" : ""} ${className}`} aria-hidden="true" style={live ? { ["--turn" as string]: page } : undefined}>
      {live && <i className="blocks__glow" />}
      <i className="blocks__b blocks__b--1" />
      <i className="blocks__b blocks__b--2" />
      <i className="blocks__b blocks__b--3" />
      <i className="blocks__b blocks__b--4" />
      {live && <i className="blocks__b blocks__b--5" />}
      {live && <i className="blocks__b blocks__b--6" />}
    </div>
  );
}

/** AniBlox mark: four blocks, one popped out — our own sign, not Roblox's. */
export function Brandmark({ big = false }: { big?: boolean }) {
  return (
    <span className={`brandmark ${big ? "brandmark--big" : ""}`} aria-hidden="true">
      <i /><i /><i /><i />
    </span>
  );
}
