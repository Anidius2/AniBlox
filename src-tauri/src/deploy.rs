//! Installing and updating Roblox the way the official installer does:
//! 1. clientsettingscdn tells the newest version ("version-xxxxxxxx").
//! 2. setup.rbxcdn.com/channel/common/<version>-rbxPkgManifest.txt lists the zip packages
//!    (name, MD5, packed size, size).
//! 3. Each package is downloaded, checked against its MD5 and unpacked into the folder the
//!    package map below says. The map mirrors Bloxstrap's (Bloxstrap/AppData/CommonAppData.cs).

use crate::settings::Settings;
use crate::util::{data_dir, read_json, write_json, Ctx, Res};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

const PACKAGE_MAP: &[(&str, &str)] = &[
    ("RobloxApp.zip", ""),
    ("Libraries.zip", ""),
    ("redist.zip", ""),
    ("shaders.zip", "shaders/"),
    ("ssl.zip", "ssl/"),
    ("WebView2.zip", ""),
    ("content-avatar.zip", "content/avatar/"),
    ("content-configs.zip", "content/configs/"),
    ("content-fonts.zip", "content/fonts/"),
    ("content-sky.zip", "content/sky/"),
    ("content-sounds.zip", "content/sounds/"),
    ("content-textures2.zip", "content/textures/"),
    ("content-models.zip", "content/models/"),
    ("content-textures3.zip", "PlatformContent/pc/textures/"),
    ("content-terrain.zip", "PlatformContent/pc/terrain/"),
    ("content-platform-fonts.zip", "PlatformContent/pc/fonts/"),
    ("content-platform-dictionaries.zip", "PlatformContent/pc/shared_compression_dictionaries/"),
    ("extracontent-luapackages.zip", "ExtraContent/LuaPackages/"),
    ("extracontent-translations.zip", "ExtraContent/translations/"),
    ("extracontent-models.zip", "ExtraContent/models/"),
    ("extracontent-textures.zip", "ExtraContent/textures/"),
    ("extracontent-places.zip", "ExtraContent/places/"),
];

/// AniBlox itself runs on WebView2, so the runtime is always there already.
const SKIPPED: &[&str] = &["WebView2RuntimeInstaller.zip"];

const MIRRORS: &[&str] = &[
    "https://setup.rbxcdn.com",
    "https://setup-aws.rbxcdn.com",
    "https://setup-ak.rbxcdn.com",
    "https://roblox-setup.cachefly.net",
    "https://s3.amazonaws.com/setup.roblox.com",
];

const APP_SETTINGS_XML: &str = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\r\n<Settings>\r\n\t<ContentFolder>content</ContentFolder>\r\n\t<BaseUrl>http://www.roblox.com</BaseUrl>\r\n</Settings>\r\n";

pub const EXE: &str = crate::procs::ROBLOX_EXE;

#[derive(Serialize, Deserialize, Default, Clone, Debug)]
#[serde(rename_all = "camelCase", default)]
pub struct InstallState {
    pub version_guid: String,
    pub version: String,
    pub channel: String,
}

fn state_path() -> PathBuf {
    data_dir().join("install.json")
}

pub fn installed() -> InstallState {
    read_json(&state_path()).unwrap_or_default()
}

pub fn versions_dir(settings: &Settings) -> PathBuf {
    settings.install_root().join("Versions")
}

/// Folder of the installed version, if its exe is really there.
pub fn installed_dir(settings: &Settings) -> Option<PathBuf> {
    let st = installed();
    if st.version_guid.is_empty() {
        return None;
    }
    let dir = versions_dir(settings).join(&st.version_guid);
    dir.join(EXE).exists().then_some(dir)
}

#[derive(Deserialize, Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ClientVersion {
    pub version: String,
    pub client_version_upload: String,
}

