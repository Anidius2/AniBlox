# AniBlox

**A Roblox launcher for Windows** by Anidius: faster joins, better servers, your own look.

![AniBlox](design/discord-cover.png)

## Download

Get the latest `AniBlox_x.y.z_x64-setup.exe` from **[Releases](../../releases/latest)** and run it.
No admin rights needed. Windows may show "Windows protected your PC" because the installer isn't
code-signed yet: click **More info → Run anyway**. AniBlox updates itself afterwards.

## Features

- **Server picker** — region, your real ping, fewest/most players, smooth servers, friends' servers.
- **Quick rejoins** — rejoin, another server, back to the last server; from the app, the tray or hotkeys.
- **Friend pop-ups** — a friend starts playing → one click to join them.
- **Accounts** — several Roblox accounts, switch in one click.
- **Fast Flags** — profiles, presets, a profile per game; only flags on Roblox's allowlist.
- **Mods** — death sound, cursor, shift-lock cursor, in-game font (including AniBlock, AniBlox's own).
- **Discord status**, play history and stats, themes, settings backup, start with Windows.

AniBlox uses only what Roblox allows: no injectors, no memory editing, no exploits, no flags
outside Roblox's allowlist.

## Building from source

Needs Node.js, Rust and the MSVC C++ Build Tools.

1. `1 - Установить зависимости.bat` — install packages (once).
2. `2 - Запустить для теста.bat` — run in development mode.
3. `3 - Собрать exe.bat` — build the installer (`src-tauri\target\release\bundle\nsis`).
4. `4 - Обновить установленный AniBlox.bat` — build and install over the installed copy.

Releases are built by GitHub Actions when a `v*` tag is pushed (`.github/workflows/build.yml`).

---

AniBlox is not affiliated with or endorsed by Roblox Corporation.
