//! Wishlist: items from the Roblox catalog the player is waiting for. AniBlox looks at their
//! prices every few minutes and tells when one goes on sale, gets cheaper, or reaches the price
//! the player wants to pay (pop-up and Discord; the cloud does it while the PC is off).
//! Read-only: nothing is bought here, "Open" goes to the item's page on roblox.com.

use crate::auth;
use crate::util::{data_dir, read_json, write_json, Res};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::AppHandle;

const EVERY: Duration = Duration::from_secs(5 * 60);

/// An item as the catalog shows it now.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Item {
    pub id: u64,
    /// "Asset" or "Bundle"
    pub kind: String,
    pub name: String,
    pub icon: String,
    /// price in Robux when it's for sale (0 = free); None = off sale
    pub price: Option<i64>,
    /// cheapest copy from resellers (limited items)
    pub resale: Option<i64>,
    pub limited: bool,
}

impl Item {
    /// What it costs right now, the cheapest way.
    pub fn best(&self) -> Option<i64> {
        match (self.price, self.resale) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (a, b) => a.or(b),
        }
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct Wish {
    #[serde(flatten)]
    pub item: Item,
    /// the cheapest price when it was added
    pub added_price: Option<i64>,
    /// "tell me when it costs this much or less"
    pub target: Option<i64>,
    /// the target was reached and told about (told again only after the price goes back up)
    pub target_told: bool,
    pub added_at: u64,
}

fn path() -> std::path::PathBuf {
    data_dir().join("wishlist.json")
}

pub fn load() -> Vec<Wish> {
    read_json(&path()).unwrap_or_default()
}

fn save(list: &[Wish]) -> Res<()> {
    write_json(&path(), &list.to_vec())
}

fn kind_of(v: &Value) -> String {
    match &v["itemType"] {
        Value::String(s) if s.eq_ignore_ascii_case("bundle") => "Bundle".into(),
        Value::Number(n) if n.as_u64() == Some(2) => "Bundle".into(),
        _ => "Asset".into(),
    }
}

/// Price fields of a catalog entry (search results and item details look the same).
fn read_item(v: &Value) -> Item {
    let status = v["priceStatus"].as_str().unwrap_or("");
    let off = v["isOffSale"].as_bool().unwrap_or(false) || status.eq_ignore_ascii_case("Off Sale") || status.eq_ignore_ascii_case("OffSale");
    let restrictions: Vec<String> = v["itemRestrictions"].as_array().map(|a| a.iter().filter_map(|x| x.as_str().map(String::from)).collect()).unwrap_or_default();
    let limited = restrictions.iter().any(|r| r.contains("Limited") || r == "Collectible");
    // a limited that sold out has a price, but no copies left to buy from Roblox
    let sold_out = limited && v["unitsAvailableForConsumption"].as_i64() == Some(0);
    let price = if off || sold_out {
        None
    } else if status.eq_ignore_ascii_case("Free") {
        Some(0)
    } else {
        v["price"].as_i64()
    };
    let resale = v["lowestResalePrice"].as_i64().filter(|p| *p > 0).or_else(|| if limited { v["lowestPrice"].as_i64().filter(|p| *p > 0) } else { None });
    Item { id: v["id"].as_u64().unwrap_or(0), kind: kind_of(v), name: v["name"].as_str().unwrap_or("").to_string(), icon: String::new(), price, resale, limited }
}

/// Pictures for assets and bundles, in two requests.
async fn icons(items: &mut [Item]) {
    for (kind, url) in [("Asset", "https://thumbnails.roblox.com/v1/assets?assetIds="), ("Bundle", "https://thumbnails.roblox.com/v1/bundles/thumbnails?bundleIds=")] {
        let ids: Vec<String> = items.iter().filter(|i| i.kind == kind && i.icon.is_empty()).map(|i| i.id.to_string()).collect();
        if ids.is_empty() {
            continue;
        }
        for chunk in ids.chunks(100) {
            let Ok(v) = auth::get_json(&format!("{url}{}&size=150x150&format=Png&isCircular=false", chunk.join(","))).await else { continue };
            for t in v["data"].as_array().cloned().unwrap_or_default() {
                let (Some(id), Some(img)) = (t["targetId"].as_u64(), t["imageUrl"].as_str()) else { continue };
                if let Some(it) = items.iter_mut().find(|i| i.kind == kind && i.id == id) {
                    it.icon = img.to_string();
                }
            }
        }
    }
}

/// Current prices of these items (catalog details, 100 at a time).
async fn details(list: &[(u64, String)]) -> Res<Vec<Item>> {
    let mut out = Vec::new();
    for chunk in list.chunks(100) {
        let items: Vec<Value> = chunk.iter().map(|(id, kind)| json!({ "itemType": kind, "id": id })).collect();
        let v = auth::post_json("https://catalog.roblox.com/v1/catalog/items/details", &json!({ "items": items }), &[]).await?;
        out.extend(v["data"].as_array().cloned().unwrap_or_default().iter().map(read_item));
    }
    Ok(out)
}

#[derive(Serialize, Clone, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub items: Vec<Item>,
    pub next: String,
}