/// One shared client for the whole app: connections and TLS sessions are reused,
/// so a burst of API calls doesn't pay a fresh handshake each time. Cloning is cheap.
pub fn http() -> reqwest::Client {
    static CLIENT: std::sync::OnceLock<reqwest::Client> = std::sync::OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .user_agent(concat!("AniBlox/", env!("CARGO_PKG_VERSION")))
                .connect_timeout(Duration::from_secs(10))
                // a connection that goes silent mid-answer is dropped: some providers (Russia)
                // stall Roblox and Cloudflare traffic instead of refusing it, and without this
                // a request could wait forever; long downloads still work, they keep reading
                .read_timeout(Duration::from_secs(20))
                .pool_idle_timeout(Duration::from_secs(60))
                .build()
                .unwrap_or_default()
        })
        .clone()
}

pub async fn latest(client: &reqwest::Client, channel: &str) -> Res<ClientVersion> {
    let path = if channel == "production" {
        "/v2/client-version/WindowsPlayer".to_string()
    } else {
        format!("/v2/client-version/WindowsPlayer/channel/{channel}")
    };
    let mut last = String::new();
    for host in ["https://clientsettingscdn.roblox.com", "https://clientsettings.roblox.com"] {
        match client.get(format!("{host}{path}")).timeout(Duration::from_secs(15)).send().await {
            Ok(r) if r.status().is_success() => return r.json().await.ctx("Ответ о версии Roblox"),
            Ok(r) if matches!(r.status().as_u16(), 401 | 403 | 404) && channel != "production" => {
                return Err(format!("Канал «{channel}» недоступен (код {}). Верни канал production.", r.status().as_u16()))
            }
            Ok(r) => last = format!("код {}", r.status().as_u16()),
            Err(e) => last = e.to_string(),
        }
    }
    Err(format!("Не удалось узнать версию Roblox: {last}"))
}

/// All mirrors asked at once; the ones that answer come back fastest first.
/// The first mirror in the list used to win even when it crawled from this country.
async fn rank_mirrors(client: &reqwest::Client) -> Res<Vec<&'static str>> {
    let mut probes = tokio::task::JoinSet::new();
    for m in MIRRORS {
        let client = client.clone();
        probes.spawn(async move {
            let started = std::time::Instant::now();
            let ok = client
                .get(format!("{m}/versionStudio"))
                .timeout(Duration::from_secs(8))
                .send()
                .await
                .map(|r| r.status().is_success())
                .unwrap_or(false);
            (ok, *m, started.elapsed())
        });
    }
    let mut found = Vec::new();
    while let Some(r) = probes.join_next().await {
        if let Ok((true, m, t)) = r {
            found.push((t, m));
        }
    }
    found.sort_by_key(|(t, _)| *t);
    if found.is_empty() {
        return Err("Серверы загрузки Roblox недоступны. Проверьте подключение.".into());
    }
    Ok(found.into_iter().map(|(_, m)| m).collect())
}

#[derive(Clone, Debug)]
pub struct Package {
    pub name: String,
    pub md5: String,
    pub packed: u64,
}

pub fn parse_manifest(text: &str) -> Res<Vec<Package>> {
    let mut lines = text.lines().map(str::trim);
    if lines.next() != Some("v0") {
        return Err("Неизвестный формат списка пакетов Roblox".into());
    }
    let mut out = Vec::new();
    loop {
        let (Some(name), Some(md5), Some(packed), Some(_size)) = (lines.next(), lines.next(), lines.next(), lines.next()) else {
            break;
        };
        if name.is_empty() || name == "RobloxPlayerLauncher.exe" {
            break;
        }
        out.push(Package { name: name.into(), md5: md5.to_lowercase(), packed: packed.parse().unwrap_or(0) });
    }
    if out.is_empty() {
        return Err("Список пакетов Roblox пуст".into());
    }
    Ok(out)
}

fn md5_of(path: &Path) -> Option<String> {
    let mut file = std::fs::File::open(path).ok()?;
    let mut hasher = Md5::new();
    std::io::copy(&mut file, &mut hasher).ok()?;
    Some(hex::encode(hasher.finalize()))
}

/// A connection that sends nothing for this long is dropped and the file is asked from another mirror.
const STALL: Duration = Duration::from_secs(15);
/// After this warm-up a download slower than MIN_SPEED moves to another mirror.
const WARMUP: Duration = Duration::from_secs(12);
const MIN_SPEED: u64 = 48 * 1024;

