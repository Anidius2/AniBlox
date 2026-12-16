use std::fmt::Display;
use std::path::{Path, PathBuf};

pub type Res<T> = Result<T, String>;

pub trait Ctx<T> {
    fn ctx(self, what: &str) -> Res<T>;
}

impl<T, E: Display> Ctx<T> for Result<T, E> {
    fn ctx(self, what: &str) -> Res<T> {
        self.map_err(|e| format!("{what}: {e}"))
    }
}

pub fn read_json<T: serde::de::DeserializeOwned>(path: &Path) -> Option<T> {
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(text.trim_start_matches('\u{feff}')).ok()
}

/// Writes through a temporary file, so a crash never leaves half a file behind.
pub fn write_json<T: serde::Serialize>(path: &Path, value: &T) -> Res<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).ctx("Не удалось создать папку")?;
    }
    let text = serde_json::to_string_pretty(value).ctx("Ошибка JSON")?;
    let mut tmp_name = path.as_os_str().to_owned();
    tmp_name.push(".tmp");
    let tmp = PathBuf::from(tmp_name);
    std::fs::write(&tmp, text).ctx("Не удалось записать файл")?;
    std::fs::rename(&tmp, path).ctx("Не удалось сохранить файл")
}

/// %LOCALAPPDATA% (falls back to the temp folder outside Windows, for tests).
pub fn local_appdata() -> PathBuf {
    std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir)
}

/// Where AniBlox keeps its own things: settings, flag profiles, download cache.
/// A test build ("AniBlox Test", built by the test script with ANIBLOX_TEST set): it lives beside
/// the real AniBlox, shares its data, and never takes over Roblox links or shortcuts, nor updates itself.
pub const TEST: bool = option_env!("ANIBLOX_TEST").is_some();

/// The real, installed AniBlox: not `tauri dev`, not a test build. Only it takes links and shortcuts.
pub fn real_install() -> bool {
    !cfg!(debug_assertions) && !TEST
}

pub fn data_dir() -> PathBuf {
    local_appdata().join("AniBlox")
}

/// Appends a line to %LOCALAPPDATA%\AniBlox\aniblox.log (the installed AniBlox has no console).
/// The file is started over once it grows past 512 KB.
pub fn log(msg: impl AsRef<str>) {
    use std::io::Write;
    let path = data_dir().join("aniblox.log");
    if std::fs::metadata(&path).map(|m| m.len() > 512 * 1024).unwrap_or(false) {
        let _ = std::fs::remove_file(&path);
    }
    let _ = std::fs::create_dir_all(data_dir());
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "[{secs}] {}", msg.as_ref());
    }
    eprintln!("{}", msg.as_ref());
}

/// Size of a file or a whole folder in bytes.
pub fn dir_size(path: &Path) -> u64 {
    let Ok(meta) = std::fs::symlink_metadata(path) else { return 0 };
    if meta.is_file() {
        return meta.len();
    }
    if !meta.is_dir() {
        return 0;
    }
    std::fs::read_dir(path)
        .map(|rd| rd.flatten().map(|e| dir_size(&e.path())).sum())
        .unwrap_or(0)
}

/// Decodes %XX sequences (used for Roblox launch links).
pub fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let pair = &bytes[i + 1..i + 3];
            if pair.iter().all(u8::is_ascii_hexdigit) {
                let b = u8::from_str_radix(std::str::from_utf8(pair).unwrap_or("00"), 16).unwrap_or(0);
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Copies a folder recursively (used when the Roblox folder moves to another drive).
pub fn copy_dir(from: &Path, to: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(to)?;
    for entry in std::fs::read_dir(from)? {
        let entry = entry?;
        let target = to.join(entry.file_name());
        if entry.file_type()?.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else {
            std::fs::copy(entry.path(), target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_links() {
        assert_eq!(percent_decode("a%3Fb%3D1"), "a?b=1");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%2"), "%2");
    }
}
