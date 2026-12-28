//! Discord status ("Rich Presence") through the Discord app on this PC (local IPC, no internet
//! service of ours). A background thread owns the connection, reconnects when Discord starts
//! later or restarts, and quietly does nothing when Discord isn't running.
//!
//! The IPC is spoken here directly rather than through a library: Discord answers every status
//! with "accepted" or an error, and that answer is read, so a refused status is known (and retried
//! in a simpler form) instead of silently leaving Discord on its own plain "Roblox".

use serde::Serialize;
use serde_json::{json, Value};
use std::fs::{File, OpenOptions};
use std::io::{Read, Write};
use std::os::windows::io::AsRawHandle;
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// The AniBlox application on discord.com/developers (name and logo shown in the status).
pub const APP_ID: &str = "1580053716004900953";

/// Art asset key of the AniBlox logo in the Discord application.
const LOGO_ASSET: &str = "aniblox";

#[derive(Clone, PartialEq, Debug)]
pub struct Presence {
    pub details: String,
    pub state: String,
    /// unix seconds the timer counts from
    pub start: Option<i64>,
    /// image key or https URL
    pub large_image: String,
    pub large_text: String,
    pub button: Option<(String, String)>,
}

// ---------------------------------------------------------------- state shown in the settings

/// What happened with the status last, for the Discord tile.
/// kind: "idle" (no status wanted) · "ok" · "simple" (shown without the game picture/button
/// because Discord refused them) · "refused" · "none" (no Discord app) · "denied" (no access).
#[derive(Clone, Serialize, Default, PartialEq, Debug)]
pub struct DiscordState {
    pub kind: String,
    pub detail: String,
}

static STATE: Mutex<Option<DiscordState>> = Mutex::new(None);

fn set_state(kind: &str, detail: impl Into<String>) {
    let next = DiscordState { kind: kind.into(), detail: detail.into() };
    if let Ok(mut s) = STATE.lock() {
        if s.as_ref() != Some(&next) {
            if kind != "idle" && kind != "ok" {
                crate::util::log(format!("Discord: {kind} {}", next.detail));
            }
            *s = Some(next);
        }
    }
}

/// The state for the Discord tile. While no status is wanted the worker doesn't connect, so this
/// only looks whether the Discord app is there.
#[tauri::command]
pub fn discord_state() -> DiscordState {
    let s = STATE.lock().ok().and_then(|s| s.clone()).unwrap_or_default();
    if s.kind.is_empty() || s.kind == "idle" {
        return match open_pipe() {
            Ok(_) => DiscordState { kind: "idle".into(), detail: String::new() },
            Err(Fail::Denied) => DiscordState { kind: "denied".into(), detail: String::new() },
            Err(_) => DiscordState { kind: "none".into(), detail: String::new() },
        };
    }
    s
}

// ---------------------------------------------------------------- the pipe

#[derive(Debug)]
enum Fail {
    /// no Discord app listening
    None,
    /// Discord runs with other rights (as administrator while AniBlox doesn't, or the reverse)
    Denied,
    /// Discord answered with an error or closed the connection
    Refused(String),
    /// the connection broke
    Lost,
}

fn open_pipe() -> Result<File, Fail> {
    let mut denied = false;
    for i in 0..10 {
        match OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\discord-ipc-{i}")) {
            Ok(f) => return Ok(f),
            // 5: access denied
            Err(e) if e.raw_os_error() == Some(5) => denied = true,
            Err(_) => {}
        }
    }
    Err(if denied { Fail::Denied } else { Fail::None })
}

struct Ipc {
    pipe: File,
    nonce: u64,
}

impl Ipc {
    /// Bytes waiting in the pipe; an error means Discord closed it.
    fn waiting(&self) -> Result<u32, Fail> {
        use windows::Win32::Foundation::HANDLE;
        use windows::Win32::System::Pipes::PeekNamedPipe;
        let mut n = 0u32;
        unsafe { PeekNamedPipe(HANDLE(self.pipe.as_raw_handle() as _), None, 0, None, Some(&mut n), None) }.map_err(|_| Fail::Lost)?;
        Ok(n)
    }