/// `mirrors` are tried in turn: a stalled or crawling connection no longer holds the whole install.
async fn download(client: &reqwest::Client, mirrors: &[String], pkg: &Package, dest: &Path, done: &AtomicU64) -> Res<()> {
    let mut last_err = String::new();
    let tries = (mirrors.len() * 2).clamp(3, 6);
    for attempt in 0..tries {
        if attempt > 0 {
            tokio::time::sleep(Duration::from_millis(700)).await;
        }
        let url = format!("{}-{}", mirrors[attempt % mirrors.len()], pkg.name);
        let mut counted = 0u64;
        let tmp = dest.with_extension("part");
        // streamed straight to disk with the hash computed on the way: little memory use
        let result: Res<String> = async {
            use tokio::io::AsyncWriteExt;
            let mut resp = tokio::time::timeout(STALL, client.get(&url).send())
                .await
                .map_err(|_| "сервер не отвечает".to_string())?
                .ctx("Загрузка")?;
            if !resp.status().is_success() {
                return Err(format!("код {}", resp.status().as_u16()));
            }
            let file = tokio::fs::File::create(&tmp).await.ctx("Запись загрузки")?;
            let mut file = tokio::io::BufWriter::with_capacity(1 << 20, file);
            let mut hasher = Md5::new();
            let started = std::time::Instant::now();
            loop {
                let chunk = tokio::time::timeout(STALL, resp.chunk())
                    .await
                    .map_err(|_| "загрузка зависла".to_string())?
                    .ctx("Загрузка")?;
                let Some(chunk) = chunk else { break };
                hasher.update(&chunk);
                file.write_all(&chunk).await.ctx("Запись загрузки")?;
                counted += chunk.len() as u64;
                done.fetch_add(chunk.len() as u64, Ordering::Relaxed);
                let secs = started.elapsed();
                // the last try keeps going whatever the speed: slow is better than nothing
                if attempt + 1 < tries && secs > WARMUP && counted < pkg.packed && counted / secs.as_secs().max(1) < MIN_SPEED {
                    return Err("слишком медленно".into());
                }
            }
            file.flush().await.ctx("Запись загрузки")?;
            Ok(hex::encode(hasher.finalize()))
        }
        .await;
        match result {
            Ok(hash) if hash == pkg.md5 => {
                tokio::fs::rename(&tmp, dest).await.ctx("Запись загрузки")?;
                return Ok(());
            }
            Ok(_) => last_err = "файл повреждён (MD5 не совпал)".into(),
            Err(e) => last_err = e,
        }
        let _ = tokio::fs::remove_file(&tmp).await;
        done.fetch_sub(counted, Ordering::Relaxed);
    }
    Err(format!("{}: {last_err}", pkg.name))
}

/// Unpacks a package, refusing any path that would escape the target folder.
fn extract(zip_path: &Path, target: &Path) -> Res<()> {
    let file = std::fs::File::open(zip_path).ctx("Открытие пакета")?;
    let mut archive = zip::ZipArchive::new(std::io::BufReader::new(file)).ctx("Пакет повреждён")?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).ctx("Пакет повреждён")?;
        let name = entry.name().replace('\\', "/");
        let mut out = target.to_path_buf();
        let mut ok = true;
        for part in name.split('/').filter(|p| !p.is_empty() && *p != ".") {
            if part == ".." || part.contains(':') {
                ok = false;
                break;
            }
            out.push(part);
        }
        if !ok || out == target {
            continue;
        }
        if name.ends_with('/') {
            std::fs::create_dir_all(&out).ctx("Распаковка")?;
            continue;
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent).ctx("Распаковка")?;
        }
        let mut f = std::fs::File::create(&out).ctx("Распаковка")?;
        std::io::copy(&mut entry, &mut f).ctx("Распаковка")?;
    }
    Ok(())
}

/// Progress reporter: phase ("download" / "extract") and 0..1.
pub type Report<'a> = &'a (dyn Fn(&str, Option<f64>) + Send + Sync);

