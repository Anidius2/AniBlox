//! Second screen: the overlay's numbers and the live session on a phone.
//!
//! Two ways, picked in the tile:
//! - Over the internet (the default): the phone opens https://aniblox.pages.dev/screen/ and gets
//!   the numbers through the AniBlox relay. It works on any network — another router, mobile data,
//!   a VPN on the PC — and the page is https, so the phone may keep its screen on. The numbers are
//!   encrypted on this PC with a key that lives only in the QR code's link (after the #, a part
//!   browsers never send anywhere): the relay passes along data it can't read, and keeps nothing.
//!   Nothing goes out while no phone is looking.
//! - Home network only: AniBlox answers on one port of this PC. Only addresses of a home network
//!   are served, and only with the secret key from the QR code.
//!
//! Either way the page only reads: nothing can be changed from the phone. "Unlink all" makes new
//! keys, so old links stop working.

use crate::settings::SettingsStore;
use crate::util::{data_dir, read_json, write_json, Res};
use serde::{Deserialize, Serialize};
use std::io::{Read, Write};
use std::net::{IpAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const FIRST_PORT: u16 = 47820;
/// The relay (its source is aniblox-site/relay). Empty = only the home-network way.
const RELAY: &str = "aniblox-relay.anidius.workers.dev";
const PHONE_PAGE: &str = "https://aniblox.pages.dev/screen/";
/// phones looking through the relay right now
static VIEWERS: AtomicUsize = AtomicUsize::new(0);
/// 0 off · 1 connecting · 2 connected · 3 no connection
static LINK: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);
static PORT: AtomicU16 = AtomicU16::new(0);
static OPEN: AtomicUsize = AtomicUsize::new(0);
/// unix seconds a phone last asked for the numbers
static SEEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static ERROR: Mutex<Option<String>> = Mutex::new(None);
const PAGE: &str = include_str!("../../public/second/index.html");
/// the page's fonts (the same files the AniBlox window loads from public/second/fonts)
const FONTS: &[(&str, &[u8])] = &[
    ("manrope-latin-500-normal.woff2", include_bytes!("../../public/second/fonts/manrope-latin-500-normal.woff2")),
    ("manrope-cyrillic-500-normal.woff2", include_bytes!("../../public/second/fonts/manrope-cyrillic-500-normal.woff2")),
    ("manrope-latin-700-normal.woff2", include_bytes!("../../public/second/fonts/manrope-latin-700-normal.woff2")),
    ("manrope-cyrillic-700-normal.woff2", include_bytes!("../../public/second/fonts/manrope-cyrillic-700-normal.woff2")),
    ("unbounded-latin-600-normal.woff2", include_bytes!("../../public/second/fonts/unbounded-latin-600-normal.woff2")),
    ("unbounded-cyrillic-600-normal.woff2", include_bytes!("../../public/second/fonts/unbounded-cyrillic-600-normal.woff2")),
    ("unbounded-latin-800-normal.woff2", include_bytes!("../../public/second/fonts/unbounded-latin-800-normal.woff2")),
    ("unbounded-cyrillic-800-normal.woff2", include_bytes!("../../public/second/fonts/unbounded-cyrillic-800-normal.woff2")),
];
/// the AniBlox window with the numbers is open on a monitor of this PC
static DESK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[derive(Serialize, Deserialize, Default, Clone)]
struct Saved {
    /// the home-network link's key
    key: String,
    /// the relay room (the relay sees it)
    #[serde(default)]
    room: String,
    /// the encryption key (the relay never sees it)
    #[serde(default)]
    seal: String,
    /// "internet" or "home"; empty = the default
    #[serde(default)]
    mode: String,
    /// the home address the player picked; empty = the likeliest one
    #[serde(default)]
    ip: String,
}

