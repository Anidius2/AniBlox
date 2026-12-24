import React from "react";
import ReactDOM from "react-dom/client";
import "@fontsource/manrope/400.css";
import "@fontsource/manrope/500.css";
import "@fontsource/manrope/600.css";
import "@fontsource/manrope/700.css";
import "@fontsource/unbounded/600.css";
import "@fontsource/unbounded/800.css";
import "./styles.css";
import { StoreProvider } from "./store";
import { App } from "./App";
import { Splash } from "./Splash";
import { Notify } from "./Notify";
import { Update } from "./Update";
import { Tray } from "./Tray";
import { Overlay } from "./Overlay";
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
if (notify) document.documentElement.classList.add("notify-window");
if (tray) document.documentElement.classList.add("tray-window");
if (overlay) document.documentElement.classList.add("overlay-window");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <StoreProvider>{overlay ? <Overlay /> : tray ? <Tray /> : notify ? <Notify /> : update ? <Update /> : splash ? <Splash demo={hash === "#splash-demo"} /> : <App />}</StoreProvider>
  </React.StrictMode>,
);
