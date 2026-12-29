//! Voice assistant. Hold the key (Alt+V by default), say a command, let go. The words are
//! recognised on this PC by Whisper (whisper.cpp, MIT): nothing is sent anywhere. The recogniser
//! (~1 MB) and the speech model (~148 MB) are downloaded only when the assistant is turned on, and
//! both are checked against the SHA-256 written below before they are used.
//!
//! Commands (Russian or English): launch a game, a random server of a game, join a friend, turn
//! on a mod set, close Roblox, show the last session, back to the last server, open Roblox,
//! open Roblox Studio, "what can you do".

use crate::settings::SettingsStore;
use crate::util::{data_dir, Res};
use serde::Serialize;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};

/// Whisper "base" (multilingual), from the whisper.cpp model collection on Hugging Face.
const MODEL_URL: &str = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin";
const MODEL_SHA: &str = "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe";
const MODEL_SIZE: u64 = 147_951_465;

/// whisper-cli from a pinned whisper.cpp commit, built by scripts/build-voice-engine.sh.
const ENGINE_URL: &str = "https://aniblox.pages.dev/voice/";
/// (file, SHA-256): AVX2 for most PCs, the plain build for older processors
const ENGINE_AVX2: (&str, &str) = ("whisper-avx2.exe", "ce9495c1712b20ebe39ca99714a63235fd1e0ea163d40e061fa0dab4c4039b52");
const ENGINE_SSE: (&str, &str) = ("whisper-sse.exe", "b7bc08802965f918a36370c66af236457e2506573a0ff98bef8df1dff507ec12");
/// ARM PCs, native (no x64 emulation): with the dot-product instructions (Snapdragon 850 and
/// newer — every PC that runs Windows 11 on ARM), and a plain one for older chips
const ENGINE_ARM_DOT: (&str, &str) = ("whisper-arm64-dot.exe", "b4cf51caa2a31e424f95d09c3368486e97604825ed7a955280cb3725a79b53e3");
const ENGINE_ARM: (&str, &str) = ("whisper-arm64-base.exe", "2028ead3d972827d623e2abf1b5d3520b7513a8f94f6f20be73fa10c9cbfef4b");

/// the longest a key may be held
const MAX_HOLD: Duration = Duration::from_secs(10);

fn dir() -> PathBuf {
    data_dir().join("Voice")
}
fn model_path() -> PathBuf {
    dir().join("ggml-base.bin")
}
fn engine_path() -> PathBuf {
    dir().join("whisper.exe")
}

fn avx2() -> bool {
    #[cfg(target_arch = "x86_64")]
    {
        std::arch::is_x86_feature_detected!("avx2") && std::arch::is_x86_feature_detected!("fma")
    }
    #[cfg(not(target_arch = "x86_64"))]
    false
}

fn dotprod() -> bool {
    #[cfg(target_arch = "aarch64")]
    {
        std::arch::is_aarch64_feature_detected!("dotprod")
    }
    #[cfg(not(target_arch = "aarch64"))]
    false
}

fn engine() -> (&'static str, &'static str) {
    if cfg!(target_arch = "aarch64") {
        if dotprod() { ENGINE_ARM_DOT } else { ENGINE_ARM }
    } else if avx2() {
        ENGINE_AVX2
    } else {
        ENGINE_SSE
    }
}

/// Built for Windows on x64 and on ARM64.
fn supported() -> bool {
    cfg!(all(windows, any(target_arch = "x86_64", target_arch = "aarch64"))) && !engine().1.is_empty()
}

fn sha256_file(p: &std::path::Path) -> Option<String> {
    use sha2::{Digest, Sha256};
    use std::io::Read;
    let mut f = std::fs::File::open(p).ok()?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Some(hex::encode(h.finalize()))
}

/// Files that were checked once this run (hashing 148 MB on every command would be wasteful).
static CHECKED: AtomicBool = AtomicBool::new(false);

fn ready() -> bool {
    if !supported() || !model_path().is_file() || !engine_path().is_file() {
        return false;
    }
    if CHECKED.load(Ordering::Relaxed) {
        return true;
    }
    let ok = sha256_file(&engine_path()).as_deref() == Some(engine().1) && sha256_file(&model_path()).as_deref() == Some(MODEL_SHA);
    CHECKED.store(ok, Ordering::Relaxed);
    ok
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    pub supported: bool,
    pub ready: bool,
    /// 0..1 while downloading
    pub progress: Option<f32>,
    pub size_mb: u32,
}

