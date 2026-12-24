import type { ReactNode } from "react";
import type { Entry } from "../catalogModel";
import { kindName } from "../catalogModel";
import { Icon } from "./Icon";
import { useStore } from "../store";

/** A catalog card: the plate (picture, name, author, what it changes) and, apart from it, the
 *  buttons. Once installed, a tick covers the plate; the buttons stay. */
export function CatalogCard({ e, installed, on, glow, open, onOpen, onMenu, delay, children }: {
  e: Entry;
  installed: boolean;
  on: boolean;
  glow?: boolean;
  open: boolean;
  onOpen: () => void;
  onMenu?: (ev: React.MouseEvent) => void;
  delay: number;
  children: ReactNode;
}) {
  const { L, settings } = useStore();
  const ru = settings?.lang !== "en";
  const m = e.mod;
  const name = L(m.nameRu || m.name, m.name);
  const desc = L(m.descriptionRu || m.description, m.description);
  return (
    <article data-mod={e.key} className={`catc ${on ? "catc--on" : ""} ${glow ? "catc--glow" : ""}`} style={{ animationDelay: `${delay}ms` }} onContextMenu={onMenu}>
      <div className={`catc__plate ${installed ? "catc__plate--done" : ""}`}>
        <button className="catc__img" onClick={onOpen} aria-label={name}>
          {m.thumbnail ? <img src={m.thumbnail} alt="" loading="lazy" onError={(ev) => (ev.currentTarget.style.visibility = "hidden")} /> : <Icon name="mods" size={28} />}
        </button>
        <div className="catc__body">
          <b className="catc__name" title={name}>{name}</b>
          <span className="muted small catc__by" title={L(`Источник: ${m.source}`, `Source: ${m.source}`)}>{m.author || m.source}</span>
          <span className="catc__kinds">
            {e.partOf && <span className="catc__kind catc__kind--part">{L("Только", "Only")} {kindName(e.kinds[0], ru).toLowerCase()}</span>}
            {!e.partOf && e.kinds.map((k) => <span key={k} className="catc__kind">{kindName(k, ru)}</span>)}
          </span>
          {desc && !e.partOf && <p className={`small catc__desc ${open ? "catc__desc--open" : ""}`} onClick={onOpen}>{desc}</p>}
        </div>
        <span className="catc__tick" aria-hidden={!installed}><Icon name="check" size={30} /></span>
      </div>
      <div className="catc__act">{children}</div>
    </article>
  );
}
