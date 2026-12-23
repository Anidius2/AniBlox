// AniBlox update window: installs the downloaded version silently, then starts it.
(() => {
  const invoke = (cmd, args) => window.__TAURI_INTERNALS__.invoke(cmd, args);
  const win = (action) => invoke("up_window", { action }).catch(() => {});
  const $ = (id) => document.getElementById(id);
  const app = $("app");

  const ru = /^(ru|uk|be|kk)\b/i.test(navigator.language || "");
  document.documentElement.lang = ru ? "ru" : "en";
  const S = ru
    ? {
        title: "Обновление", sub: "Ставлю новую версию AniBlox.", installing: "Устанавливаю…", finishing: "Почти готово…",
        doneTitle: "Готово!", doneSub: (v) => `AniBlox ${v} — запускаю.`, errTitle: "Не получилось",
        retry: "Ещё раз", site: "Скачать с сайта", close: "Закрыть",
        err: {
          missing: "Скачанный установщик не найден. Откройте AniBlox и обновите ещё раз.",
          run: "Windows не дала запустить установку. Возможно, её остановил антивирус.",
          verify: "Установка закончилась, но версия не сменилась. Повторите попытку.",
          "not-found": "AniBlox не найден. Запустите его из «Пуска».",
          exit: (c) => `Установка прервалась (код ${c}). Повторите попытку.`,
        },
      }
    : {
        title: "Updating", sub: "Installing the new AniBlox.", installing: "Installing…", finishing: "Almost done…",
        doneTitle: "Done!", doneSub: (v) => `AniBlox ${v} — starting it.`, errTitle: "Update failed",
        retry: "Retry", site: "Get it from the site", close: "Close",
        err: {
          missing: "The downloaded installer is gone. Open AniBlox and update again.",
          run: "Windows didn't let the installer start. An antivirus may have stopped it.",
          verify: "Setup finished, but the version didn't change. Please try again.",
          "not-found": "Couldn't find AniBlox. Start it from the Start menu.",
          exit: (c) => `Setup stopped (code ${c}). Please try again.`,
        },
      };

  let info = { from: "", to: "" };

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
  function chips() {
    const c = [];
    if (info.from) c.push(`<span class="chip">v${info.from}</span>`);
    if (info.to) c.push(`<span class="chip chip--hi">→ v${info.to}</span>`);
    $("chips").innerHTML = c.join("");
  }
  function buttons(list) {
    $("act").innerHTML = "";
    list.forEach(([label, fn, ghost]) => {
      const b = document.createElement("button");
      b.className = "btn btn--big swap" + (ghost ? " btn--ghost" : "");
      b.textContent = label;
      b.onclick = fn;
      $("act").append(b);
    });
  }

  async function install() {
    app.dataset.state = "installing";
    setText("title", S.title);
    setText("sub", S.sub);
    chips();
    note("");
    setText("status", S.installing);
    let p = 0;
    const fill = $("fill"), pct = $("pct");
    const show = () => { fill.style.width = p + "%"; pct.textContent = Math.round(p) + "%"; };
    const timer = setInterval(() => {
      p += (93 - p) * 0.05;
      if (p > 80) setText("status", S.finishing);
      show();
    }, 110);
    try {
      await invoke("up_run");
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
    setText("sub", S.doneSub(info.to ? `v${info.to}` : ""));
    burst();
    setTimeout(() => invoke("up_launch").catch((e) => fail(String(e))), 1300);
  }

  function fail(code) {
    app.dataset.state = "error";
    setText("title", S.errTitle);
    setText("sub", "");
    const m = /^exit:(-?\d+)$/.exec(code);
    note(m ? S.err.exit(m[1]) : S.err[code] || code, "err");
    buttons(code === "missing" || code === "not-found"
      ? [[S.site, () => { invoke("up_site"); win("close"); }], [S.close, () => win("close"), true]]
      : [[S.retry, install], [S.site, () => { invoke("up_site"); win("close"); }, true]]);
  }

  function burst() {
    const box = $("burst");
    box.innerHTML = "";
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + Math.random() * 0.4;
      const d = 110 + Math.random() * 60;
      const c = document.createElement("i");
      c.style.cssText = `--x:${Math.cos(a) * d}px;--y:${Math.sin(a) * d * 0.8}px;--r:${Math.random() * 360 - 180}deg;animation-delay:${Math.random() * 0.12}s;width:${8 + Math.random() * 10}px;height:${8 + Math.random() * 10}px;background:${["#e8e8e8", "#fff", "#777"][i % 3]}`;
      box.append(c);
    }
  }

  $("min").onclick = () => win("minimize");
  $("close").onclick = () => { if (app.dataset.state !== "installing") win("close"); };
  addEventListener("contextmenu", (e) => e.preventDefault());

  (async () => {
    try { info = await invoke("up_info"); } catch (_) {}
    app.classList.add("ready", "popped");
    install();
    await (document.fonts ? document.fonts.ready : Promise.resolve());
    await win("show");
  })();
})();