/// Makes sure the newest Roblox is installed and returns its folder.
/// Without internet an already installed version is used as is.
pub async fn ensure(settings: &Settings, force: bool, report: Report<'_>) -> Res<PathBuf> {
    let client = http();
    let channel = settings.channel();
    let current = installed_dir(settings);
    let latest = match latest(&client, &channel).await {
        Ok(v) => v,
        Err(e) => return current.ok_or(e),
    };
    let guid = latest.client_version_upload.clone();
    if !guid.starts_with("version-") || guid.contains(['/', '\\', '.']) {
        return Err(format!("Странный номер версии Roblox: {guid}"));
    }
    if !force {
        if let Some(dir) = &current {
            if installed().version_guid == guid {
                return Ok(dir.clone());
            }
        }
    }
    if crate::procs::roblox_running() && current.is_some() && !force {
        // can't replace files of a running game; the update happens next time
        return Ok(current.unwrap_or_default());
    }

    let mirrors = rank_mirrors(&client).await?;
    let bases: Arc<Vec<String>> = Arc::new(mirrors.iter().map(|m| format!("{m}/channel/common/{guid}")).collect());
    let mut manifest = Err(String::new());
    for base in bases.iter() {
        manifest = async {
            client
                .get(format!("{base}-rbxPkgManifest.txt"))
                .timeout(Duration::from_secs(20))
                .send()
                .await
                .ctx("Список пакетов")?
                .error_for_status()
                .ctx("Список пакетов")?
                .text()
                .await
                .ctx("Список пакетов")
        }
        .await;
        if manifest.is_ok() {
            break;
        }
    }
    let manifest = manifest?;
    // only packages with a known folder: the manifest also lists RobloxPlayerInstaller.exe,
    // which AniBlox replaces and doesn't need
    let packages: Vec<Package> = parse_manifest(&manifest)?
        .into_iter()
        .filter(|p| {
            let known = PACKAGE_MAP.iter().any(|(n, _)| *n == p.name);
            if !known && p.name.ends_with(".zip") && !SKIPPED.contains(&p.name.as_str()) {
                crate::util::log(format!("Неизвестный пакет Roblox: {}", p.name));
            }
            known
        })
        .collect();

    let cache = data_dir().join("Downloads");
    std::fs::create_dir_all(&cache).ctx("Папка загрузок")?;
    let total: u64 = packages.iter().map(|p| p.packed).sum::<u64>().max(1);
    let done = Arc::new(AtomicU64::new(0));

    // several at a time: one slow package no longer holds up the rest
    report("download", Some(0.0));
    let sem = Arc::new(tokio::sync::Semaphore::new(6));
    let mut tasks = Vec::new();
    for pkg in packages.clone() {
        let dest = cache.join(&pkg.md5);
        if md5_of(&dest).as_deref() == Some(pkg.md5.as_str()) {
            done.fetch_add(pkg.packed, Ordering::Relaxed);
            continue;
        }
        let (client, sem, done, bases) = (client.clone(), sem.clone(), done.clone(), bases.clone());
        tasks.push(tokio::spawn(async move {
            let _permit = sem.acquire().await;
            download(&client, &bases, &pkg, &dest, &done).await
        }));
    }
    let watcher = {
        let done = done.clone();
        async move {
            loop {
                tokio::time::sleep(Duration::from_millis(200)).await;
                report("download", Some((done.load(Ordering::Relaxed) as f64 / total as f64).min(1.0)));
            }
        }
    };
    let all = async {
        let mut errors = Vec::new();
        for t in tasks {
            match t.await {
                Ok(Ok(())) => {}
                Ok(Err(e)) => errors.push(e),
                Err(e) => errors.push(e.to_string()),
            }
        }
        errors
    };
    let errors = tokio::select! {
        e = all => e,
        _ = watcher => unreachable!(),
    };
    if let Some(e) = errors.first() {
        return Err(format!("Не удалось скачать Roblox: {e}"));
    }

    // unpack into a fresh folder, then record it as installed
    let versions = versions_dir(settings);
    let dir = versions.join(&guid);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).ctx("Не удалось создать папку Roblox (проверьте диск и права)")?;
    let count = packages.len().max(1) as f64;
    for (i, pkg) in packages.iter().enumerate() {
        report("extract", Some(i as f64 / count));
        let Some((_, sub)) = PACKAGE_MAP.iter().find(|(n, _)| *n == pkg.name) else { continue };
        let (zip, target) = (cache.join(&pkg.md5), dir.join(sub));
        tokio::task::spawn_blocking(move || extract(&zip, &target)).await.ctx("Распаковка")??;
    }
    std::fs::write(dir.join("AppSettings.xml"), APP_SETTINGS_XML).ctx("AppSettings.xml")?;
    if !dir.join(EXE).exists() {
        return Err("После установки не найден RobloxPlayerBeta.exe".into());
    }
    write_json(&state_path(), &InstallState { version_guid: guid.clone(), version: latest.version, channel })?;
    report("extract", Some(1.0));

    // tidy up: older versions and packages that the new version doesn't use
    if let Ok(rd) = std::fs::read_dir(&versions) {
        for e in rd.flatten() {
            if e.file_name().to_string_lossy() != guid {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
    if let Ok(rd) = std::fs::read_dir(&cache) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if !packages.iter().any(|p| p.md5 == n) {
                let _ = std::fs::remove_file(e.path());
            }
        }
    }
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_manifest() {
        let m = "v0\r\nRobloxApp.zip\r\nABCDEF\r\n100\r\n200\r\ncontent-sky.zip\r\n0123\r\n5\r\n9\r\n";
        let p = parse_manifest(m).unwrap();
        assert_eq!(p.len(), 2);
        assert_eq!(p[0].md5, "abcdef");
        assert_eq!(p[1].packed, 5);
        assert!(parse_manifest("v1\n").is_err());
    }

    #[test]
    fn extract_stays_inside() {
        use std::io::Write;
        let tmp = std::env::temp_dir().join("aniblox-zip-test");
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let zp = tmp.join("t.zip");
        {
            let f = std::fs::File::create(&zp).unwrap();
            let mut w = zip::ZipWriter::new(f);
            let o = zip::write::SimpleFileOptions::default();
            w.start_file("ok\\inner.txt", o).unwrap();
            w.write_all(b"hi").unwrap();
            w.start_file("../evil.txt", o).unwrap();
            w.write_all(b"no").unwrap();
            w.finish().unwrap();
        }
        let out = tmp.join("out");
        extract(&zp, &out).unwrap();
        assert!(out.join("ok").join("inner.txt").exists());
        assert!(!tmp.join("evil.txt").exists());
    }
}

