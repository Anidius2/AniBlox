// AniBlox Setup window: intro → installing → done (or error).
(() => {
  const T = window.__TAURI__;
  const invoke = (cmd, args) => T.core.invoke(cmd, args);
  const win = T.window.getCurrentWindow();
  const $ = (id) => document.getElementById(id);
  const app = $("app");

  const ru = /^(ru|uk|be|kk)\b/i.test(navigator.language || "");
  document.documentElement.lang = ru ? "ru" : "en";
  const S = ru
    ? {
        sub: "Лаунчер Roblox для Windows", install: "Установить", update: (v) => `Обновить до ${v}`, reinstall: "Переустановить",
        installedChip: (v) => `Сейчас ${v}`, noAdmin: "Без админ-прав",
        noteFresh: "Установится для этого пользователя Windows. Ярлыки появятся на рабочем столе и в «Пуске».",
        noteRunning: "AniBlox сейчас открыт — на время установки он закроется.",
        installing: "Устанавливаю…", finishing: "Почти готово…",
        doneTitle: "Готово!", doneSub: (v) => `AniBlox ${v} установлен.`, launch: "Запустить AniBlox", close: "Закрыть",
        errTitle: "Не получилось", retry: "Попробовать снова",
        err: {
          "no-payload": "Это тестовая сборка установщика: внутри нет AniBlox.",
          write: "Не удалось распаковать установщик. Проверьте, что на диске C есть место.",
          run: "Windows не дала запустить установку. Возможно, её остановил антивирус.",
          verify: "Установка завершилась, но AniBlox не найден. Повторите попытку.",
          "not-found": "Установленный AniBlox не найден. Запустите его из «Пуска».",
          exit: (c) => `Установка прервалась (код ${c}). Повторите попытку.`,
        },
      }
    : {
        sub: "Roblox launcher for Windows", install: "Install", update: (v) => `Update to ${v}`, reinstall: "Reinstall",
        installedChip: (v) => `${v} installed`, noAdmin: "No admin rights needed",
        noteFresh: "Installs for this Windows user, with shortcuts on the desktop and in Start.",
        noteRunning: "AniBlox is open — it will close while it installs.",
        installing: "Installing…", finishing: "Almost done…",
        doneTitle: "You're all set!", doneSub: (v) => `AniBlox ${v} is installed.`, launch: "Launch AniBlox", close: "Close",
        errTitle: "Setup failed", retry: "Try again",
        err: {
          "no-payload": "This is a test build of Setup: there's no AniBlox inside.",
          write: "Couldn't unpack the installer. Check there's free space on drive C.",
          run: "Windows didn't let the installer start. An antivirus may have stopped it.",
          verify: "Setup finished, but AniBlox wasn't found. Please try again.",
          "not-found": "Couldn't find the installed AniBlox. Start it from the Start menu.",
          exit: (c) => `Setup stopped (code ${c}). Please try again.`,
        },
      };

  const play = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
  let info = { version: "", installed: null, running: false, passive: false };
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
    const el = $("note");
    el.className = "note" + (kind ? ` note--${kind}` : "");
    setText("note", text);
  }
  function chips(list) {
    $("chips").innerHTML = list.map(([t, hi]) => `<span class="chip${hi ? " chip--hi" : ""}">${t}</span>`).join("");
  }
  function buttons(list) {
    $("act").innerHTML = "";
    list.forEach(([label, fn, ghost], i) => {
      const b = document.createElement("button");
      b.className = "btn btn--big" + (ghost ? " btn--ghost" : "") + " swap";
      b.innerHTML = label;
      b.onclick = fn;
      $("act").append(b);
      if (i === 0) primary = fn;
    });
  }

  function intro() {
    app.dataset.state = "intro";
    const v = `v${info.version}`;
    setText("title", "AniBlox");
    setText("sub", S.sub);
    const label = !info.installed ? S.install : info.installed === info.version ? S.reinstall : S.update(v);
    chips([[v, true], ...(info.installed && info.installed !== info.version ? [[S.installedChip(`v${info.installed}`)]] : []), [S.noAdmin]]);
    buttons([[label, install]]);
    note(info.running ? S.noteRunning : S.noteFresh, info.running ? "warn" : "");
  }

  async function install() {
    app.dataset.state = "installing";
    note("");
    setText("status", S.installing);
    // the silent installer reports nothing, so the bar moves on a curve and jumps to the end when it's done
    let p = 0;
    const fill = $("fill"), pct = $("pct");
    const show = () => { fill.style.width = p + "%"; pct.textContent = Math.round(p) + "%"; };
    const timer = setInterval(() => {
      p += (93 - p) * 0.045;
      if (p > 80) setText("status", S.finishing);
      show();
    }, 110);
    try {
      await invoke("install");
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
    setText("sub", S.doneSub(`v${info.version}`));
    chips([]);
    buttons([[play + S.launch, launch], [S.close, () => win.close(), true]]);
    note("");
    burst();
    // the updater that started us opens AniBlox itself
    if (info.passive) setTimeout(() => win.close(), 1600);
  }

  function fail(code) {
    app.dataset.state = "error";
    setText("title", S.errTitle);
    setText("sub", S.sub);
    const m = /^exit:(-?\d+)$/.exec(code);
    chips([]);
    note(m ? S.err.exit(m[1]) : S.err[code] || code, "err");
    buttons([[S.retry, install]]);
  }

  async function launch() {
    try { await invoke("launch"); } catch (e) { note(S.err[String(e)] || String(e), "err"); }
  }

  function burst() {
    const box = $("burst");
    box.innerHTML = "";
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.random() * 0.4;
      const d = 120 + Math.random() * 70;
      const c = document.createElement("i");
      c.style.cssText = `--x:${Math.cos(a) * d}px;--y:${Math.sin(a) * d * 0.8}px;--r:${Math.random() * 360 - 180}deg;animation-delay:${Math.random() * 0.12}s;width:${8 + Math.random() * 10}px;height:${8 + Math.random() * 10}px;background:${["#e8e8e8", "#fff", "#777"][i % 3]}`;
      box.append(c);
    }
  }

  $("min").onclick = () => win.minimize();
  $("close").onclick = () => win.close();
  addEventListener("keydown", (e) => {
    if (e.key === "Enter" && app.dataset.state !== "installing") primary();
    if (e.key === "Escape" && app.dataset.state !== "installing") win.close();
  });
  // no right-click menu or reload: it's an installer, not a web page
  addEventListener("contextmenu", (e) => e.preventDefault());

  (async () => {
    try { info = await invoke("info"); } catch (_) {}
    intro();
    await (document.fonts ? document.fonts.ready : Promise.resolve());
    await win.show();
    setTimeout(() => {
      app.classList.add("ready");
      // the grid holds for a beat, then the logo cube slides out
      setTimeout(() => app.classList.add("popped"), 220);
    }, 1150);
    // started by AniBlox 0.1.3's updater (/P): no questions, it installs as soon as the cubes land
    if (info.passive) setTimeout(install, 1300);
  })();
})();
