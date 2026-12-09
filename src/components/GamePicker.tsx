import { useEffect, useRef, useState } from "react";
import { api, type GameBinding, type SearchHit } from "../api";
import { useStore } from "../store";
import { Icon } from "./Icon";

/**
 * Picks the games that start with one flag profile: search like on the Games tab,
 * a click adds or removes a game. A game can belong to one profile only — picking it
 * here moves it from the other one.
 */
export function GamePicker({ profile, games, onSave, onClose }: {
  profile: string;
  games: GameBinding[];
  onSave: (games: GameBinding[]) => void;
  onClose: () => void;
}) {
  const { L } = useStore();
  const [query, setQuery] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<GameBinding[]>(games.filter((g) => g.profile === profile));
  const seq = useRef(0);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return setHits([]);
    const n = ++seq.current;
    setBusy(true);
    const timer = setTimeout(() => {
      api.searchGames(q)
        .then((r) => n === seq.current && setHits(r))
        .catch(() => n === seq.current && setHits([]))
        .finally(() => n === seq.current && setBusy(false));
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  const has = (u: number) => picked.some((g) => g.universeId === u);
  const owner = (u: number) => games.find((g) => g.universeId === u && g.profile !== profile)?.profile;
  const toggle = (h: SearchHit) =>
    setPicked((p) => has(h.universeId)
      ? p.filter((g) => g.universeId !== h.universeId)
      : [...p, { profile, universeId: h.universeId, placeId: h.placeId, name: h.name, icon: h.icon }]);

  const done = () => {
    const ids = new Set(picked.map((g) => g.universeId));
    onSave([...games.filter((g) => g.profile !== profile && !ids.has(g.universeId)), ...picked]);
  };

  return (
    <div className="modal" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal__box picker" onClick={(e) => e.stopPropagation()}>
        <div className="picker__head">
          <h2>{L("Игры с профилем", "Games with profile")} «{profile}»</h2>
          <p className="muted small">{L("Когда заходишь в эти игры, включается этот профиль.", "Joining these games switches to this profile.")}</p>
        </div>

        {picked.length > 0 && (
          <div className="picker__chosen">
            {picked.map((g) => (
              <button key={g.universeId} className="gchip" title={L("Убрать", "Remove")}
                onClick={() => setPicked((p) => p.filter((x) => x.universeId !== g.universeId))}>
                {g.icon ? <img src={g.icon} alt="" /> : <Icon name="games" size={14} />}
                <span className="ellipsis">{g.name}</span>
                <Icon name="close" size={12} />
              </button>
            ))}
          </div>
        )}

        <label className="search">
          <Icon name="search" size={16} />
          <input className="input" autoFocus value={query} placeholder={L("Найти игру", "Find a game")} onChange={(e) => setQuery(e.target.value)} />
        </label>

        <div className="picker__list">
          {hits.map((h) => {
            const on = has(h.universeId);
            const other = !on ? owner(h.universeId) : undefined;
            return (
              <button key={h.universeId} className={`prow ${on ? "prow--on" : ""}`} onClick={() => toggle(h)}>
                <span className="prow__art">{h.icon ? <img src={h.icon} alt="" /> : <Icon name="games" size={18} />}</span>
                <span className="prow__text">
                  <span className="ellipsis strong">{h.name}</span>
                  <span className="muted small ellipsis">{other ? L(`сейчас в профиле «${other}»`, `now in “${other}”`) : h.creator}</span>
                </span>
                <span className="prow__mark">{on && <Icon name="check" size={16} />}</span>
              </button>
            );
          })}
          {busy && <div className="loading"><span /><span /><span /></div>}
          {!busy && query.trim().length >= 2 && hits.length === 0 && <p className="empty">{L("Ничего не нашлось", "Nothing found")}</p>}
        </div>

        <div className="modal__btns">
          <button className="btn btn--ghost" onClick={onClose}>{L("Отмена", "Cancel")}</button>
          <button className="btn" onClick={done}>{L("Готово", "Done")}</button>
        </div>
      </div>
    </div>
  );
}
