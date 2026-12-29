import { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { api, errText, type GameInfo, type LaunchState, type Phase } from "./api";
import { phaseText, useStore } from "./store";
import { Blocks, Brandmark } from "./components/Blocks";

const demoSteps: Array<[Phase, number | null]> = [
  ["check", null], ["download", 0.15], ["download", 0.45], ["download", 0.8], ["extract", 0.5],
  ["flags", null], ["start", null], ["done", 1],
];

/** The loading window: shows while AniBlox updates and starts Roblox, in the chosen theme. */
export function Splash({ demo }: { demo: boolean }) {
  const { launch, settings, t, L, splashImage } = useStore();
  const [fake, setFake] = useState<LaunchState | null>(null);
  const [demoGame, setDemoGame] = useState<GameInfo | null>(null);

  useEffect(() => {
    if (!demo) return;
    api.gameInfo(1818).then(setDemoGame).catch(() => {});
    let i = 0;
    const timer = setInterval(() => {
      const [phase, progress] = demoSteps[i % demoSteps.length];
      setFake({ phase, progress, game: null, error: null, fromLink: true });
      i++;
    }, 900);
    return () => clearInterval(timer);
  }, [demo]);

  const state = demo ? fake ?? { phase: "check" as Phase, progress: null, game: null, error: null, fromLink: true } : launch;
  const game = demo ? demoGame : state.game;
  const style = settings?.splashStyle ?? "cover";
  const close = () => void getCurrentWindow().destroy();
  // the cross and "Cancel" stop the launch itself, not just this window
  const cancel = () => {
    if (demo || err || state.phase === "done") return close();
    void api.launchCancel().finally(close);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") cancel(); };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  const err = state.phase === "error";
  const pct = state.progress != null ? Math.round(state.progress * 100) : null;

  if (!settings) return <div className="splash" />;

  return (
    <div className={`splash splash--${style} ${err ? "splash--error" : ""} ${splashImage ? "splash--image" : ""}`} data-tauri-drag-region
      style={splashImage ? { backgroundImage: `url(${splashImage})` } : undefined}>
      <Blocks className="splash__blocks" />
      <button className="splash__x" aria-label={t("splash.close")} title={L("Отменить запуск (Esc)", "Cancel the launch (Esc)")} onClick={cancel}>
        <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M1.5 1.5l9 9M10.5 1.5l-9 9" stroke="currentColor" strokeWidth="1.5" /></svg>
      </button>

      <div className="splash__main" data-tauri-drag-region>
        {style === "cover" && (
          <div className="splash__art" data-tauri-drag-region>
            {game?.icon ? <img src={game.icon} alt="" /> : <Brandmark big />}
          </div>
        )}
        <div className="splash__text" data-tauri-drag-region>
          <div className="splash__brand" data-tauri-drag-region>
            <Brandmark /> AniBlox
          </div>
          {err ? (
            <>
              <h2>{t("phase.error")}</h2>
              <p className="splash__err">{errText(state.error)}</p>
            </>
          ) : (
            <>
              {demo && <span className="splash__kicker">{t("splash.demo")}</span>}
              {game?.name ? (
                <>
                  {!demo && <span className="splash__kicker">{t("splash.joining")}</span>}
                  <h2 className="ellipsis">{game.name}</h2>
                  {game.creator && <span className="splash__by ellipsis">by {game.creator}</span>}
                </>
              ) : (
                <h2>{state.fromLink ? t("splash.game") : t("splash.app")}</h2>
              )}
            </>
          )}
        </div>
      </div>

      {err ? (
        <div className="splash__actions">
          <button className="btn" onClick={() => void api.openLauncher().then(close)}>{t("splash.retry")}</button>
          <button className="btn btn--ghost" onClick={close}>{t("splash.close")}</button>
        </div>
      ) : (
        <div className="splash__bottom" data-tauri-drag-region>
          <div className="splash__status" data-tauri-drag-region>
            <span>{phaseText(t, state) || t("phase.check")}</span>
            {state.phase !== "done" && <button className="splash__cancel" onClick={cancel}>{L("Отменить", "Cancel")}</button>}
          </div>
          <div className={`bar ${pct == null && state.phase !== "done" ? "bar--busy" : ""}`}>
            <div className="bar__fill" style={{ width: `${pct ?? (state.phase === "done" ? 100 : 35)}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}