static PROGRESS: Mutex<Option<f32>> = Mutex::new(None);

#[tauri::command]
pub fn voice_status() -> VoiceStatus {
    VoiceStatus {
        supported: supported(),
        ready: ready(),
        progress: PROGRESS.lock().ok().and_then(|p| *p),
        size_mb: (MODEL_SIZE / 1_000_000) as u32 + 1,
    }
}

/// Downloads the recogniser and the model (checked by SHA-256), with "voice:progress" events.
#[tauri::command]
pub async fn voice_install(app: AppHandle) -> Res<VoiceStatus> {
    if !supported() {
        return Err("Голосовой помощник работает только в Windows".into());
    }
    {
        let mut p = PROGRESS.lock().map_err(|_| "lock")?;
        if p.is_some() {
            return Err("Уже скачивается".into());
        }
        *p = Some(0.0);
    }
    let r = install(&app).await;
    if let Ok(mut p) = PROGRESS.lock() {
        *p = None;
    }
    let _ = app.emit("voice:progress", serde_json::Value::Null);
    r?;
    Ok(voice_status())
}

async fn install(app: &AppHandle) -> Res<()> {
    std::fs::create_dir_all(dir()).map_err(|e| e.to_string())?;
    let (file, sha) = engine();
    if sha256_file(&engine_path()).as_deref() != Some(sha) {
        fetch(app, &format!("{ENGINE_URL}{file}"), &engine_path(), sha, 0.0, 0.02).await?;
    }
    if sha256_file(&model_path()).as_deref() != Some(MODEL_SHA) {
        fetch(app, MODEL_URL, &model_path(), MODEL_SHA, 0.02, 1.0).await?;
    }
    CHECKED.store(true, Ordering::Relaxed);
    Ok(())
}

/// Streams `url` into `dest` (through a .part file), reporting progress between `from` and `to`.
async fn fetch(app: &AppHandle, url: &str, dest: &std::path::Path, sha: &str, from: f32, to: f32) -> Res<()> {
    use sha2::{Digest, Sha256};
    use std::io::Write;
    let part = dest.with_extension("part");
    let mut r = crate::deploy::http().get(url).timeout(Duration::from_secs(900)).send().await.map_err(|e| format!("Не удалось скачать: {e}"))?;
    if !r.status().is_success() {
        return Err(format!("Не удалось скачать ({})", r.status()));
    }
    let total = r.content_length().unwrap_or(0).max(1);
    let mut f = std::fs::File::create(&part).map_err(|e| e.to_string())?;
    let mut h = Sha256::new();
    let mut got = 0u64;
    let mut last = Instant::now();
    while let Some(chunk) = r.chunk().await.map_err(|e| format!("Загрузка прервалась: {e}"))? {
        f.write_all(&chunk).map_err(|e| e.to_string())?;
        h.update(&chunk);
        got += chunk.len() as u64;
        if last.elapsed() > Duration::from_millis(250) {
            last = Instant::now();
            let p = from + (to - from) * (got as f32 / total as f32).min(1.0);
            if let Ok(mut s) = PROGRESS.lock() {
                *s = Some(p);
            }
            let _ = app.emit("voice:progress", p);
        }
    }
    drop(f);
    if hex::encode(h.finalize()) != sha {
        let _ = std::fs::remove_file(&part);
        return Err("Скачанный файл не совпал с ожидаемым — он не будет использован".into());
    }
    std::fs::rename(&part, dest).map_err(|e| e.to_string())?;
    Ok(())
}

/// Deletes the downloaded files (the assistant is turned off too).
#[tauri::command]
pub fn voice_remove(store: tauri::State<'_, SettingsStore>) -> Res<VoiceStatus> {
    let _ = std::fs::remove_dir_all(dir());
    CHECKED.store(false, Ordering::Relaxed);
    store.patch(serde_json::json!({ "voiceAssistant": false }))?;
    Ok(voice_status())
}

/// Says a line in the settings ("Проверить голос").
#[tauri::command]
pub fn voice_test_speak(app: AppHandle) {
    let ru = app.state::<SettingsStore>().get().is_ru();
    say(ru, if ru { "Привет! Я голосовой помощник AniBlox." } else { "Hi! I'm the AniBlox voice assistant." });
}

static BUSY: AtomicBool = AtomicBool::new(false);

