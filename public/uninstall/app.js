// AniBlox uninstaller window: question → removing → done (or error).
(() => {
  // this page is plain files (no bundler), so it talks to AniBlox through Tauri's own bridge
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const win = (action) => invoke("un_window", { action }).catch(() => {});
  const $ = (id) => document.getElementById(id);
  const app = $("app");

  const ru = /^(ru|uk|be|kk)\b/i.test(navigator.language || "");
  document.documentElement.lang = ru ? "ru" : "en";
  const S = ru
    ? {
        title: "Удалить AniBlox?", sub: "Лаунчер уберётся с этого компьютера.",
        opt: "Удалить и настройки с Roblox", counting: "Считаю размер…", size: (s) => `Моды, флаги и скачанный Roblox · ${s}`,
        keep: "Настройки, моды и Roblox останутся — пригодятся, если вернёшься.",
        wipe: "Всё, что связано с AniBlox, удалится насовсем.",
        running: "AniBlox сейчас открыт — он закроется.",
        remove: "Удалить", cancel: "Отмена", removingTitle: "Удаление", removingSub: "Пара секунд.", removing: "Удаляю…", finishing: "Убираю следы…",
        doneTitle: "AniBlox удалён", doneKept: "Настройки и Roblox остались в папке AniBlox.", doneAll: "Всё убрано.",
        doneNote: "Ссылки «Играть» на сайте Roblox снова открывают обычный Roblox.", close: "Закрыть",
        errTitle: "Не получилось", retry: "Попробовать снова",
        err: {
          missing: "Файлы AniBlox не найдены — вероятно, он уже удалён.",
          roblox: "Закройте Roblox: его файлы сейчас заняты.",
          run: "Windows не дала запустить удаление. Возможно, его остановил антивирус.",
          verify: "Удаление закончилось, но AniBlox остался на месте. Повторите попытку.",
          exit: (c) => `Удаление прервалось (код ${c}). Повторите попытку.`,
        },
        units: ["Б", "КБ", "МБ", "ГБ"],
      }
    : {
        title: "Uninstall AniBlox?", sub: "The launcher will be removed from this PC.",
        opt: "Also delete settings and Roblox", counting: "Counting…", size: (s) => `Mods, flags and the downloaded Roblox · ${s}`,
        keep: "Settings, mods and Roblox stay, in case you come back.",
        wipe: "Everything AniBlox kept will be deleted for good.",
        running: "AniBlox is open — it will close.",
        remove: "Uninstall", cancel: "Cancel", removingTitle: "Uninstalling", removingSub: "Just a few seconds.", removing: "Uninstalling…", finishing: "Cleaning up…",
        doneTitle: "AniBlox is gone", doneKept: "Settings and Roblox stay in the AniBlox folder.", doneAll: "Everything is cleaned up.",
        doneNote: "“Play” on the Roblox website opens the regular Roblox again.", close: "Close",
        errTitle: "Uninstall failed", retry: "Try again",
        err: {
          missing: "AniBlox's files weren't found — it looks already uninstalled.",
          roblox: "Close Roblox first: its files are in use.",
          run: "Windows didn't let the uninstaller start. An antivirus may have stopped it.",
          verify: "Uninstall finished, but AniBlox is still there. Please try again.",
          exit: (c) => `Uninstall stopped (code ${c}). Please try again.`,
        },
        units: ["B", "KB", "MB", "GB"],
      };

  let info = { version: "", installed: true, running: false, dataPath: "" };
  let wipe = false;
  let primary = () => {};

  function setText(id, text) {
    const el = $(id);
    if (el.textContent === text) return;
    el.textContent = text;
    el.classList.remove("swap");
    void el.offsetWidth;
    el.classList.add("swap");
  }
  function note(text, kind) {
    $("note").className = "note" + (kind ? ` note--${kind}` : "");
    setText("note", text);
  }
  function chips(list) {
    $("chips").innerHTML = list.map(([t, hi]) => `<span class="chip${hi ? " chip--hi" : ""}">${t}</span>`).join("");
  }
  function buttons(list) {
    $("act").innerHTML = "";
    list.forEach(([label, fn, kind], i) => {
      const b = document.createElement("button");
      b.className = "btn btn--big swap" + (kind ? ` btn--${kind}` : "");
      b.textContent = label;
      b.onclick = fn;
      $("act").append(b);
      if (i === 0) primary = fn;
    });
  }
  function size(n) {
    let i = 0;
    while (n >= 1024 && i < S.units.length - 1) { n /= 1024; i++; }
    const v = i >= 2 ? n.toFixed(1).replace(/\.0$/, "") : Math.round(n);
    return `${ru ? String(v).replace(".", ",") : v} ${S.units[i]}`;
  }

  function optNote() {
    if (info.running) return note(S.running, "warn");
    note(wipe ? S.wipe : S.keep, wipe ? "err" : "");
  }

  function intro() {
    app.dataset.state = "intro";
    setText("title", S.title);
    setText("sub", S.sub);
    chips([[`v${info.version}`, true]]);
    $("optTitle").textContent = S.opt;
    buttons([[S.remove, remove, "danger"], [S.cancel, () => win("close"), "ghost"]]);
    optNote();
  }

  $("opt").onclick = () => {
    wipe = !wipe;
    $("opt").setAttribute("aria-checked", String(wipe));
    optNote();
  };

  async function remove() {
    app.dataset.state = "removing";
    setText("title", S.removingTitle);
    setText("sub", S.removingSub);
    note("");
    setText("status", S.removing);
    let p = 0;
    const fill = $("fill"), pct = $("pct");
    const show = () => { fill.style.width = p + "%"; pct.textContent = Math.round(p) + "%"; };
    const timer = setInterval(() => {
      p += (93 - p) * 0.06;
      if (p > 75) setText("status", S.finishing);
      show();
    }, 110);
    try {
      // a moment for the cubes to start trembling before the window gets busy
      await new Promise((r) => setTimeout(r, 450));
      await invoke("un_run", { removeData: wipe });
      clearInterval(timer);
      p = 100; show();
      setTimeout(done, 380);
    } catch (e) {
      clearInterval(timer);
      fail(String(e));
    }
  }

  function done() {
    app.dataset.state = "done";
    setText("title", S.doneTitle);
    setText("sub", wipe ? S.doneAll : S.doneKept);
    chips([]);
    buttons([[S.close, () => win("close")]]);
    note(S.doneNote);
  }

  function fail(code) {
    app.dataset.state = "error";
    setText("title", S.errTitle);
    setText("sub", "");
    const m = /^exit:(-?\d+)$/.exec(code);
    chips([]);
    note(m ? S.err.exit(m[1]) : S.err[code] || code, "err");
    buttons(code === "missing" ? [[S.close, () => win("close")]] : [[S.retry, remove, "danger"], [S.cancel, () => win("close"), "ghost"]]);
  }

  $("min").onclick = () => win("minimize");
  $("close").onclick = () => win("close");
  addEventListener("keydown", (e) => {
    if (app.dataset.state === "removing") return;
    if (e.key === "Enter") primary();
    if (e.key === "Escape") win("close");
  });
  addEventListener("contextmenu", (e) => e.preventDefault());

  (async () => {
    try { info = await invoke("un_info"); } catch (_) {}
    if (!info.installed) fail("missing"); else intro();
    $("optSize").textContent = S.counting;
    invoke("un_data_size").then((n) => { $("optSize").textContent = S.size(size(n)); }).catch(() => { $("optSize").textContent = ""; });
    await (document.fonts ? document.fonts.ready : Promise.resolve());
    await win("show");
    setTimeout(() => {
      app.classList.add("ready");
      // the grid holds for a beat, then the logo cube slides out
      setTimeout(() => app.classList.add("popped"), 220);
    }, 1150);
  })();
})();