impl Saved {
    fn internet(&self) -> bool {
        !RELAY.is_empty() && self.mode != "home"
    }
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn key_path() -> std::path::PathBuf {
    data_dir().join("second-screen.json")
}

fn new_key() -> String {
    random(18)
}

fn random(n: usize) -> String {
    let mut b = vec![0u8; n];
    if getrandom::getrandom(&mut b).is_err() {
        // never a guessable key: without randomness there is no key at all
        return String::new();
    }
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

static CACHE: Mutex<Option<Saved>> = Mutex::new(None);

/// The keys and choices, made on first use (keys that can't be made stay empty: no link at all).
fn saved() -> Saved {
    let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = c.as_ref() {
        return s.clone();
    }
    let mut s: Saved = read_json(&key_path()).unwrap_or_default();
    let mut changed = false;
    if s.key.len() < 20 {
        s.key = new_key();
        changed = true;
    }
    if s.room.len() < 20 {
        s.room = random(18);
        changed = true;
    }
    if s.seal.len() < 40 {
        s.seal = random(32);
        changed = true;
    }
    if changed && !s.key.is_empty() && !s.room.is_empty() && !s.seal.is_empty() {
        let _ = write_json(&key_path(), &s);
    }
    *c = Some(s.clone());
    s
}

fn save(s: Saved) -> Res<()> {
    write_json(&key_path(), &s)?;
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some(s);
    Ok(())
}

fn key() -> String {
    saved().key
}

/// The numbers, encrypted for the phone: base64url(nonce ‖ AES-256-GCM).
fn seal(key: &str, plain: &[u8]) -> Option<String> {
    use aes_gcm::aead::{Aead, KeyInit};
    use base64::Engine;
    let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
    let k = b64.decode(key).ok()?;
    let cipher = aes_gcm::Aes256Gcm::new_from_slice(&k).ok()?;
    let mut nonce = [0u8; 12];
    getrandom::getrandom(&mut nonce).ok()?;
    let ct = cipher.encrypt(aes_gcm::Nonce::from_slice(&nonce), plain).ok()?;
    let mut out = nonce.to_vec();
    out.extend_from_slice(&ct);
    Some(b64.encode(out))
}

/// A home-network (or this PC's own) address.
fn local(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v) => v.is_private() || v.is_loopback() || v.is_link_local(),
        IpAddr::V6(v) => {
            if let Some(v4) = v.to_ipv4_mapped() {
                return v4.is_private() || v4.is_loopback() || v4.is_link_local();
            }
            let seg = v.segments()[0];
            v.is_loopback() || (seg & 0xfe00) == 0xfc00 || (seg & 0xffc0) == 0xfe80
        }
    }
}

/// The address for the home-network link: the one the player picked if it's still there, else the
/// likeliest one (VPN and virtual adapters left out).
fn lan_ip(list: &[crate::net::HomeAddr], picked: &str) -> Option<String> {
    list.iter().find(|a| a.ip == picked).or_else(|| list.first()).map(|a| a.ip.clone())
}