/// The hotkey went down: record while it's held, then recognise and run the command.
pub fn on_hotkey(app: &AppHandle, vk: u32) {
    let s = app.state::<SettingsStore>().get();
    let ru = s.is_ru();
    let tr = |r: &str, e: &str| if ru { r.to_string() } else { e.to_string() };
    if !s.voice_assistant {
        crate::notify::info(app, tr("Голосовой помощник выключен — включите его в настройках («Голос»)", "The voice assistant is off — turn it on in Settings (Voice)"));
        return;
    }
    if !ready() {
        crate::notify::info(app, tr("Голосовой помощник ещё не скачан — откройте настройки («Голос»)", "The voice assistant isn't downloaded yet — open Settings (Voice)"));
        return;
    }
    if BUSY.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = app.emit("voice:state", "listening");
    crate::notify::info(app, tr("🎙 Слушаю… отпустите клавишу, когда закончите", "🎙 Listening… let go of the key when done"));
    let result = record_while_held(vk).and_then(|pcm| {
        let _ = app.emit("voice:state", "thinking");
        if pcm.len() < 16_000 * 3 / 10 {
            return Err(tr("Слишком коротко — держите клавишу, пока говорите", "Too short — hold the key while you speak"));
        }
        let rms = (pcm.iter().map(|&v| (v as f64) * (v as f64)).sum::<f64>() / pcm.len() as f64).sqrt();
        if rms < 120.0 {
            return Err(tr("Ничего не услышал — проверьте микрофон", "Didn't hear anything — check the microphone"));
        }
        transcribe(app, &pcm, ru)
    });
    let _ = app.emit("voice:state", "idle");
    match result {
        Ok(text) => {
            crate::util::log(&format!("voice: \"{text}\""));
            let app2 = app.clone();
            let reply = tauri::async_runtime::block_on(run(&app2, &text, ru));
            reply_with(app, &reply, Some(&text));
        }
        Err(e) => reply_with(app, &e, None),
    }
    BUSY.store(false, Ordering::SeqCst);
}

fn reply_with(app: &AppHandle, text: &str, heard: Option<&str>) {
    let s = app.state::<SettingsStore>().get();
    let shown = match heard {
        Some(h) if !h.is_empty() => format!("«{h}» — {text}"),
        _ => text.to_string(),
    };
    crate::notify::info(app, shown);
    if s.voice_reply {
        say(s.is_ru(), text);
    }
}

/// Reads the voice of Windows (no download: the voices that come with the system).
fn say(ru: bool, text: &str) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let text: String = text.chars().filter(|c| !matches!(c, '«' | '»' | '🎙' | '—')).collect();
        let script = "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; \
            $v = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like ($env:ANIBLOX_LANG + '*') } | Select-Object -First 1; \
            if ($v) { $s.SelectVoice($v.VoiceInfo.Name) }; $s.Rate = 1; $s.Speak($env:ANIBLOX_SAY)";
        let _ = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script])
            // the text goes in through the environment, so nothing in it can become a command
            .env("ANIBLOX_SAY", text)
            .env("ANIBLOX_LANG", if ru { "ru" } else { "en" })
            .creation_flags(0x0800_0000)
            .spawn();
    }
    #[cfg(not(windows))]
    let _ = (ru, text);
}

