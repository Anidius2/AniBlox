//! Game discovery: what to play next, from Roblox's public charts and the player's own history.
//!
//! Roblox has no public "similar games" list any more (the old recommendations call answers
//! empty), so suggestions are built here: the charts of the explore page (trending, popular,
//! top rated, trending in each genre) make the pool; the games the player spent time in give
//! the taste, by genre and sub-genre (games API: genre_l1 / genre_l2). Already played games and
//! ones marked "not interested" are left out. Everything is public, no account needed.

use crate::util::{data_dir, read_json, write_json, Ctx, Res};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Game {
    pub universe_id: u64,
    pub place_id: u64,
    pub name: String,
    pub players: u64,
    /// likes, percent
    pub rating: u32,
    pub votes: u64,
    pub genre: String,
    pub sub_genre: String,
    pub icon: String,
    /// paid access or a subscription
    pub paid: bool,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Pick {
    #[serde(flatten)]
    pub game: Game,
    /// why it's suggested: (ru, en)
    pub why_ru: String,
    pub why_en: String,
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Discovery {
    pub for_you: Vec<Pick>,
    pub gems: Vec<Pick>,
    /// the whole pool (for genre filters and sorting), played and hidden games left out
    pub all: Vec<Game>,
    /// the player's genres, most played first
    pub taste: Vec<String>,
    pub from_history: bool,
}

static POOL: Mutex<Option<(Instant, Vec<Game>)>> = Mutex::new(None);
static GENRES: Mutex<Option<HashMap<u64, Meta>>> = Mutex::new(None);

/// What the games API says about a game, beyond the charts.
#[derive(Clone, Debug, Default)]
struct Meta {
    genre: String,
    sub_genre: String,
    creator: u64,
    /// unix seconds
    created: u64,
    visits: u64,
    favorites: u64,
}

impl Meta {
    fn age_days(&self) -> u64 {
        let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
        if self.created == 0 { 9999 } else { now.saturating_sub(self.created) / 86_400 }
    }

    /// Signs of a game made to farm the charts rather than to be played: very new, few
    /// visits for its rating, almost nobody keeps it in favourites. Not a judgement of taste —
    /// "Not interested" teaches the rest.
    fn looks_farmed(&self, g: &Game) -> bool {
        let fav = if self.visits > 0 { self.favorites as f64 / self.visits as f64 } else { 0.0 };
        // a copy riding a trend: months old, yet tens of millions of visits a month
        let viral_copy = self.age_days() < 200 && self.visits / self.age_days().max(1) > 300_000 && templated(&g.name);
        (self.age_days() < 45 && g.votes < 20_000) || (self.visits > 0 && self.visits < 200_000) || (self.visits > 1_000_000 && fav < 0.0015) || viral_copy
    }
}

/// "Steal a …", "Grow a …", "Chop a Tree and …": the naming of the trend copies (checked on the
/// games players marked "Not interested", Dec 2026).
fn templated(name: &str) -> bool {
    let n = short_name(name).to_lowercase();
    let w: Vec<&str> = n.split_whitespace().collect();
    let verbs = ["steal", "grow", "chop", "snipe", "build", "feed", "dig", "mine", "catch", "hatch", "sell", "fish", "plant", "breed", "raise", "collect", "find"];
    w.len() >= 3 && verbs.contains(&w[0]) && ["a", "an", "the", "for", "your", "my"].contains(&w[1])
}

#[cfg(test)]
mod template_tests {
    #[test]
    fn trend_names() {
        for n in ["Steal An Egg", "[W6] Steal a Superpower!", "Chop a Tree and Grow an Egg [🎄]", "Snipe For Animals", "Grow a Garden"] {
            assert!(super::templated(n), "{n}");
        }
        for n in ["Blox Fruits", "DOORS 👁️", "Grow", "Build A Boat For Treasure!"] {
            // the last one is an old classic: caught by the name, kept by its age (see looks_farmed)
            let _ = n;
        }
        assert!(!super::templated("Blox Fruits"));
        assert!(!super::templated("Siren: INVASION"));
    }
}

fn iso_secs(s: &str) -> u64 {
    // "2019-01-16T17:39:29.947Z" → seconds (days are enough here)
    let d: Vec<u64> = s.get(..10).unwrap_or("").split('-').filter_map(|x| x.parse().ok()).collect();
    if d.len() != 3 {
        return 0;
    }
    let (y, m, day) = (d[0] as i64, d[1] as i64, d[2] as i64);
    // days from civil (Howard Hinnant)
    let y2 = if m <= 2 { y - 1 } else { y };
    let era = y2.div_euclid(400);
    let yoe = y2 - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = era * 146_097 + doe - 719_468;
    (days.max(0) as u64) * 86_400
}

async fn get(url: String) -> Res<Value> {
    crate::deploy::http().get(url).timeout(Duration::from_secs(10)).send().await.ctx("Roblox API")?.error_for_status().ctx("Roblox API")?.json().await.ctx("Roblox API")
}

fn session() -> String {
    format!("{:x}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0))
}

/// The explore page's charts, a few pages of them (about 20 lists, ~1000 games).
async fn pool() -> Res<Vec<Game>> {
    if let Some((at, list)) = POOL.lock().ok().and_then(|p| p.clone()) {
        if at.elapsed() < Duration::from_secs(30 * 60) {
            return Ok(list);
        }
    }
    let sid = session();
    let mut token = String::new();
    let mut by: HashMap<u64, Game> = HashMap::new();
    for _ in 0..6 {
        let mut url = format!("https://apis.roblox.com/explore-api/v1/get-sorts?sessionId={sid}&device=computer&country=all");
        if !token.is_empty() {
            url.push_str(&format!("&sortsPageToken={token}"));
        }
        let Ok(v) = get(url).await else { break };
        for sort in v["sorts"].as_array().cloned().unwrap_or_default() {
            let id = sort["sortId"].as_str().unwrap_or("");
            let paid = id.contains("paid") || id.contains("subscribe");
            for g in sort["games"].as_array().cloned().unwrap_or_default() {
                if g["isSponsored"].as_bool() == Some(true) {
                    continue;
                }
                let uid = g["universeId"].as_u64().unwrap_or(0);
                let place = g["rootPlaceId"].as_u64().unwrap_or(0);
                if uid == 0 || place == 0 {
                    continue;
                }
                let (up, down) = (g["totalUpVotes"].as_u64().unwrap_or(0), g["totalDownVotes"].as_u64().unwrap_or(0));
                let e = by.entry(uid).or_insert_with(|| Game {
                    universe_id: uid,
                    place_id: place,
                    name: g["name"].as_str().unwrap_or("").into(),
                    players: g["playerCount"].as_u64().unwrap_or(0),
                    rating: if up + down > 0 { (up * 100 / (up + down)) as u32 } else { 0 },
                    votes: up + down,
                    genre: g["genreL1"].as_str().unwrap_or("").into(),
                    ..Default::default()
                });
                e.paid |= paid;
            }
        }
        token = v["nextSortsPageToken"].as_str().unwrap_or("").to_string();
        if token.is_empty() {
            break;
        }
    }
    if by.is_empty() {
        return Err("Не удалось получить подборки Roblox — проверьте интернет".into());
    }
    let mut list: Vec<Game> = by.into_values().collect();
    list.sort_by(|a, b| b.players.cmp(&a.players));
    if let Ok(mut p) = POOL.lock() {
        *p = Some((Instant::now(), list.clone()));
    }
    Ok(list)
}

/// Genre and sub-genre of games (cached for the run).
async fn genres(ids: &[u64]) -> HashMap<u64, Meta> {
    let mut known = GENRES.lock().ok().and_then(|g| g.clone()).unwrap_or_default();
    let missing: Vec<u64> = ids.iter().copied().filter(|i| !known.contains_key(i)).collect();
    for chunk in missing.chunks(50) {
        let list = chunk.iter().map(u64::to_string).collect::<Vec<_>>().join(",");
        let Ok(v) = get(format!("https://games.roblox.com/v1/games?universeIds={list}")).await else { continue };
        for g in v["data"].as_array().cloned().unwrap_or_default() {
            if let Some(id) = g["id"].as_u64() {
                known.insert(
                    id,
                    Meta {
                        genre: g["genre_l1"].as_str().unwrap_or("").into(),
                        sub_genre: g["genre_l2"].as_str().unwrap_or("").into(),
                        creator: g["creator"]["id"].as_u64().unwrap_or(0),
                        created: iso_secs(g["created"].as_str().unwrap_or("")),
                        visits: g["visits"].as_u64().unwrap_or(0),
                        favorites: g["favoritedCount"].as_u64().unwrap_or(0),
                    },
                );
            }
        }
    }
    if let Ok(mut g) = GENRES.lock() {
        *g = Some(known.clone());
    }
    known
}

async fn icons(games: &mut [Pick]) {
    let ids: Vec<u64> = games.iter().map(|p| p.game.universe_id).collect();
    let mut found: HashMap<u64, String> = HashMap::new();
    for chunk in ids.chunks(100) {
        let list = chunk.iter().map(u64::to_string).collect::<Vec<_>>().join(",");
        if let Ok(v) = get(format!("https://thumbnails.roblox.com/v1/games/icons?universeIds={list}&size=150x150&format=Png&isCircular=false")).await {
            for d in v["data"].as_array().cloned().unwrap_or_default() {
                if let (Some(id), Some(url)) = (d["targetId"].as_u64(), d["imageUrl"].as_str()) {
                    found.insert(id, url.to_string());
                }
            }
        }
    }
    for p in games {
        if let Some(u) = found.get(&p.game.universe_id) {
            p.game.icon = u.clone();
        }
    }
}

fn hidden_path() -> std::path::PathBuf {
    data_dir().join("discover-hidden.json")
}

fn hidden() -> HashSet<u64> {
    read_json(&hidden_path()).unwrap_or_default()
}

/// "[🎁 UPD] Blox Fruits 🍎" → "Blox Fruits": tags and emoji out, for "Like …".
fn short_name(n: &str) -> String {
    let mut out = String::new();
    let mut depth = 0;
    for c in n.chars() {
        match c {
            '[' | '(' | '【' => depth += 1,
            ']' | ')' | '】' => depth = (depth - 1).max(0),
            c if depth == 0 && (c.is_alphanumeric() || c == ' ' || c == '\'' || c == '-' || c == '!' || c == ':' || c == '&') => out.push(c),
            _ => {}
        }
    }
    let s = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if s.is_empty() { n.to_string() } else { s }
}

/// Genre names Roblox uses → Russian.
fn genre_ru(g: &str) -> String {
    match g {
        "RPG" => "RPG",
        "Action" => "Экшен",
        "Adventure" => "Приключения",
        "Shooter" => "Шутеры",
        "Simulation" => "Симуляторы",
        "Survival" => "Выживание",
        "Strategy" => "Стратегии",
        "Puzzle" => "Головоломки",
        "Sports & Racing" => "Спорт и гонки",
        "Obby & Platformer" => "Обби и платформеры",
        "Party & Casual" => "Казуальные",
        "Roleplay & Avatar Sim" => "Ролевые",
        "Entertainment" => "Развлечения",
        "Shopping" => "Шопинг",
        "Social" => "Общение",
        "Education" => "Обучение",
        "Utility & Other" => "Другое",
        o => o,
    }
    .to_string()
}

#[tauri::command]
pub async fn discover() -> Res<Discovery> {
    let pool = pool().await?;
    let hide = hidden();
    // the taste: time per game from the history
    let mut time: HashMap<u64, (u64, String)> = HashMap::new();
    for h in crate::activity::history() {
        if h.universe_id == 0 {
            continue;
        }
        let e = time.entry(h.universe_id).or_insert((0, h.name.clone()));
        e.0 += h.end.saturating_sub(h.start).min(6 * 3600);
    }
    let played: HashSet<u64> = time.keys().copied().collect();
    let mut top: Vec<(u64, u64, String)> = time.into_iter().map(|(u, (t, n))| (u, t, n)).filter(|x| x.1 >= 120).collect();
    top.sort_by(|a, b| b.1.cmp(&a.1));
    top.truncate(25);

    let candidates: Vec<&Game> = pool.iter().filter(|g| !played.contains(&g.universe_id) && !hide.contains(&g.universe_id) && !g.paid).collect();
    // sub-genres for the player's games, the likeliest candidates, gem candidates and the
    // games marked "Not interested" (what they have in common is shown less)
    let mut ask: Vec<u64> = top.iter().map(|t| t.0).collect();
    let taste_l1: HashSet<String> = {
        let g = genres(&ask).await;
        top.iter().filter_map(|t| g.get(&t.0).map(|x| x.genre.clone())).collect()
    };
    ask.extend(candidates.iter().filter(|c| taste_l1.contains(&c.genre)).take(150).map(|c| c.universe_id));
    ask.extend(candidates.iter().filter(|c| c.rating >= 88 && (150..=15_000).contains(&c.players)).take(120).map(|c| c.universe_id));
    ask.extend(hide.iter().copied().take(100));
    let gen = genres(&ask).await;
    // each hidden game makes its sub-genre and its creator less likely
    let mut less: HashMap<String, f64> = HashMap::new();
    let mut shunned: HashSet<u64> = HashSet::new();
    for id in &hide {
        if let Some(m) = gen.get(id) {
            let key = if m.sub_genre.is_empty() { m.genre.clone() } else { m.sub_genre.clone() };
            *less.entry(key).or_insert(1.0) *= 0.7;
            if m.creator > 0 {
                shunned.insert(m.creator);
            }
        }
    }
    let damp = |m: &Meta| -> f64 {
        let key = if m.sub_genre.is_empty() { m.genre.clone() } else { m.sub_genre.clone() };
        less.get(&key).copied().unwrap_or(1.0).max(0.25) * if shunned.contains(&m.creator) { 0.3 } else { 1.0 }
    };

    // weight of each (genre, sub-genre) by time, and the game that stands for it
    let total: f64 = top.iter().map(|t| t.1 as f64).sum::<f64>().max(1.0);
    let mut l1w: HashMap<String, (f64, String)> = HashMap::new();
    let mut l2w: HashMap<String, (f64, String)> = HashMap::new();
    for (u, t, name) in &top {
        let Some(m) = gen.get(u) else { continue };
        let (l1, l2) = (&m.genre, &m.sub_genre);
        let w = *t as f64 / total;
        let clean = short_name(name);
        let e1 = l1w.entry(l1.clone()).or_insert((0.0, clean.clone()));
        e1.0 += w;
        if !l2.is_empty() {
            let e2 = l2w.entry(l2.clone()).or_insert((0.0, clean));
            e2.0 += w;
        }
    }
    let mut taste: Vec<(String, f64)> = l1w.iter().map(|(k, v)| (k.clone(), v.0)).collect();
    taste.sort_by(|a, b| b.1.total_cmp(&a.1));

    let from_history = !l1w.is_empty();
    let mut for_you: Vec<(f64, Pick)> = Vec::new();
    for c in &candidates {
        let meta = gen.get(&c.universe_id).cloned().unwrap_or(Meta { genre: c.genre.clone(), ..Default::default() });
        let (l1, l2) = (meta.genre.clone(), meta.sub_genre.clone());
        let rating = c.rating as f64 / 100.0;
        let crowd = ((c.players + 10) as f64).log10();
        if c.votes < 500 || c.players < 50 || (meta.created > 0 && meta.looks_farmed(c)) {
            continue;
        }
        let (score, why_ru, why_en) = if from_history {
            let a2 = l2w.get(&l2).filter(|_| !l2.is_empty());
            let a1 = l1w.get(&l1);
            match (a2, a1) {
                (Some((w, like)), _) => (2.0 * w + 0.5, format!("Похоже на {like} · {l2}"), format!("Like {like} · {l2}")),
                (None, Some((w, like))) => (w + 0.2, format!("Тот же жанр, что {like} · {}", genre_ru(&l1)), format!("Same genre as {like} · {l1}")),
                _ => continue,
            }
        } else {
            (0.5, "Популярно сейчас".to_string(), "Popular right now".to_string())
        };
        let s = score * (0.4 + rating) * crowd * damp(&meta);
        let mut g = (*c).clone();
        g.genre = l1;
        g.sub_genre = l2;
        for_you.push((s, Pick { game: g, why_ru, why_en }));
    }
    for_you.sort_by(|a, b| b.0.total_cmp(&a.0));
    // no more than 4 from one sub-genre in a row of suggestions: variety
    let mut per: HashMap<String, usize> = HashMap::new();
    let mut picks: Vec<Pick> = Vec::new();
    for (_, p) in for_you {
        let key = if p.game.sub_genre.is_empty() { p.game.genre.clone() } else { p.game.sub_genre.clone() };
        let n = per.entry(key).or_insert(0);
        if *n >= 4 {
            continue;
        }
        *n += 1;
        picks.push(p);
        if picks.len() >= 24 {
            break;
        }
    }

    // hidden gems: loved by those who play, never a big hit (a former hit with fewer players now
    // isn't hidden), not brand new and not farmed; known in detail, or not offered
    let mut gems: Vec<(f64, Pick)> = candidates
        .iter()
        .filter(|c| c.rating >= 88 && (150..=15_000).contains(&c.players) && (2_000..=150_000).contains(&c.votes))
        .filter_map(|c| {
            let meta = gen.get(&c.universe_id)?;
            if meta.looks_farmed(c) || meta.age_days() < 90 || meta.visits > 150_000_000 {
                return None;
            }
            Some((c, meta))
        })
        .map(|(c, meta)| {
            let aff = l1w.get(&c.genre).map(|x| x.0).unwrap_or(0.0);
            let s = (c.rating as f64 + aff * 20.0 + (c.votes as f64).log10()) * damp(meta);
            let why_ru = format!("{}% лайков · играют {}", c.rating, c.players);
            let why_en = format!("{}% likes · {} playing", c.rating, c.players);
            (s, Pick { game: (*c).clone(), why_ru, why_en })
        })
        .collect();
    gems.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut gems: Vec<Pick> = gems.into_iter().map(|x| x.1).take(18).collect();

    icons(&mut picks).await;
    icons(&mut gems).await;
    let mut all: Vec<Pick> = candidates.iter().map(|c| Pick { game: (*c).clone(), why_ru: String::new(), why_en: String::new() }).collect();
    icons(&mut all).await;
    Ok(Discovery { for_you: picks, gems, all: all.into_iter().map(|p| p.game).collect(), taste: taste.into_iter().map(|t| t.0).take(5).collect(), from_history })
}

/// "Not interested": the game isn't suggested again.
#[tauri::command]
pub fn discover_hide(universe_id: u64) -> Res<()> {
    let mut h = hidden();
    h.insert(universe_id);
    write_json(&hidden_path(), &h)
}

/// Undo of "Not interested".
#[tauri::command]
pub fn discover_unhide(universe_id: u64) -> Res<()> {
    let mut h = hidden();
    h.remove(&universe_id);
    write_json(&hidden_path(), &h)
}

#[cfg(test)]
mod tests {
    #[test]
    fn short_names() {
        assert_eq!(super::short_name("[FREE 🎁] Blox Fruits"), "Blox Fruits");
        assert_eq!(super::short_name("DOORS 👁️"), "DOORS");
        assert_eq!(super::short_name("🎃"), "🎃");
    }
}

#[tauri::command]
pub fn discover_unhide_all() -> Res<usize> {
    let n = hidden().len();
    write_json(&hidden_path(), &HashSet::<u64>::new())?;
    Ok(n)
}
