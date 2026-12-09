// Raises the patch number of AniBlox's version (0.1.0 → 0.1.1) everywhere it's written,
// so an update is always newer than what's installed. Usage: node scripts/bump.cjs
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const conf = path.join(root, "src-tauri", "tauri.conf.json");
const pkg = path.join(root, "package.json");
const cargo = path.join(root, "src-tauri", "Cargo.toml");

const c = JSON.parse(fs.readFileSync(conf, "utf8"));
const [a, b, p] = c.version.split(".").map(Number);
const next = `${a}.${b}.${p + 1}`;

c.version = next;
fs.writeFileSync(conf, JSON.stringify(c, null, 2) + "\n");
const pj = JSON.parse(fs.readFileSync(pkg, "utf8"));
pj.version = next;
fs.writeFileSync(pkg, JSON.stringify(pj, null, 2) + "\n");
// only the [package] version line, not the versions of dependencies
const toml = fs.readFileSync(cargo, "utf8").replace(/^(\[package\][\s\S]*?^version\s*=\s*)"[^"]*"/m, `$1"${next}"`);
fs.writeFileSync(cargo, toml);
console.log(`AniBlox ${next}`);