/// Microphone sound (16 kHz, mono, 16-bit) for as long as the key `vk` is held.
fn record_while_held(vk: u32) -> Result<Vec<i16>, String> {
    #[cfg(windows)]
    unsafe {
        win::record(vk)
    }
    #[cfg(not(windows))]
    {
        let _ = vk;
        Err("Only on Windows".into())
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use windows::Win32::Media::Audio::{
        eCapture, eConsole, IAudioCaptureClient, IAudioClient, IMMDeviceEnumerator, MMDeviceEnumerator, AUDCLNT_SHAREMODE_SHARED,
        AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, WAVEFORMATEX,
    };
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;

    pub unsafe fn record(vk: u32) -> Result<Vec<i16>, String> {
        let mic = |_| "Не удалось открыть микрофон — проверьте, что он подключён и разрешён в настройках Windows".to_string();
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let devices: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(mic)?;
        let device = devices.GetDefaultAudioEndpoint(eCapture, eConsole).map_err(|_| "Микрофон не найден".to_string())?;
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None).map_err(mic)?;
        // Windows converts whatever the microphone gives into what Whisper wants
        let fmt = WAVEFORMATEX { wFormatTag: 1, nChannels: 1, nSamplesPerSec: 16_000, nAvgBytesPerSec: 32_000, nBlockAlign: 2, wBitsPerSample: 16, cbSize: 0 };
        client
            .Initialize(AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, 2_000_000, 0, &fmt, None)
            .map_err(mic)?;
        let capture: IAudioCaptureClient = client.GetService().map_err(mic)?;
        client.Start().map_err(mic)?;
        let mut out: Vec<i16> = Vec::with_capacity(16_000 * 4);
        let started = Instant::now();
        // a short grace period: the key can bounce right after it's pressed
        loop {
            std::thread::sleep(Duration::from_millis(20));
            loop {
                let n = capture.GetNextPacketSize().unwrap_or(0);
                if n == 0 {
                    break;
                }
                let mut data = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                if capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None).is_err() {
                    break;
                }
                if flags & 0x2 != 0 || data.is_null() {
                    // AUDCLNT_BUFFERFLAGS_SILENT
                    out.extend(std::iter::repeat_n(0i16, frames as usize));
                } else {
                    out.extend_from_slice(std::slice::from_raw_parts(data as *const i16, frames as usize));
                }
                let _ = capture.ReleaseBuffer(frames);
            }
            let held = (GetAsyncKeyState(vk as i32) as u16 & 0x8000) != 0;
            if (!held && started.elapsed() > Duration::from_millis(150)) || started.elapsed() > MAX_HOLD {
                break;
            }
        }
        // the end of a word comes a moment after the key is let go
        std::thread::sleep(Duration::from_millis(120));
        if let Ok(n) = capture.GetNextPacketSize() {
            if n > 0 {
                let mut data = std::ptr::null_mut();
                let (mut frames, mut flags) = (0u32, 0u32);
                if capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None).is_ok() {
                    if !data.is_null() && flags & 0x2 == 0 {
                        out.extend_from_slice(std::slice::from_raw_parts(data as *const i16, frames as usize));
                    }
                    let _ = capture.ReleaseBuffer(frames);
                }
            }
        }
        let _ = client.Stop();
        Ok(out)
    }
}

fn wav(pcm: &[i16]) -> Vec<u8> {
    let data = (pcm.len() * 2) as u32;
    let mut v = Vec::with_capacity(44 + data as usize);
    v.extend_from_slice(b"RIFF");
    v.extend_from_slice(&(36 + data).to_le_bytes());
    v.extend_from_slice(b"WAVEfmt ");
    v.extend_from_slice(&16u32.to_le_bytes());
    v.extend_from_slice(&1u16.to_le_bytes()); // PCM
    v.extend_from_slice(&1u16.to_le_bytes()); // mono
    v.extend_from_slice(&16_000u32.to_le_bytes());
    v.extend_from_slice(&32_000u32.to_le_bytes());
    v.extend_from_slice(&2u16.to_le_bytes());
    v.extend_from_slice(&16u16.to_le_bytes());
    v.extend_from_slice(b"data");
    v.extend_from_slice(&data.to_le_bytes());
    for s in pcm {
        v.extend_from_slice(&s.to_le_bytes());
    }
    v
}

/// The words the player knows: helps Whisper write game, friend and set names the right way.
fn hint(app: &AppHandle, ru: bool) -> String {
    let mut p = String::from(if ru {
        "Команды AniBlox: запусти игру, случайный сервер, зайди к другу, включи набор модов, закрой Роблокс, покажи последнюю сессию, последний сервер, открой Роблокс, открой Роблокс Студио."
    } else {
        "AniBlox commands: play a game, random server, join a friend, turn on a mod set, close Roblox, show the last session, last server, open Roblox, open Roblox Studio."
    });
    let games = known_games(app);
    if !games.is_empty() {
        p.push_str(if ru { " Игры: " } else { " Games: " });
        p.push_str(&games.iter().take(25).map(|g| g.1.as_str()).collect::<Vec<_>>().join(", "));
        p.push('.');
    }
    let sets: Vec<String> = crate::modsets::modsets_get().sets.into_iter().map(|s| s.name).filter(|n| !n.is_empty()).collect();
    if !sets.is_empty() {
        p.push_str(if ru { " Наборы: " } else { " Sets: " });
        p.push_str(&sets.join(", "));
        p.push('.');
    }
    p.chars().take(700).collect()
}