/// Original zip packages of the installed Roblox version (from the download cache, or downloaded
/// again): the theme generator reads the untouched files from them, not the modded version folder.
pub async fn installed_packages(names: &[&str]) -> Res<Vec<PathBuf>> {
    let guid = installed().version_guid;
    if guid.is_empty() {
        return Err("Roblox ещё не установлен".into());
    }
    let client = http();
    let mirrors = rank_mirrors(&client).await?;
    let bases: Vec<String> = mirrors.iter().map(|m| format!("{m}/channel/common/{guid}")).collect();
    let mut manifest = Err(String::new());
    for base in &bases {
        manifest = async {
            client.get(format!("{base}-rbxPkgManifest.txt")).timeout(Duration::from_secs(20)).send().await.ctx("Список пакетов")?
                .error_for_status().ctx("Список пакетов")?.text().await.ctx("Список пакетов")
        }
        .await;
        if manifest.is_ok() {
            break;
        }
    }
    let all = parse_manifest(&manifest?)?;
    let cache = data_dir().join("Downloads");
    std::fs::create_dir_all(&cache).ctx("Папка загрузок")?;
    let done = AtomicU64::new(0);
    let mut out = Vec::new();
    for name in names {
        let pkg = all.iter().find(|p| p.name == *name).ok_or_else(|| format!("В Roblox нет пакета {name}"))?;
        let dest = cache.join(&pkg.md5);
        if md5_of(&dest).as_deref() != Some(pkg.md5.as_str()) {
            download(&client, &bases, pkg, &dest, &done).await?;
        }
        out.push(dest);
    }
    Ok(out)
}