    fn wait_for(&self, bytes: u32, until: Instant) -> Result<bool, Fail> {
        loop {
            if self.waiting()? >= bytes {
                return Ok(true);
            }
            if Instant::now() >= until {
                return Ok(false);
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    fn write(&mut self, op: u32, data: &Value) -> Result<(), Fail> {
        let body = data.to_string();
        let mut frame = Vec::with_capacity(8 + body.len());
        frame.extend_from_slice(&op.to_le_bytes());
        frame.extend_from_slice(&(body.len() as u32).to_le_bytes());
        frame.extend_from_slice(body.as_bytes());
        self.pipe.write_all(&frame).map_err(|_| Fail::Lost)
    }

    /// One frame (opcode, JSON), or None when nothing came in time. Discord's pings (3) are
    /// answered with a pong (4) here and not returned.
    fn read(&mut self, until: Instant) -> Result<Option<(u32, Value)>, Fail> {
        loop {
            match self.read_raw(until)? {
                Some((3, v)) => self.write(4, &v)?,
                other => return Ok(other),
            }
        }
    }

    fn read_raw(&mut self, until: Instant) -> Result<Option<(u32, Value)>, Fail> {
        if !self.wait_for(8, until)? {
            return Ok(None);
        }
        let mut head = [0u8; 8];
        self.pipe.read_exact(&mut head).map_err(|_| Fail::Lost)?;
        let op = u32::from_le_bytes([head[0], head[1], head[2], head[3]]);
        let len = u32::from_le_bytes([head[4], head[5], head[6], head[7]]);
        if len > 1 << 20 {
            return Err(Fail::Lost);
        }
        // the body follows the header right away
        self.wait_for(len, Instant::now() + Duration::from_secs(3))?;
        let mut body = vec![0u8; len as usize];
        self.pipe.read_exact(&mut body).map_err(|_| Fail::Lost)?;
        Ok(Some((op, serde_json::from_slice(&body).unwrap_or(Value::Null))))
    }

    /// Throws away whatever Discord sent on its own (it may send events at any time).
    fn drain(&mut self) -> Result<(), Fail> {
        while self.waiting()? >= 8 {
            if self.read(Instant::now())?.is_none() {
                break;
            }
        }
        Ok(())
    }

    fn connect(client_id: &str) -> Result<Ipc, Fail> {
        let mut ipc = Ipc { pipe: open_pipe()?, nonce: 0 };
        ipc.write(0, &json!({ "v": 1, "client_id": client_id }))?;
        match ipc.read(Instant::now() + Duration::from_secs(5))? {
            // 2 = CLOSE: Discord turned the connection down (an unknown application id, for one)
            Some((2, v)) => Err(Fail::Refused(message(&v))),
            Some(_) => Ok(ipc),
            None => Err(Fail::Refused("Discord не ответил".into())),
        }
    }

    /// Sends SET_ACTIVITY and waits for Discord's answer to it.
    fn set_activity(&mut self, activity: Value) -> Result<(), Fail> {
        self.drain()?;
        self.nonce += 1;
        let nonce = format!("aniblox-{}-{}", std::process::id(), self.nonce);
        self.write(1, &json!({ "cmd": "SET_ACTIVITY", "args": { "pid": std::process::id(), "activity": activity }, "nonce": nonce }))?;
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            match self.read(until)? {
                Some((2, v)) => return Err(Fail::Refused(message(&v))),
                Some((_, v)) if v.get("nonce").and_then(|n| n.as_str()) == Some(nonce.as_str()) => {
                    return if v.get("evt").and_then(|e| e.as_str()) == Some("ERROR") { Err(Fail::Refused(message(&v))) } else { Ok(()) };
                }
                Some(_) => continue,
                // no answer at all: most likely shown, Discord is just slow
                None => return Ok(()),
            }
        }
    }
}

/// Discord's error text from an ERROR answer or a CLOSE frame.
fn message(v: &Value) -> String {
    let m = v.pointer("/data/message").or_else(|| v.get("message")).and_then(|m| m.as_str()).unwrap_or("");
    let t: String = m.trim().chars().take(200).collect();
    if t.is_empty() { "без пояснения".into() } else { t }
}

// ---------------------------------------------------------------- the status itself

/// Text Discord accepts: 2…128 characters, or nothing at all.
fn fit(s: &str) -> Option<String> {
    let t: String = s.trim().chars().take(128).collect();
    match t.chars().count() {
        0 => None,
        1 => Some(format!("{t} ")),
        _ => Some(t),
    }
}

/// The activity JSON. `simple` leaves out what Discord most often refuses: the game picture taken
/// from a link and the button. The AniBlox logo becomes the picture then.
fn activity(p: &Presence, simple: bool) -> Value {
    let mut a = serde_json::Map::new();
    if let Some(t) = fit(&p.details) {
        a.insert("details".into(), t.into());
    }
    if let Some(t) = fit(&p.state) {
        a.insert("state".into(), t.into());
    }
    if let Some(start) = p.start {
        a.insert("timestamps".into(), json!({ "start": start * 1000 }));
    }
    // The game's picture is the big image, the AniBlox mark the small badge;
    // without a game picture the mark becomes the big image instead.
    let mut assets = serde_json::Map::new();
    if let Some(t) = fit(&p.large_text) {
        assets.insert("large_text".into(), t.into());
    }
    if simple || p.large_image.is_empty() {
        assets.insert("large_image".into(), LOGO_ASSET.into());
    } else {
        assets.insert("large_image".into(), p.large_image.clone().into());
        assets.insert("small_image".into(), LOGO_ASSET.into());
        assets.insert("small_text".into(), "AniBlox".into());
    }
    a.insert("assets".into(), Value::Object(assets));
    if !simple {
        if let Some((label, url)) = &p.button {
            let label: String = label.chars().take(32).collect();
            a.insert("buttons".into(), json!([{ "label": label, "url": url }]));
        }
    }
    Value::Object(a)
}

static WORKER: OnceLock<Mutex<Sender<(String, Option<Presence>)>>> = OnceLock::new();

fn worker() -> Option<Sender<(String, Option<Presence>)>> {
    WORKER
        .get_or_init(|| {
            let (tx, rx) = channel::<(String, Option<Presence>)>();
            let _ = std::thread::Builder::new().name("discord".into()).spawn(move || {
                let mut client: Option<(String, Ipc)> = None;
                let mut want: Option<(String, Option<Presence>)> = None;
                let mut shown: Option<(String, Option<Presence>)> = None;
                loop {
                    match rx.recv_timeout(Duration::from_secs(15)) {
                        Ok(msg) => want = Some(msg),
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                    // Discord closed or restarted (an update, a crash): connect again and resend
                    if let Some((_, c)) = client.as_mut() {
                        if c.drain().is_err() {
                            crate::util::log("Discord: connection lost");
                            client = None;
                            shown = None;
                        }
                    }
                    let Some((id, presence)) = want.clone() else { continue };
                    if shown.as_ref() == Some(&(id.clone(), presence.clone())) {
                        continue;
                    }
                    if client.as_ref().map(|(cid, _)| cid != &id).unwrap_or(false) {
                        client = None;
                    }
                    let Some(p) = presence.clone().filter(|_| !id.is_empty()) else {
                        // nothing to show: clear it if connected, else there's nothing to clear
                        if let Some((_, c)) = client.as_mut() {
                            if c.set_activity(Value::Null).is_err() {
                                client = None;
                            }
                        }
                        set_state("idle", "");
                        shown = Some((id, None));
                        continue;
                    };
                    if client.is_none() {
                        match Ipc::connect(&id) {
                            Ok(c) => client = Some((id.clone(), c)),
                            // Discord isn't running (or is still starting): try again in 15 s
                            Err(Fail::Denied) => {
                                set_state("denied", "");
                                continue;
                            }
                            Err(Fail::Refused(m)) => {
                                set_state("refused", m);
                                continue;
                            }
                            Err(_) => {
                                set_state("none", "");
                                continue;
                            }
                        }
                    }
                    let Some((_, c)) = client.as_mut() else { continue };
                    match c.set_activity(activity(&p, false)) {
                        Ok(()) => set_state("ok", ""),
                        Err(Fail::Refused(full)) => {
                            // Discord refused something in it: show the plain version rather than nothing
                            match c.set_activity(activity(&p, true)) {
                                Ok(()) => set_state("simple", full),
                                Err(Fail::Refused(m)) => set_state("refused", m),
                                Err(_) => {
                                    client = None;
                                    continue;
                                }
                            }
                        }
                        Err(_) => {
                            // the pipe broke while sending: reconnect on the next round
                            client = None;
                            continue;
                        }
                    }
                    shown = Some((id, presence));
                }
            });
            Mutex::new(tx)
        })
        .lock()
        .ok()
        .map(|t| t.clone())
}

/// Shows (or with `None` clears) the status for the given Discord application.
pub fn set(app_id: &str, presence: Option<Presence>) {
    let id: String = app_id.trim().chars().filter(|c| c.is_ascii_digit()).collect();
    if let Some(w) = worker() {
        let _ = w.send((id, presence));
    }
}