fn transcribe(app: &AppHandle, pcm: &[i16], ru: bool) -> Result<String, String> {
    let fail = |_| if ru { "Не удалось распознать речь".to_string() } else { "Couldn't recognise the speech".to_string() };
    // whisper-cli reads its command line in the system code page, which would garble Russian
    // in the hint and folder names: the arguments go in a UTF-8 file instead, and the files it
    // opens are named relative to its own folder
    let wav_name = format!("in-{}.wav", std::process::id());
    let args_name = format!("args-{}.txt", std::process::id());
    std::fs::write(dir().join(&wav_name), wav(pcm)).map_err(fail)?;
    let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).clamp(2, 8);
    let prompt: String = hint(app, ru).chars().map(|c| if c == '\n' || c == '\r' { ' ' } else { c }).collect();
    let args = ["-m", "ggml-base.bin", "-f", &wav_name, "-l", if ru { "ru" } else { "en" }, "-nt", "-np", "-t", &threads.to_string(), "--prompt", &prompt].join("\n");
    std::fs::write(dir().join(&args_name), args).map_err(fail)?;
    let mut cmd = std::process::Command::new(engine_path());
    cmd.current_dir(dir()).arg(format!("@{args_name}"));
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let out = cmd.output().map_err(fail);
    let _ = std::fs::remove_file(dir().join(&wav_name));
    let _ = std::fs::remove_file(dir().join(&args_name));
    let out = out?;
    let text = String::from_utf8_lossy(&out.stdout).split_whitespace().collect::<Vec<_>>().join(" ");
    let text = text.trim_matches(|c: char| c == '.' || c == ' ').to_string();
    // what Whisper "hears" in near-silence
    let junk = ["продолжение следует", "субтитры", "спасибо за просмотр", "thanks for watching", "[blank_audio]", "[музыка]", "(music)"];
    let low = text.to_lowercase();
    if text.is_empty() || junk.iter().any(|j| low.contains(j)) {
        return Err(if ru { "Не разобрал — попробуйте ещё раз, чуть громче".into() } else { "Didn't catch that — try again, a bit louder".into() });
    }
    Ok(text)
}

// ── Understanding the command ──

/// Lower case, ё→е, only letters, digits and spaces.
fn clean(s: &str) -> String {
    s.to_lowercase()
        .replace('ё', "е")
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { ' ' })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

/// Russian letters written with Latin ones, and both sides simplified the same way, so
/// "Блокс Фрутс" and "Blox Fruits" come out close.
fn sound(s: &str) -> String {
    let mut o = String::new();
    for c in clean(s).chars() {
        let t = match c {
            'а' => "a", 'б' => "b", 'в' => "v", 'г' => "g", 'д' => "d", 'е' | 'э' => "e", 'ж' => "zh", 'з' => "z",
            'и' | 'ы' => "i", 'й' => "i", 'к' => "k", 'л' => "l", 'м' => "m", 'н' => "n", 'о' => "o", 'п' => "p",
            'р' => "r", 'с' => "s", 'т' => "t", 'у' => "u", 'ф' => "f", 'х' => "h", 'ц' => "ts", 'ч' => "ch",
            'ш' => "sh", 'щ' => "sh", 'ъ' | 'ь' => "", 'ю' => "yu", 'я' => "ya",
            'c' => "k", 'x' => "ks", 'w' => "v", 'q' => "k", 'y' => "i", 'j' => "dzh",
            ' ' => "",
            c => {
                o.push(c);
                ""
            }
        };
        o.push_str(t);
    }
    let o = o.replace("ph", "f").replace("ee", "i").replace("oo", "u").replace("kk", "k");
    // doubled letters once
    let mut d = String::new();
    for c in o.chars() {
        if !d.ends_with(c) {
            d.push(c);
        }
    }
    d
}

fn lev(a: &[char], b: &[char]) -> usize {
    let mut prev: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.iter().enumerate() {
        let mut cur = vec![i + 1; b.len() + 1];
        for (j, cb) in b.iter().enumerate() {
            cur[j + 1] = (prev[j] + (ca != cb) as usize).min(prev[j + 1] + 1).min(cur[j] + 1);
        }
        prev = cur;
    }
    prev[b.len()]
}

/// 0..1 how alike two names sound.
fn alike(a: &str, b: &str) -> f32 {
    let (a, b): (Vec<char>, Vec<char>) = (sound(a).chars().collect(), sound(b).chars().collect());
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let full = 1.0 - lev(&a, &b) as f32 / a.len().max(b.len()) as f32;
    // "блокс" for "Blox Fruits": the start of a name counts too
    let n = a.len().min(b.len());
    let head = if n >= 4 { 1.0 - lev(&a[..n], &b[..n]) as f32 / n as f32 } else { 0.0 };
    full.max(head * 0.92)
}

