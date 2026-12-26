import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
// only the Latin and Cyrillic letters: the other alphabets were never shown
import "@fontsource/manrope/latin-400.css";
import "@fontsource/manrope/cyrillic-400.css";
import "@fontsource/manrope/latin-500.css";
import "@fontsource/manrope/cyrillic-500.css";
import "@fontsource/manrope/latin-600.css";
import "@fontsource/manrope/cyrillic-600.css";
import "@fontsource/manrope/latin-700.css";
import "@fontsource/manrope/cyrillic-700.css";
import "@fontsource/unbounded/latin-600.css";
import "@fontsource/unbounded/cyrillic-600.css";
import "@fontsource/unbounded/latin-800.css";
import "@fontsource/unbounded/cyrillic-800.css";
import "./styles.css";
import { StoreProvider } from "./store";
// each window loads only its own part: a pop-up or the in-game overlay doesn't carry the whole launcher
const App = lazy(() => import("./App").then((m) => ({ default: m.App })));
const Splash = lazy(() => import("./Splash").then((m) => ({ default: m.Splash })));
const Notify = lazy(() => import("./Notify").then((m) => ({ default: m.Notify })));
const Update = lazy(() => import("./Update").then((m) => ({ default: m.Update })));
const Tray = lazy(() => import("./Tray").then((m) => ({ default: m.Tray })));
const Overlay = lazy(() => import("./Overlay").then((m) => ({ default: m.Overlay })));
const OverlayNote = lazy(() => import("./OverlayNote").then((m) => ({ default: m.OverlayNote })));
import { installUiSounds } from "./sfx";
import { installSysUi } from "./sysui";

// feels like an app, not a web page: no browser context menu outside text fields
window.addEventListener("contextmenu", (e) => {
  if (!(e.target as HTMLElement).closest("input, textarea")) e.preventDefault();
});

installUiSounds();
// own hover hints and text-field menu instead of the browser's grey ones
installSysUi();

// one bundle, six windows (the sixth: the in-game overlay, #overlay): the launcher, the loading window (#splash), pop-ups (#notify), the update window (#update), the tray menu (#tray)
const hash = window.location.hash;
const splash = hash.startsWith("#splash");
const notify = hash === "#notify";
const update = hash === "#update";
const tray = hash === "#tray";
const overlay = hash === "#overlay";
// AniBlox's pop-ups over the game, where the overlay's settings put them
const ovnote = hash === "#ovnote";
if (notify) document.documentElement.classList.add("notify-window");
if (tray) document.documentElement.classList.add("tray-window");
if (overlay || ovnote) document.documentElement.classList.add("overlay-window");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <StoreProvider>
      <Suspense fallback={null}>{overlay ? <Overlay /> : ovnote ? <OverlayNote /> : tray ? <Tray /> : notify ? <Notify /> : update ? <Update /> : splash ? <Splash demo={hash === "#splash-demo"} /> : <App />}</Suspense>
    </StoreProvider>
  </React.StrictMode>,
);