/// Catalog search (avatar items and bundles), 30 at a time.
#[tauri::command]
pub async fn catalog_search(keyword: String, cursor: String) -> Res<Page> {
    let mut url = format!("https://catalog.roblox.com/v1/search/items/details?Keyword={}&Limit=30&IncludeNotForSale=true", urlencode(keyword.trim()));
    if !cursor.is_empty() {
        url.push_str(&format!("&Cursor={}", urlencode(&cursor)));
    }
    let v = auth::get_json(&url).await?;
    let mut items: Vec<Item> = v["data"].as_array().cloned().unwrap_or_default().iter().map(read_item).filter(|i| i.id > 0).collect();
    icons(&mut items).await;
    Ok(Page { items, next: v["nextPageCursor"].as_str().unwrap_or("").to_string() })
}

fn urlencode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[tauri::command]
pub fn wish_get() -> Vec<Wish> {
    load()
}

/// Adds an item (from search, a friend's look, …). Its price is read fresh.
#[tauri::command]
pub async fn wish_add(id: u64, kind: String, name: String, icon: String) -> Res<Vec<Wish>> {
    let kind = if kind.eq_ignore_ascii_case("bundle") { "Bundle".to_string() } else { "Asset".to_string() };
    let mut list = load();
    if list.iter().any(|w| w.item.id == id && w.item.kind == kind) {
        return Ok(list);
    }
    let mut item = details(&[(id, kind.clone())]).await.ok().and_then(|d| d.into_iter().next()).unwrap_or(Item { id, kind: kind.clone(), name: name.clone(), ..Default::default() });
    if item.name.is_empty() {
        item.name = name;
    }
    item.icon = icon;
    if item.icon.is_empty() {
        let mut one = [item];
        icons(&mut one).await;
        item = one[0].clone();
    }
    let added_price = item.best();
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    list.insert(0, Wish { item, added_price, target: None, target_told: false, added_at: now });
    save(&list)?;
    crate::hooks::wishlist_changed();
    Ok(list)
}

#[tauri::command]
pub fn wish_remove(id: u64, kind: String) -> Res<Vec<Wish>> {
    let mut list = load();
    list.retain(|w| !(w.item.id == id && w.item.kind.eq_ignore_ascii_case(&kind)));
    save(&list)?;
    crate::hooks::wishlist_changed();
    Ok(list)
}

/// "Tell me when it costs this much or less" (None = any drop).
#[tauri::command]
pub fn wish_target(id: u64, kind: String, target: Option<i64>) -> Res<Vec<Wish>> {
    let mut list = load();
    if let Some(w) = list.iter_mut().find(|w| w.item.id == id && w.item.kind.eq_ignore_ascii_case(&kind)) {
        w.target = target.filter(|t| *t >= 0);
        w.target_told = false;
    }
    save(&list)?;
    crate::hooks::wishlist_changed();
    Ok(list)
}

