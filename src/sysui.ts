// AniBlox's own versions of two things the browser engine would otherwise draw itself:
// - hover hints: every `title` becomes a small glass hint in the theme (the grey browser one never shows);
// - the right-click menu of text fields: Cut / Copy / Paste / Select all in the launcher's menu style.
// Both work on plain DOM, so every window and every component gets them without changes.
import { invoke } from "@tauri-apps/api/core";

const ru = () => (document.documentElement.lang || navigator.language || "").toLowerCase().startsWith("ru");

// ---------- hover hints ----------

const DELAY = 480;
/** after one hint, the next appears at once (moving along a row of icons) */
const WARM = 450;

let tip: HTMLDivElement | null = null;
let target: Element | null = null;
let timer = 0;
let lastHidden = 0;

function tipEl() {
  if (!tip) {
    tip = document.createElement("div");
    tip.className = "tip";
    tip.setAttribute("role", "tooltip");
    document.body.append(tip);
  }
  return tip;
}

function place(el: Element) {
  const t = tipEl();
  const text = el.getAttribute("data-tip") || "";
  if (!text || !el.isConnected) return;
  t.textContent = text;
  t.classList.remove("tip--on", "tip--below");
  const r = el.getBoundingClientRect();
  const w = t.offsetWidth, h = t.offsetHeight;
  const below = r.top - h - 8 < 4;
  const left = Math.min(Math.max(4, r.left + r.width / 2 - w / 2), innerWidth - w - 4);
  const top = below ? r.bottom + 8 : r.top - h - 8;
  t.style.left = `${left}px`;
  t.style.top = `${top}px`;
  t.style.setProperty("--ox", `${Math.min(Math.max(10, r.left + r.width / 2 - left), w - 10)}px`);
  t.classList.toggle("tip--below", below);
  void t.offsetWidth;
  t.classList.add("tip--on");
}

function hide() {
  clearTimeout(timer);
  if (tip?.classList.contains("tip--on")) lastHidden = performance.now();
  tip?.classList.remove("tip--on");
  target = null;
}

function over(e: MouseEvent) {
  const el = (e.target as Element | null)?.closest?.("[title], [data-tip]");
  if (el === target) return;
  hide();
  if (!el) return;
  // the browser shows `title` by itself: move it aside so only ours appears
  const t = el.getAttribute("title");
  if (t != null) {
    el.removeAttribute("title");
    if (t.trim()) el.setAttribute("data-tip", t);
  }
  if (!el.getAttribute("data-tip")) return;
  target = el;
  const warm = performance.now() - lastHidden < WARM;
  timer = window.setTimeout(() => target === el && place(el), warm ? 0 : DELAY);
}

// ---------- the menu of text fields ----------

let menu: HTMLDivElement | null = null;

function closeMenu() {
  const m = menu;
  if (!m) return;
  menu = null;
  m.classList.add("is-leaving");
  setTimeout(() => m.remove(), 150);
}

function textField(el: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | null {
  if (el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLInputElement && ["text", "search", "url", "email", "number", "password", "tel", ""].includes(el.type)) return el;
  return null;
}

function openMenu(e: MouseEvent, field: HTMLInputElement | HTMLTextAreaElement) {
  e.preventDefault();
  closeMenu();
  field.focus();
  const sel = (field.selectionEnd ?? 0) - (field.selectionStart ?? 0) > 0;
  const editable = !field.readOnly && !field.disabled;
  const secret = field instanceof HTMLInputElement && field.type === "password";
  const R = ru();
  const items: [string, string, boolean, () => void][] = [
    [R ? "Вырезать" : "Cut", "Ctrl+X", sel && editable && !secret, () => document.execCommand("cut")],
    [R ? "Копировать" : "Copy", "Ctrl+C", sel && !secret, () => document.execCommand("copy")],
    [R ? "Вставить" : "Paste", "Ctrl+V", editable, () => void paste(field)],
    [R ? "Выделить всё" : "Select all", "Ctrl+A", !!field.value, () => field.select()],
  ];
  const m = document.createElement("div");
  m.className = "menu ctx ctx--text";
  m.addEventListener("contextmenu", (ev) => ev.preventDefault());
  // keep the selection in the field while the menu is clicked
  m.addEventListener("mousedown", (ev) => ev.preventDefault());
  items.forEach(([label, key, on, run], i) => {
    const b = document.createElement("button");
    b.className = "menu__item";
    b.style.setProperty("--i", String(i));
    b.disabled = !on;
    b.innerHTML = `<span></span><kbd></kbd>`;
    (b.firstChild as HTMLElement).textContent = label;
    (b.lastChild as HTMLElement).textContent = key;
    b.onclick = () => { closeMenu(); field.focus(); run(); };
    m.append(b);
  });
  document.body.append(m);
  const w = m.offsetWidth, h = m.offsetHeight;
  m.style.left = `${Math.min(e.clientX, innerWidth - w - 6)}px`;
  m.style.top = `${Math.min(e.clientY, innerHeight - h - 6)}px`;
  menu = m;
}

async function paste(field: HTMLInputElement | HTMLTextAreaElement) {
  const text = await invoke<string | null>("clipboard_text").catch(() => null);
  if (!text) return;
  // insertText keeps Ctrl+Z working and tells React about the change
  if (!document.execCommand("insertText", false, text)) {
    const s = field.selectionStart ?? field.value.length, e = field.selectionEnd ?? s;
    field.setRangeText(text, s, e, "end");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

// ---------- sliders: the filled part left of the knob ----------

function fill(r: HTMLInputElement) {
  const min = Number(r.min || 0), max = Number(r.max || 100), v = Number(r.value);
  r.style.setProperty("--fill", `${max > min ? ((v - min) / (max - min)) * 100 : 0}%`);
}
let fillQueued = false;
function fillAll() {
  if (fillQueued) return;
  fillQueued = true;
  requestAnimationFrame(() => {
    fillQueued = false;
    document.querySelectorAll<HTMLInputElement>('input[type="range"]').forEach(fill);
  });
}

export function installSysUi() {
  // sliders: on every move, and whenever the page changes (values set by the app itself)
  addEventListener("input", (e) => { if (e.target instanceof HTMLInputElement && e.target.type === "range") fill(e.target); }, true);
  new MutationObserver(fillAll).observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true, attributeFilter: ["value", "disabled"] });
  fillAll();
  addEventListener("mouseover", over, true);
  addEventListener("mousedown", () => hide(), true);
  addEventListener("wheel", () => hide(), { capture: true, passive: true });
  addEventListener("keydown", (e) => { hide(); if (e.key === "Escape") closeMenu(); }, true);
  addEventListener("blur", () => { hide(); closeMenu(); });
  addEventListener("contextmenu", (e) => {
    const f = textField(e.target);
    if (f) openMenu(e, f);
  });
  addEventListener("mousedown", (e) => {
    if (menu && !menu.contains(e.target as Node)) closeMenu();
  });
  addEventListener("scroll", () => closeMenu(), true);
}
