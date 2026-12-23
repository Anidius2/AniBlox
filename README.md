# AniBlox

**A Roblox launcher for Windows** by Anidius: faster joins, better servers, your own look.

![AniBlox](design/discord-cover.png)

## Download

Get the latest `AniBlox_x.y.z_x64-setup.exe` from **[Releases](../../releases/latest)** and run it
(`_arm64-setup.exe` for Windows on ARM, e.g. Snapdragon laptops).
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

**Studio mode** (the switch in the top-left corner) turns AniBlox towards Roblox Studio:

- **Projects** — your games and your groups' games, recent places and local files; open any of them in Studio.
- **Safety** — Studio's auto-saves after a crash, and timed backups of your place files with one-click restore.
- **Plugins** — switch local plugins on and off, plugin profiles.
- **Tools** — upload images, sounds and models with your own Open Cloud key (the ID is copied for you); run Rojo for a project folder.
- **Activity** — "Developing …" in Discord and time spent per project.

If Studio isn't installed, AniBlox offers to install it with Roblox's official installer.

AniBlox uses only what Roblox allows: no injectors, no memory editing, no exploits, no flags
outside Roblox's allowlist.

## Building from source

Needs Node.js, Rust and the MSVC C++ Build Tools.

```
npm install
npm run tauri dev     # run in development mode
npm run tauri build   # build the installer (src-tauri/target/release/bundle/nsis)
```

Releases are built by GitHub Actions when a `v*` tag is pushed (`.github/workflows/build.yml`).

---

AniBlox is not affiliated with or endorsed by Roblox Corporation.

## Code signing policy

See the **[Code signing policy](https://aniblox.pages.dev/policy#signing)** on the AniBlox site.
Team roles: committers, reviewers and approvers — [Anidius](https://github.com/Anidius2).

## Privacy

What AniBlox connects to, and how to turn each part off: **[Privacy policy](https://aniblox.pages.dev/policy#privacy)**.

## License

[MIT](LICENSE) © 2026 Anidius. AniBlox is a fan-made launcher and is not affiliated with or endorsed by
Roblox Corporation. Roblox is a trademark of Roblox Corporation.
