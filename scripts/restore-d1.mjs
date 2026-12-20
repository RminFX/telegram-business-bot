#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { backupTables } from "../src/backup.js";
import { restoreFile } from "./restore-backup.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const identifier = (value) => `"${value.replaceAll('"', '""')}"`;
const sqlValue = (value) => {
  if (value === null) return "NULL";
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value === "string" && !value.includes("\u0000")) return `'${value.replaceAll("'", "''")}'`;
  throw new Error("Backup contains an unsupported value");
};

export function buildD1RestoreSql(database, document) {
  const tables = backupTables.map((table) => {
    const columns = database.prepare(`PRAGMA table_info(${identifier(table)})`).all().map((entry) => entry.name);
    if (!columns.length) throw new Error(`Missing table: ${table}`);
    return { table, columns };
  });
  const triggers = database.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND sql IS NOT NULL ORDER BY name").all();
  const lines = ["PRAGMA foreign_keys = OFF;", "BEGIN IMMEDIATE;"];
  for (const trigger of triggers) lines.push(`DROP TRIGGER IF EXISTS ${identifier(trigger.name)};`);
  for (const { table } of [...tables].reverse()) lines.push(`DELETE FROM ${identifier(table)};`);
  for (const { table, columns } of tables) {
    for (const row of document.data[table]) {
      lines.push(`INSERT INTO ${identifier(table)} (${columns.map(identifier).join(", ")}) VALUES (${columns.map((column) => sqlValue(row[column])).join(", ")});`);
    }
  }
  for (const trigger of triggers) lines.push(`${trigger.sql};`);
  lines.push("COMMIT;", "PRAGMA foreign_keys = ON;");
  return lines.join("\n") + "\n";
}

const runWrangler = (args, cwd) => new Promise((resolveRun, reject) => {
  const child = spawn("npx", ["--yes", "wrangler@4.173.1", ...args], { cwd, stdio: "inherit" });
  child.once("error", reject);
  child.once("close", (code) => code === 0 ? resolveRun() : reject(new Error(`Wrangler exited with code ${code}`)));
});

export async function restoreD1(backupPath, configPath, confirmed = false) {
  if (!confirmed) throw new Error("D1 restore is destructive; pass --confirm");
  const config = JSON.parse(await readFile(configPath, "utf8"));
  const binding = config.d1_databases?.find((entry) => entry.binding === "DB");
  if (!binding?.database_name || !binding.database_id) throw new Error("Config has no DB binding");
  const temporaryPath = resolve(root, `.restore-d1-${randomBytes(8).toString("hex")}.sqlite`);
  const sqlPath = resolve(root, `.restore-d1-${randomBytes(8).toString("hex")}.sql`);
  try {
    await restoreFile(backupPath, temporaryPath);
    const document = JSON.parse(await readFile(backupPath, "utf8"));
    const database = new DatabaseSync(temporaryPath);
    try { await writeFile(sqlPath, buildD1RestoreSql(database, document), { mode: 0o600, flag: "wx" }); }
    finally { database.close(); }
    await runWrangler(["d1", "execute", binding.database_name, "--remote", "--config", configPath, "--file", sqlPath], root);
  } finally {
    await unlink(temporaryPath).catch(() => {});
    await unlink(sqlPath).catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 5 || process.argv[4] !== "--confirm") {
    console.error("Usage: node scripts/restore-d1.mjs BACKUP.json local-data/wrangler.json --confirm");
    process.exitCode = 1;
  } else {
    restoreD1(process.argv[2], resolve(process.argv[3]), true)
      .then(() => console.log("D1 restore completed."))
      .catch((error) => { console.error(`D1 restore failed: ${error.message}`); process.exitCode = 1; });
  }
}
