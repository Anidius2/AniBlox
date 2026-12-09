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
import { installUiSounds } from "./sfx";

// feels like an app, not a web page: no browser context menu outside text fields
window.addEventListener("contextmenu", (e) => {
  if (!(e.target as HTMLElement).closest("input, textarea")) e.preventDefault();
});

installUiSounds();

// one bundle, four windows: the launcher, the loading window (#splash), pop-ups (#notify), the update window (#update)
const hash = window.location.hash;
const splash = hash.startsWith("#splash");
const notify = hash === "#notify";
const update = hash === "#update";
if (notify) document.documentElement.classList.add("notify-window");

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <StoreProvider>{notify ? <Notify /> : update ? <Update /> : splash ? <Splash demo={hash === "#splash-demo"} /> : <App />}</StoreProvider>
  </React.StrictMode>,
);