/// The best match of `name` against any run of words in `phrase` ("убилю си минимализм" still
/// finds "Минимализм": Whisper sometimes adds a stray word in front).
fn alike_any(phrase: &str, name: &str) -> f32 {
    let c = clean(phrase);
    let w: Vec<&str> = c.split_whitespace().collect();
    let mut best = alike(phrase, name);
    for i in 0..w.len() {
        for j in i + 1..=w.len() {
            best = best.max(alike(&w[i..j].join(" "), name));
        }
    }
    best
}

/// A word of the phrase is (almost) one of these stems: "сучайный" still counts as "случайн".
fn has(words: &[&str], stems: &[&str]) -> bool {
    stems.iter().any(|stem| {
        let s: Vec<char> = stem.chars().collect();
        if stem.contains(' ') {
            return words.join(" ").contains(stem);
        }
        words.iter().any(|w| {
            let w: Vec<char> = w.chars().collect();
            if w.len() < s.len().min(3) {
                return false;
            }
            let head = &w[..w.len().min(s.len())];
            let allowed = if s.len() >= 6 { 2 } else if s.len() >= 4 { 1 } else { 0 };
            lev(head, &s) <= allowed
        })
    })
}

/// The phrase without the command's own words: what's left is a game, friend or set name.
fn rest(words: &[&str], drop: &[&str]) -> String {
    let filler = [
        "пожалуйста", "мне", "в", "во", "на", "к", "игру", "игра", "игре", "сервер", "сервере", "сервера", "по", "с", "давай", "а", "и",
        "please", "the", "a", "an", "to", "in", "on", "game", "server", "of", "me", "my", "for",
    ];
    words
        .iter()
        .filter(|w| !filler.contains(w) && !has(&[w], drop))
        .copied()
        .collect::<Vec<_>>()
        .join(" ")
}

/// (place id, name) of games the player knows: favourites first, then the history.
fn known_games(app: &AppHandle) -> Vec<(u64, String)> {
    let mut out: Vec<(u64, String)> = Vec::new();
    for f in app.state::<SettingsStore>().get().favorites {
        if f.place_id > 0 && !f.name.is_empty() && !out.iter().any(|(p, _)| *p == f.place_id) {
            out.push((f.place_id, f.name));
        }
    }
    for h in crate::activity::history() {
        let place = if h.root_place_id > 0 { h.root_place_id } else { h.place_id };
        if place > 0 && !h.name.is_empty() && !out.iter().any(|(p, n)| *p == place || *n == h.name) {
            out.push((place, h.name));
        }
    }
    out
}

/// A game by a spoken name: the player's own games first, then Roblox search.
async fn find_game(app: &AppHandle, name: &str) -> Option<(u64, String)> {
    let best = known_games(app).into_iter().map(|g| (alike_any(name, &g.1), g)).max_by(|a, b| a.0.total_cmp(&b.0));
    if let Some((score, g)) = &best {
        if *score >= 0.6 {
            return Some(g.clone());
        }
    }
    let hits = crate::games::search_games(name.to_string()).await.unwrap_or_default();
    let found = hits.into_iter().take(10).map(|h| (alike(name, &h.name), h)).max_by(|a, b| a.0.total_cmp(&b.0).then(a.1.players.cmp(&b.1.players)));
    match found {
        Some((s, h)) if s >= 0.45 => Some((h.place_id, h.name)),
        _ => best.filter(|(s, _)| *s >= 0.5).map(|(_, g)| g),
    }
}

async fn play(app: &AppHandle, place: u64, random: bool) -> Result<(), String> {
    let link = if random {
        let allowed = app.state::<SettingsStore>().get().join_friends;
        match crate::servers::pick(place, None, &allowed).await? {
            Some(job) => crate::launch::deep_link(place, Some(&job), None),
            None => crate::launch::deep_link(place, None, None),
        }
    } else {
        crate::launch::deep_link(place, None, None)
    };
    if app.state::<SettingsStore>().get().multi_instance && crate::procs::roblox_running() {
        let _ = tauri::async_runtime::spawn_blocking(crate::tray::close_roblox_now).await;
    }
    crate::launch::start(app, Some(link), true);
    Ok(())
}

