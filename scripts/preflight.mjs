#!/usr/bin/env node
import { readFile, readdir } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const migrationsDir = resolve(root, "migrations");
const requiredFiles = ["src/index.js", "src/customer-dashboard.js", "src/dashboard.js", "src/branch-dashboard.js", "scripts/setup.mjs", "scripts/restore-backup.mjs", "scripts/restore-d1.mjs", "scripts/preflight.mjs", "wrangler.toml", "PROJECT_SPEC.md"];

const run = (command, args) => new Promise((resolveRun, reject) => {
  const child = spawn(process.execPath, args, { cwd: root, stdio: "inherit" });
  child.once("error", reject);
  child.once("close", (code) => code === 0 ? resolveRun() : reject(new Error(`${command} failed with code ${code}`)));
});

for (const file of requiredFiles) await readFile(resolve(root, file));
const migrations = (await readdir(migrationsDir)).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
if (!migrations.length || migrations.some((name, index) => Number(name.slice(0, 4)) !== index + 1)) throw new Error("Migration sequence is not contiguous");
for (const file of requiredFiles.filter((name) => name.endsWith(".js") || name.endsWith(".mjs"))) await run("node --check", ["--check", resolve(root, file)]);
await run("node --test", ["--test"]);
console.log(`Preflight passed: ${migrations.length} migrations, ${requiredFiles.length} required files.`);