/// Re-reads all prices now (also the "refresh" button).
#[tauri::command]
pub async fn wish_refresh(app: AppHandle) -> Res<Vec<Wish>> {
    check(&app).await
}

/// What happened to an item since the last look.
#[derive(Clone, Debug)]
pub enum Change {
    OnSale,
    Cheaper(i64),
    Target,
}

/// Reads prices, saves them, and tells about what changed (pop-up + Discord).
async fn check(app: &AppHandle) -> Res<Vec<Wish>> {
    let mut list = load();
    if list.is_empty() {
        return Ok(list);
    }
    let fresh = details(&list.iter().map(|w| (w.item.id, w.item.kind.clone())).collect::<Vec<_>>()).await?;
    let mut changes: Vec<(Wish, Change)> = Vec::new();
    for w in list.iter_mut() {
        let Some(now) = fresh.iter().find(|f| f.id == w.item.id && f.kind == w.item.kind) else { continue };
        let (old_price, old_best) = (w.item.price, w.item.best());
        let icon = std::mem::take(&mut w.item.icon);
        let name = if now.name.is_empty() { w.item.name.clone() } else { now.name.clone() };
        w.item = Item { icon, name, ..now.clone() };
        let best = w.item.best();
        if let Some(t) = w.target {
            match best {
                Some(b) if b <= t => {
                    if !w.target_told {
                        w.target_told = true;
                        changes.push((w.clone(), Change::Target));
                    }
                    continue;
                }
                _ => w.target_told = false,
            }
        }
        if old_price.is_none() && w.item.price.is_some() && old_best.is_none() {
            changes.push((w.clone(), Change::OnSale));
        } else if w.target.is_none() && !w.item.limited {
            // resale prices of limiteds jump up and down all day: those only count with a target
            if let (Some(o), Some(n)) = (old_price, w.item.price) {
                if n < o {
                    changes.push((w.clone(), Change::Cheaper(o)));
                }
            }
        }
    }
    save(&list)?;
    tell(app, &changes);
    Ok(list)
}

fn tell(app: &AppHandle, changes: &[(Wish, Change)]) {
    if changes.is_empty() {
        return;
    }
    crate::hooks::wish_changes(changes);
    let ru = crate::hooks::ru();
    for (w, c) in changes.iter().take(5) {
        let price = w.item.best().map(|p| if p == 0 { if ru { "бесплатно".to_string() } else { "free".to_string() } } else { format!("{p} R$") }).unwrap_or_default();
        let text = match c {
            Change::OnSale => if ru { format!("«{}» снова в продаже: {price}", w.item.name) } else { format!("\"{}\" is on sale again: {price}", w.item.name) },
            Change::Cheaper(old) => if ru { format!("«{}» подешевела: {old} → {price}", w.item.name) } else { format!("\"{}\" got cheaper: {old} → {price}", w.item.name) },
            Change::Target => if ru { format!("«{}» по заданной цене: {price}", w.item.name) } else { format!("\"{}\" hit your price: {price}", w.item.name) },
        };
        crate::notify::wish(app, text, w.item.icon.clone(), page_url(&w.item));
    }
}

pub fn page_url(i: &Item) -> String {
    if i.kind == "Bundle" {
        format!("https://www.roblox.com/bundles/{}", i.id)
    } else {
        format!("https://www.roblox.com/catalog/{}", i.id)
    }
}

/// Background check while AniBlox runs.
pub fn start(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(45)).await;
        loop {
            if crate::auth::cookie().is_some() {
                if let Err(e) = check(&app).await {
                    crate::util::log(format!("wishlist: {e}"));
                }
            }
            tokio::time::sleep(EVERY).await;
        }
    });
}