/// Runs a recognised phrase and returns the reply (shown and, if turned on, said out loud).
pub async fn run(app: &AppHandle, text: &str, ru: bool) -> String {
    let tr = |r: &str, e: &str| if ru { r.to_string() } else { e.to_string() };
    let t = clean(text);
    let words: Vec<&str> = t.split_whitespace().collect();
    let roblox = has(&words, &["роблокс", "роблок", "roblox", "блокс"]);

    if has(&words, &["умеешь", "помощь", "помоги", "команды", "help", "commands"]) {
        return tr(
            "Скажите: «запусти» и игру, «случайный сервер» и игру, «зайди к» и имя друга, «включи набор» и название, «последний сервер», «покажи последнюю сессию», «открой Роблокс», «Роблокс Студио» или «закрой Роблокс».",
            "Say: \"play\" and a game, \"random server\" and a game, \"join\" and a friend's name, \"mod set\" and a name, \"last server\", \"last session\", \"open Roblox\", \"Roblox Studio\" or \"close Roblox\".",
        );
    }
    if has(&words, &["закрой", "закрыть", "выключи", "выйди", "выход", "close", "quit", "exit"]) && (roblox || has(&words, &["игру", "игры", "game"])) {
        if !crate::procs::roblox_running() {
            return tr("Roblox и так закрыт", "Roblox isn't running");
        }
        crate::tray::action(app, "kill");
        return tr("Закрываю Roblox", "Closing Roblox");
    }
    if has(&words, &["студио", "студия", "студию", "studio"]) {
        return match crate::studio::studio_open(None, None, None, None, None) {
            Ok(()) => tr("Открываю Roblox Studio", "Opening Roblox Studio"),
            Err(e) => e,
        };
    }
    if has(&words, &["сессию", "сессия", "сессии", "отчет", "session", "report"]) {
        let Some(last) = crate::replay::replay_list().into_iter().next() else {
            return tr("Сессий пока нет — они появятся после игры", "No sessions yet — they appear after you play");
        };
        crate::ui::open_main(app);
        let app2 = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(700));
            let _ = app2.emit("replay:show", last.id);
        });
        return tr("Вот последняя сессия", "Here's the last session");
    }
    if (has(&words, &["последний", "последнем", "прошлый", "прошлом", "тот же", "last", "previous", "same"]) && has(&words, &["сервер", "сервере", "server"]))
        || has(&words, &["перезайди", "перезайти", "перезаход", "rejoin"])
    {
        let Some(h) = crate::activity::history().into_iter().find(|h| !h.job_id.is_empty() && !h.private_server) else {
            return tr("Не знаю последнего сервера", "I don't know the last server");
        };
        crate::launch::start(app, Some(crate::launch::deep_link(h.place_id, Some(&h.job_id), None)), true);
        return tr(&format!("Захожу на последний сервер в {}", h.name), &format!("Joining the last server in {}", h.name));
    }
    if has(&words, &["набор", "наборы", "моды", "модов", "мод", "modset", "mods", "set"]) {
        let name = rest(&words, &["включи", "включить", "поставь", "набор", "модов", "моды", "мод", "turn", "switch", "set", "mods", "mod", "enable"]);
        let sets = crate::modsets::modsets_get();
        let main = |n: &str| if n.is_empty() { if ru { "Основной".to_string() } else { "Main".to_string() } } else { n.to_string() };
        let best = sets.sets.iter().map(|s| (alike_any(&name, &main(&s.name)), s)).max_by(|a, b| a.0.total_cmp(&b.0));
        return match best {
            Some((score, s)) if score >= 0.5 || sets.sets.len() == 1 => {
                if s.id == sets.active {
                    return tr(&format!("Набор «{}» уже включён", main(&s.name)), &format!("\"{}\" is already on", main(&s.name)));
                }
                match crate::modsets::modsets_switch(app.state::<SettingsStore>(), s.id.clone()).await {
                    Ok(_) => {
                        let _ = app.emit("settings:reload", ());
                        crate::mods::refresh(&app.state::<SettingsStore>().get());
                        let later = if crate::procs::roblox_running() { tr(" — заработает со следующего захода", " — it applies on the next join") } else { String::new() };
                        tr(&format!("Включил набор «{}»{later}", main(&s.name)), &format!("Turned on \"{}\"{later}", main(&s.name)))
                    }
                    Err(e) => e,
                }
            }
            _ => tr(&format!("Не нашёл набор «{name}»"), &format!("Couldn't find the set \"{name}\"")),
        };
    }
    if has(&words, &["друг", "другу", "друга", "зайди к", "friend", "join"]) && !has(&words, &["случайн", "random"]) {
        let name = rest(&words, &["зайди", "зайти", "присоединись", "другу", "друга", "друг", "join", "friend"]);
        if name.is_empty() {
            return tr("Скажите имя друга", "Say the friend's name");
        }
        let friends = crate::servers::friends_in_game().await.unwrap_or_default();
        let best = friends
            .iter()
            .map(|f| (alike_any(&name, &f.display_name).max(alike_any(&name, &f.name)), f))
            .max_by(|a, b| a.0.total_cmp(&b.0));
        return match best {
            Some((s, f)) if s >= 0.5 => {
                let who = if f.display_name.is_empty() { f.name.clone() } else { f.display_name.clone() };
                match crate::notify::notify_join(app.clone(), f.place_id, f.job_id.clone()).await {
                    Ok(()) => tr(&format!("Захожу к {who} в {}", f.game), &format!("Joining {who} in {}", f.game)),
                    Err(e) => e,
                }
            }
            _ => tr(&format!("Не нашёл друга «{name}» в игре сейчас"), &format!("Couldn't find \"{name}\" in a game right now")),
        };
    }
    let random = has(&words, &["случайный", "случайном", "рандомный", "рандом", "другой сервер", "новый сервер", "random", "another"]);
    let launch = has(&words, &["запусти", "запустить", "включи", "открой", "поиграть", "играть", "зайди", "давай", "play", "launch", "start", "open", "join"]);
    if random || launch {
        let name = rest(&words, &[
            "запусти", "запустить", "включи", "открой", "поиграть", "играть", "зайди", "давай", "случайный", "случайном", "рандомный", "рандом", "другой", "новый",
            "play", "launch", "start", "open", "join", "random", "another",
        ]);
        if name.is_empty() || (roblox && sound(&name).len() <= 8) {
            if random {
                // "another server" with no game named: the current game
                let s = app.state::<crate::activity::ActivityHub>().session();
                if s.place_id > 0 && s.status != "idle" {
                    crate::tray::action(app, "hop");
                    return tr("Ищу другой сервер", "Finding another server");
                }
                return tr("Скажите, в какой игре", "Say which game");
            }
            crate::launch::start(app, None, true);
            return tr("Открываю Roblox", "Opening Roblox");
        }
        return match find_game(app, &name).await {
            Some((place, game)) => match play(app, place, random).await {
                Ok(()) if random => tr(&format!("Случайный сервер в {game}"), &format!("A random server in {game}")),
                Ok(()) => tr(&format!("Запускаю {game}"), &format!("Launching {game}")),
                Err(e) => e,
            },
            None => tr(&format!("Не нашёл игру «{name}»"), &format!("Couldn't find the game \"{name}\"")),
        };
    }
    tr("Не понял команду. Скажите «что ты умеешь», чтобы услышать список", "I didn't get that. Say \"what can you do\" for the list")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_sound_alike() {
        assert!(alike("Блокс Фрутс", "Blox Fruits") > 0.6, "{}", alike("Блокс Фрутс", "Blox Fruits"));
        assert!(alike("адопт ми", "Adopt Me!") > 0.6);
        assert!(alike("брукхейвен", "Brookhaven 🏡RP") > 0.55, "{}", alike("брукхейвен", "Brookhaven 🏡RP"));
        assert!(alike("дорс", "DOORS 👁️") > 0.6, "{}", alike("дорс", "DOORS 👁️"));
        assert!(alike("Блокс Фрутс", "Adopt Me!") < 0.4);
    }

    #[test]
    fn fuzzy_words() {
        let t = clean("Сучайный сервер, открой Роблокс.");
        let w: Vec<&str> = t.split_whitespace().collect();
        assert!(has(&w, &["случайный"]));
        assert!(has(&w, &["роблокс"]));
        let t = clean("Убилю, си, набор модов, минимализм.");
        let w: Vec<&str> = t.split_whitespace().collect();
        assert!(has(&w, &["набор"]));
        assert_eq!(rest(&w, &["включи", "набор", "модов"]), "убилю си минимализм");
        assert!(alike_any("убилю си минимализм", "Минимализм") > 0.9);
        let t = clean("Наекадок максимум");
        let w: Vec<&str> = t.split_whitespace().collect();
        assert!(alike_any(&rest(&w, &["зайди", "другу"]), "Максим") > 0.5);
    }
}
