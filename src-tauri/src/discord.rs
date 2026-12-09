//! Discord status ("Rich Presence") through the Discord app on this PC (local IPC, no internet
//! service of ours). A background thread owns the connection, reconnects when Discord starts
//! later and quietly does nothing when Discord isn't running.

use discord_rich_presence::activity::{Activity, Assets, Button, Timestamps};

/// The AniBlox application on discord.com/developers (name and logo shown in the status).
pub const APP_ID: &str = "1580053716004900953";

/// Art asset key of the AniBlox logo in the Discord application.
const LOGO_ASSET: &str = "aniblox";
use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use std::sync::mpsc::{channel, RecvTimeoutError, Sender};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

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

static WORKER: OnceLock<Mutex<Sender<(String, Option<Presence>)>>> = OnceLock::new();

fn worker() -> Option<Sender<(String, Option<Presence>)>> {
    WORKER
        .get_or_init(|| {
            let (tx, rx) = channel::<(String, Option<Presence>)>();
            let _ = std::thread::Builder::new().name("discord".into()).spawn(move || {
                let mut client: Option<(String, DiscordIpcClient)> = None;
                let mut want: Option<(String, Option<Presence>)> = None;
                let mut shown: Option<(String, Option<Presence>)> = None;
                let mut told_offline = false;
                loop {
                    match rx.recv_timeout(Duration::from_secs(15)) {
                        Ok(msg) => want = Some(msg),
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => break,
                    }
                    let Some((id, presence)) = want.clone() else { continue };
                    if shown.as_ref() == Some(&(id.clone(), presence.clone())) {
                        continue;
                    }
                    if client.as_ref().map(|(cid, _)| cid != &id).unwrap_or(false) {
                        if let Some((_, mut c)) = client.take() {
                            let _ = c.close();
                        }
                    }
                    if client.is_none() {
                        if presence.is_none() || id.is_empty() {
                            shown = Some((id, None));
                            continue;
                        }
                        let mut c = DiscordIpcClient::new(&id);
                        if let Err(e) = c.connect() {
                            // Discord isn't running (or is still starting): try again in 15 s
                            if !told_offline {
                                crate::util::log(format!("Discord: no connection ({e})"));
                                told_offline = true;
                            }
                            continue;
                        }
                        told_offline = false;
                        client = Some((id.clone(), c));
                    }
                    let Some((_, c)) = client.as_mut() else { continue };
                    let res = match &presence {
                        Some(p) => {
                            // The game's picture is the big image, the AniBlox mark the small badge.
                            // "aniblox" is the art asset key uploaded in the Discord app's settings;
                            // without a game picture the mark becomes the big image instead.
                            // Discord refuses the whole status if any text is shorter than 2 characters
                            let (details, state, large_text) = (fit(&p.details), fit(&p.state), fit(&p.large_text));
                            let mut assets = Assets::new();
                            if let Some(t) = &large_text {
                                assets = assets.large_text(t.as_str());
                            }
                            if p.large_image.is_empty() {
                                assets = assets.large_image(LOGO_ASSET);
                            } else {
                                assets = assets.large_image(p.large_image.as_str()).small_image(LOGO_ASSET).small_text("AniBlox");
                            }
                            let mut a = Activity::new().assets(assets);
                            if let Some(t) = &details {
                                a = a.details(t.as_str());
                            }
                            if let Some(t) = &state {
                                a = a.state(t.as_str());
                            }
                            if let Some(start) = p.start {
                                a = a.timestamps(Timestamps::new().start(start * 1000));
                            }
                            if let Some((label, url)) = &p.button {
                                a = a.buttons(vec![Button::new(label.as_str(), url.as_str())]);
                            }
                            c.set_activity(a)
                        }
                        None => c.clear_activity(),
                    };
                    if res.is_ok() {
                        shown = Some((id, presence));
                    } else {
                        if let Err(e) = &res {
                            crate::util::log(format!("Discord: status refused ({e})"));
                        }
                        if let Some((_, mut c)) = client.take() {
                            let _ = c.close();
                        }
                        shown = None;
                    }
                }
            });
            Mutex::new(tx)
        })
        .lock()
        .ok()
        .map(|t| t.clone())
}

/// Text Discord accepts: 2…128 characters, or nothing at all.
fn fit(s: &str) -> Option<String> {
    let t: String = s.trim().chars().take(128).collect();
    match t.chars().count() {
        0 => None,
        1 => Some(format!("{t} ")),
        _ => Some(t),
    }
}

/// Shows (or with `None` clears) the status for the given Discord application.
pub fn set(app_id: &str, presence: Option<Presence>) {
    let id: String = app_id.trim().chars().filter(|c| c.is_ascii_digit()).collect();
    if let Some(w) = worker() {
        let _ = w.send((id, presence));
    }
}