/// Keeps the link to the relay while the second screen is on over the internet. Sends the
/// encrypted numbers every 1.5 s, and only while a phone is looking.
async fn relay(app: AppHandle) {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;
    let mut wait = 2u64;
    loop {
        let s = saved();
        if !app.state::<SettingsStore>().get().second_screen || !s.internet() || s.room.is_empty() || s.seal.is_empty() {
            VIEWERS.store(0, Ordering::Relaxed);
            LINK.store(0, Ordering::Relaxed);
            wait = 2;
            tokio::time::sleep(Duration::from_secs(2)).await;
            continue;
        }
        if LINK.load(Ordering::Relaxed) != 3 {
            LINK.store(1, Ordering::Relaxed);
        }
        let url = format!("wss://{RELAY}/r/{}?role=host", s.room);
        match tokio::time::timeout(Duration::from_secs(15), tokio_tungstenite::connect_async(url.as_str())).await {
            Ok(Ok((ws, _))) => {
                LINK.store(2, Ordering::Relaxed);
                wait = 2;
                let (mut tx, mut rx) = ws.split();
                let mut tick = tokio::time::interval(Duration::from_millis(1500));
                let mut pinged = std::time::Instant::now();
                loop {
                    tokio::select! {
                        m = rx.next() => match m {
                            Some(Ok(Message::Text(t))) => {
                                if let Some(n) = serde_json::from_str::<serde_json::Value>(t.as_str()).ok().and_then(|v| v["viewers"].as_u64()) {
                                    let before = VIEWERS.swap(n as usize, Ordering::Relaxed);
                                    // a phone just opened the page: it gets the numbers at once
                                    if before == 0 && n > 0 {
                                        tick.reset_immediately();
                                    }
                                }
                            }
                            Some(Ok(Message::Close(_))) | Some(Err(_)) | None => break,
                            _ => {}
                        },
                        _ = tick.tick() => {
                            let cur = saved();
                            if !app.state::<SettingsStore>().get().second_screen || !cur.internet() || cur.room != s.room {
                                let _ = tx.send(Message::Close(None)).await;
                                break;
                            }
                            if VIEWERS.load(Ordering::Relaxed) > 0 {
                                let body = serde_json::to_vec(&snapshot(&app)).unwrap_or_default();
                                if let Some(e) = seal(&cur.seal, &body) {
                                    if tx.send(Message::Text(format!("e:{e}").into())).await.is_err() {
                                        break;
                                    }
                                }
                            }
                            // the relay answers "ping" without waking up: this only keeps the line open
                            if pinged.elapsed() > Duration::from_secs(25) {
                                pinged = std::time::Instant::now();
                                if tx.send(Message::Text("ping".into())).await.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                }
                VIEWERS.store(0, Ordering::Relaxed);
            }
            r => {
                if let Ok(Err(e)) = r {
                    crate::util::log(format!("second screen relay: {e}"));
                }
                LINK.store(3, Ordering::Relaxed);
            }
        }
        tokio::time::sleep(Duration::from_secs(wait)).await;
        wait = (wait * 2).min(60);
    }
}

/// Runs for the whole session: opens the port while the setting is on, closes it when it's off.
pub fn start(app: &AppHandle) {
    tauri::async_runtime::spawn(relay(app.clone()));
    let app = app.clone();
    std::thread::spawn(move || {
        let mut listener: Option<TcpListener> = None;
        loop {
            let on = app.state::<SettingsStore>().get().second_screen;
            if on && listener.is_none() {
                listener = (0..10).find_map(|i| TcpListener::bind(("0.0.0.0", FIRST_PORT + i)).ok());
                match &listener {
                    Some(l) => {
                        let _ = l.set_nonblocking(true);
                        PORT.store(l.local_addr().map(|a| a.port()).unwrap_or(0), Ordering::Relaxed);
                        *ERROR.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    }
                    None => *ERROR.lock().unwrap_or_else(|e| e.into_inner()) = Some("Не удалось открыть порт — его заняла другая программа".into()),
                }
            } else if !on && listener.is_some() {
                listener = None;
                PORT.store(0, Ordering::Relaxed);
            }
            let Some(l) = &listener else {
                std::thread::sleep(Duration::from_millis(800));
                continue;
            };
            match l.accept() {
                Ok((stream, addr)) => {
                    // a few phones at most: a flood of connections is just dropped
                    if !local(addr.ip()) || OPEN.load(Ordering::Relaxed) >= 16 {
                        continue;
                    }
                    OPEN.fetch_add(1, Ordering::Relaxed);
                    let app = app.clone();
                    std::thread::spawn(move || {
                        let _ = serve(&app, stream);
                        OPEN.fetch_sub(1, Ordering::Relaxed);
                    });
                }
                Err(_) => std::thread::sleep(Duration::from_millis(60)),
            }
        }
    });
}

fn reply(mut s: TcpStream, status: &str, kind: &str, body: &[u8]) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\nX-Frame-Options: DENY\r\nConnection: close\r\n\r\n",
        body.len()
    );
    s.write_all(head.as_bytes())?;
    s.write_all(body)?;
    s.flush()
}

fn serve(app: &AppHandle, mut s: TcpStream) -> std::io::Result<()> {
    let _ = s.set_nonblocking(false);
    s.set_read_timeout(Some(Duration::from_secs(5)))?;
    s.set_write_timeout(Some(Duration::from_secs(5)))?;
    // only the request line and headers are read (up to 8 KB); a body is never taken
    let mut buf = vec![0u8; 8192];
    let mut got = 0;
    while got < buf.len() {
        let n = s.read(&mut buf[got..])?;
        if n == 0 {
            break;
        }
        got += n;
        if buf[..got].windows(4).any(|w| w == b"\r\n\r\n") {
            break;
        }
    }
    let text = String::from_utf8_lossy(&buf[..got]);
    let mut first = text.lines().next().unwrap_or("").split_whitespace();
    let (method, path) = (first.next().unwrap_or(""), first.next().unwrap_or(""));
    if method != "GET" {
        return reply(s, "405 Method Not Allowed", "text/plain", b"read only");
    }
    let k = key();
    let path = path.split('?').next().unwrap_or("");
    let ok = |p: &str| !k.is_empty() && p.len() == k.len() && p.bytes().zip(k.bytes()).fold(0u8, |a, (x, y)| a | (x ^ y)) == 0;
    let parts: Vec<&str> = path.trim_matches('/').split('/').collect();
    match parts.as_slice() {
        ["s", given] if ok(given) => reply(s, "200 OK", "text/html; charset=utf-8", PAGE.as_bytes()),
        ["s", given, "fonts", name] if ok(given) => match FONTS.iter().find(|(n, _)| n == name) {
            Some((_, bytes)) => reply(s, "200 OK", "font/woff2", bytes),
            None => reply(s, "404 Not Found", "text/plain", b"not found"),
        },
        ["s", given, "data"] if ok(given) => {
            SEEN.store(now(), Ordering::Relaxed);
            let body = serde_json::to_vec(&snapshot(app)).unwrap_or_default();
            reply(s, "200 OK", "application/json", &body)
        }
        // a wrong or old key: the same answer as a page that isn't there
        _ => reply(s, "404 Not Found", "text/plain", b"not found"),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    ru: bool,
    /// the AniBlox theme, so the page looks like the launcher
    theme: String,
    accent: String,
    bg: String,
    status: String,
    game: String,
    icon: String,
    since: u64,
    region: String,
    private_server: bool,
    overlay_on: bool,
    /// the overlay rows that are on, every panel's together, in order
    rows: Vec<String>,
    d: Option<serde_json::Value>,
    /// the session going on (since Roblox started): live statistics
    live: Option<crate::replay::Live>,
}

fn snapshot(app: &AppHandle) -> Snapshot {
    let st = app.state::<SettingsStore>().get();
    let s = app.state::<crate::activity::ActivityHub>().session();
    let o = &st.overlay;
    let (main, others) = o.layout();
    let mut rows: Vec<String> = Vec::new();
    for r in main.into_iter().chain(others.into_iter().flat_map(|g| g.rows)) {
        if o.row_on(&r) && !rows.contains(&r) {
            rows.push(r);
        }
    }
    let g = s.game.clone().unwrap_or_default();
    let custom = st.custom_theme.enabled;
    Snapshot {
        ru: st.is_ru(),
        theme: st.theme.clone(),
        accent: if custom { st.custom_theme.accent.clone() } else { String::new() },
        bg: if custom { st.custom_theme.bg.clone() } else { String::new() },
        status: s.status.clone(),
        game: g.name,
        icon: g.icon,
        since: s.since,
        region: s.location.clone(),
        private_server: s.private_server,
        overlay_on: o.on,
        rows,
        d: crate::overlay::latest(),
        live: crate::replay::live(Some(&s)),
    }
}

/// A phone is looking at the numbers right now (at home it asks every second; through the relay
/// the relay says how many are looking).
pub fn watching() -> bool {
    now().saturating_sub(SEEN.load(Ordering::Relaxed)) < 4 || VIEWERS.load(Ordering::Relaxed) > 0 || DESK.load(Ordering::Relaxed)
}

// ---------- the window on a monitor of this PC ----------

const DESK_LABEL: &str = "second";

/// The numbers for the AniBlox window (no network involved).
#[tauri::command]
pub fn second_screen_snapshot(app: AppHandle) -> Snapshot {
    snapshot(&app)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub name: String,
    pub x: i32,
    pub y: i32,
    pub w: u32,
    pub h: u32,
    pub primary: bool,
    /// the AniBlox main window is on it
    pub main: bool,
    /// the numbers window is on it
    pub desk: bool,
}

fn monitor_at(list: &[tauri::Monitor], x: i32, y: i32) -> Option<usize> {
    list.iter().position(|m| {
        let (p, s) = (m.position(), m.size());
        x >= p.x && y >= p.y && x < p.x + s.width as i32 && y < p.y + s.height as i32
    })
}

fn centre(w: &tauri::WebviewWindow) -> Option<(i32, i32)> {
    let (p, s) = (w.outer_position().ok()?, w.outer_size().ok()?);
    Some((p.x + s.width as i32 / 2, p.y + s.height as i32 / 2))
}

/// This PC's monitors, laid out as Windows has them.
#[tauri::command]
pub fn second_monitors(app: AppHandle) -> Vec<MonitorInfo> {
    let list = app.available_monitors().unwrap_or_default();
    let primary = app.primary_monitor().ok().flatten().map(|m| *m.position());
    let on = |label: &str| app.get_webview_window(label).filter(|w| w.is_visible().unwrap_or(false)).and_then(|w| centre(&w)).and_then(|(x, y)| monitor_at(&list, x, y));
    let (main, desk) = (on("main"), on(DESK_LABEL));
    list.iter()
        .enumerate()
        .map(|(i, m)| MonitorInfo {
            name: m.name().cloned().unwrap_or_default(),
            x: m.position().x,
            y: m.position().y,
            w: m.size().width,
            h: m.size().height,
            primary: primary == Some(*m.position()),
            main: main == Some(i),
            desk: desk == Some(i),
        })
        .collect()
}

/// Opens the numbers window (or moves it) on a monitor, full screen. No monitor = a window
/// next to the launcher.
#[tauri::command]
pub async fn second_desk_open(app: AppHandle, monitor: Option<usize>) -> Res<()> {
    let w = match app.get_webview_window(DESK_LABEL) {
        Some(w) => w,
        None => {
            let w = tauri::WebviewWindowBuilder::new(&app, DESK_LABEL, tauri::WebviewUrl::App("second/index.html".into()))
                .title("AniBlox — второй экран")
                .decorations(false)
                .inner_size(1100.0, 720.0)
                .min_inner_size(420.0, 480.0)
                .visible(false)
                .build()
                .map_err(|e| format!("Не удалось открыть окно: {e}"))?;
            w.on_window_event(|e| {
                if let tauri::WindowEvent::Destroyed = e {
                    DESK.store(false, Ordering::Relaxed);
                }
            });
            // the page draws itself before the window shows: no white flash
            tokio::time::sleep(Duration::from_millis(350)).await;
            w
        }
    };
    let list = app.available_monitors().unwrap_or_default();
    match monitor.and_then(|i| list.get(i)) {
        Some(m) => {
            let _ = w.set_fullscreen(false);
            let _ = w.set_position(*m.position());
            let _ = w.show();
            let _ = w.set_fullscreen(true);
        }
        None => {
            let _ = w.set_fullscreen(false);
            let _ = w.show();
        }
    }
    let _ = w.set_focus();
    DESK.store(true, Ordering::Relaxed);
    Ok(())
}

#[tauri::command]
pub fn second_desk_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window(DESK_LABEL) {
        let _ = w.destroy();
    }
    DESK.store(false, Ordering::Relaxed);
}

#[tauri::command]
pub fn second_desk_fullscreen(app: AppHandle) {
    if let Some(w) = app.get_webview_window(DESK_LABEL) {
        let _ = w.set_fullscreen(!w.is_fullscreen().unwrap_or(false));
    }
}

#[tauri::command]
pub fn second_desk_unfull(app: AppHandle) {
    if let Some(w) = app.get_webview_window(DESK_LABEL) {
        let _ = w.set_fullscreen(false);
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecondInfo {
    pub on: bool,
    /// the address to open on the phone (the QR code)
    pub url: Option<String>,
    pub error: Option<String>,
    /// a phone is looking right now
    pub watching: bool,
    /// "internet" or "home"
    pub mode: String,
    /// the internet way exists in this build
    pub can_internet: bool,
    /// the relay link: "off", "connecting", "on", "down"
    pub link: String,
    /// this PC's home addresses (home way), the one in use first-picked
    pub addresses: Vec<crate::net::HomeAddr>,
    pub ip: Option<String>,
}

#[tauri::command]
pub async fn second_screen_info(store: tauri::State<'_, SettingsStore>) -> Result<SecondInfo, String> {
    let on = store.get().second_screen;
    let s = saved();
    let addresses = tauri::async_runtime::spawn_blocking(crate::net::home_addresses).await.unwrap_or_default();
    let ip = lan_ip(&addresses, &s.ip);
    let port = PORT.load(Ordering::Relaxed);
    let link = ["off", "connecting", "on", "down"][LINK.load(Ordering::Relaxed).min(3) as usize].to_string();
    let mut error = None;
    let url = if s.internet() {
        if s.room.is_empty() || s.seal.is_empty() {
            error = Some("Не удалось создать ключ".into());
            None
        } else {
            Some(format!("{PHONE_PAGE}#r={}&k={}", s.room, s.seal))
        }
    } else {
        error = ERROR.lock().ok().and_then(|e| e.clone());
        match (&ip, port) {
            (Some(ip), p) if p > 0 && !s.key.is_empty() => Some(format!("http://{ip}:{p}/s/{}", s.key)),
            _ => {
                if on && error.is_none() && ip.is_none() {
                    error = Some("У ПК нет адреса в домашней сети (вида 192.168.x.x) — включите способ «Через интернет»".into());
                }
                None
            }
        }
    };
    Ok(SecondInfo {
        on,
        url,
        error,
        watching: watching(),
        mode: if s.internet() { "internet" } else { "home" }.into(),
        can_internet: !RELAY.is_empty(),
        link,
        addresses,
        ip,
    })
}

/// The way ("internet" / "home") and the home address to use.
#[tauri::command]
pub fn second_screen_set(mode: Option<String>, ip: Option<String>) -> Res<()> {
    let mut s = saved();
    if let Some(m) = mode {
        s.mode = if m == "home" { "home".into() } else { "internet".into() };
    }
    if let Some(ip) = ip {
        s.ip = ip;
    }
    save(s)
}

/// New keys: every phone that had an old link loses it.
#[tauri::command]
pub fn second_screen_unlink() -> Res<()> {
    let mut s = saved();
    let (k, r, e) = (new_key(), random(18), random(32));
    if k.is_empty() || r.is_empty() || e.is_empty() {
        return Err("Не удалось создать новый ключ".into());
    }
    (s.key, s.room, s.seal) = (k, r, e);
    save(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sealed_numbers_open_with_the_key_only() {
        use aes_gcm::aead::{Aead, KeyInit};
        use base64::Engine;
        let b64 = base64::engine::general_purpose::URL_SAFE_NO_PAD;
        let key = random(32);
        let msg = seal(&key, b"{\"fps\":60}").unwrap();
        let raw = b64.decode(msg).unwrap();
        let c = aes_gcm::Aes256Gcm::new_from_slice(&b64.decode(&key).unwrap()).unwrap();
        assert_eq!(c.decrypt(aes_gcm::Nonce::from_slice(&raw[..12]), &raw[12..]).unwrap(), b"{\"fps\":60}");
        let other = aes_gcm::Aes256Gcm::new_from_slice(&b64.decode(random(32)).unwrap()).unwrap();
        assert!(other.decrypt(aes_gcm::Nonce::from_slice(&raw[..12]), &raw[12..]).is_err());
    }
    #[test]
    fn only_home_networks() {
        for ok in ["192.168.1.5", "10.0.0.2", "172.20.1.1", "127.0.0.1", "169.254.3.3", "fe80::1", "fd00::5", "::ffff:192.168.1.2"] {
            assert!(local(ok.parse().unwrap()), "{ok}");
        }
        for bad in ["8.8.8.8", "172.32.0.1", "100.64.0.1", "2001:4860::8888", "::ffff:8.8.8.8"] {
            assert!(!local(bad.parse().unwrap()), "{bad}");
        }
    }
}
