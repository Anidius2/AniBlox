// The real AniBlox installer (the NSIS one Tauri builds) is packed inside this program.
// CI points ANIBLOX_PAYLOAD at it; without it (a local test build) an empty file stands in.
fn main() {
    println!("cargo:rerun-if-env-changed=ANIBLOX_PAYLOAD");
    println!("cargo:rerun-if-env-changed=ANIBLOX_VERSION");
    let out = std::path::PathBuf::from(std::env::var("OUT_DIR").unwrap());
    let payload = match std::env::var("ANIBLOX_PAYLOAD") {
        Ok(p) if !p.is_empty() => std::path::PathBuf::from(p),
        _ => {
            let p = out.join("empty-payload.bin");
            std::fs::write(&p, b"").unwrap();
            p
        }
    };
    println!("cargo:rerun-if-changed={}", payload.display());
    println!("cargo:rustc-env=PAYLOAD_PATH={}", payload.display());

    // the version shown in the window: from CI, else the launcher's package.json
    let version = std::env::var("ANIBLOX_VERSION").ok().filter(|v| !v.is_empty()).unwrap_or_else(|| {
        let pkg = std::fs::read_to_string("../package.json").unwrap_or_default();
        pkg.split("\"version\"").nth(1).and_then(|r| r.split('"').nth(1)).unwrap_or("0.0.0").to_string()
    });
    println!("cargo:rustc-env=ANIBLOX_VERSION={version}");
    println!("cargo:rerun-if-changed=../package.json");

    tauri_build::build()
}
