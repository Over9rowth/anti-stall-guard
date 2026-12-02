import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const TARGET_DIR =
  process.argv[2] || path.join(os.homedir(), ".gemini", "config", "plugins", "anti-stall-guard");

const INCLUDE_FILES = [
  "plugin.json",
  "hooks.json",
  "config.json",
  "LICENSE",
  "README.md",
  "README.zh-CN.md",
];

const INCLUDE_DIRS = ["assets", "rules", "scripts"];

function copyRecursive(src, dst) {
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      if (entry === ".git" || entry === "node_modules") continue;
      copyRecursive(path.join(src, entry), path.join(dst, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

fs.mkdirSync(TARGET_DIR, { recursive: true });

for (const f of INCLUDE_FILES) {
  const src = path.join(REPO_ROOT, f);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(TARGET_DIR, f));
  }
}

for (const d of INCLUDE_DIRS) {
  const src = path.join(REPO_ROOT, d);
  if (fs.existsSync(src)) {
    copyRecursive(src, path.join(TARGET_DIR, d));
  }
}

console.log(`Installed anti-stall-guard to: ${TARGET_DIR}`);
console.log("Restart or open a new Antigravity conversation to activate the hooks.");
