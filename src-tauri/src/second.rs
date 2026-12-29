//! Second screen: the overlay's numbers on a phone in the same home network.
//!
//! When it's turned on, AniBlox answers on one port of this PC with a small page and its data.
//! Only addresses of a home network are served (192.168.x, 10.x, 172.16–31.x and the like), and
//! only with the secret key from the QR code: without it nothing is shown. The page only reads:
//! every request other than getting the page or its numbers is refused, nothing can be changed
//! from the phone. "Unlink all" makes a new key, so old links stop working.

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
static PORT: AtomicU16 = AtomicU16::new(0);
static OPEN: AtomicUsize = AtomicUsize::new(0);
/// unix seconds a phone last asked for the numbers
static SEEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static ERROR: Mutex<Option<String>> = Mutex::new(None);
const PAGE: &str = include_str!("../assets/second.html");

#[derive(Serialize, Deserialize, Default)]
struct Saved {
    key: String,
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn key_path() -> std::path::PathBuf {
    data_dir().join("second-screen.json")
}

fn new_key() -> String {
    let mut b = [0u8; 18];
    if getrandom::getrandom(&mut b).is_err() {
        // never a guessable key: without randomness there is no key at all
        return String::new();
    }
    use base64::Engine;
    base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(b)
}

fn key() -> String {
    let saved: Saved = read_json(&key_path()).unwrap_or_default();
    if saved.key.len() >= 20 {
        return saved.key;
    }
    let k = new_key();
    if !k.is_empty() {
        let _ = write_json(&key_path(), &Saved { key: k.clone() });
    }
    k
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

/// This PC's address in the home network (no packet is sent: the system just picks the way out).
fn lan_ip() -> Option<std::net::Ipv4Addr> {
    let s = std::net::UdpSocket::bind("0.0.0.0:0").ok()?;
    s.connect("192.168.0.1:9").or_else(|_| s.connect("10.0.0.1:9")).ok()?;
    match s.local_addr().ok()?.ip() {
        IpAddr::V4(v) if v.is_private() => Some(v),
        _ => None,
    }
}

/// Runs for the whole session: opens the port while the setting is on, closes it when it's off.
pub fn start(app: &AppHandle) {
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
struct Snapshot {
    ru: bool,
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
    Snapshot {
        ru: st.is_ru(),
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

/// A phone is looking at the numbers right now (it asks every second).
pub fn watching() -> bool {
    now().saturating_sub(SEEN.load(Ordering::Relaxed)) < 4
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
}

#[tauri::command]
pub fn second_screen_info(store: tauri::State<'_, SettingsStore>) -> SecondInfo {
    let on = store.get().second_screen;
    let port = PORT.load(Ordering::Relaxed);
    let k = key();
    let url = match (on, port, lan_ip()) {
        (true, p, Some(ip)) if p > 0 && !k.is_empty() => Some(format!("http://{ip}:{p}/s/{k}")),
        _ => None,
    };
    let mut error = ERROR.lock().ok().and_then(|e| e.clone());
    if on && error.is_none() && lan_ip().is_none() {
        error = Some("ПК не в домашней сети (нет адреса вида 192.168.x.x) — телефону не к чему подключиться".into());
    }
    SecondInfo { on, url, error, watching: watching() }
}

/// A new key: every phone that had the old link loses it.
#[tauri::command]
pub fn second_screen_unlink() -> Res<()> {
    let k = new_key();
    if k.is_empty() {
        return Err("Не удалось создать новый ключ".into());
    }
    write_json(&key_path(), &Saved { key: k })
}

#[cfg(test)]
mod tests {
    use super::*;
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
