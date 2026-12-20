import assert from "node:assert/strict";
import { test } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { backupTables, createBackup } from "../src/backup.js";

function databaseWith(rows) {
  return {
    prepare(sql) { return sql; },
    async batch(statements) {
      return statements.map((statement) => ({ results: rows[statement.match(/FROM (\w+)/)[1]] || [] }));
    },
  };
}

test("backup includes every application table in one batch", async () => {
  let batches = 0;
  const database = databaseWith({ settings: [{ key: "example", value: "value" }] });
  const batch = database.batch;
  database.batch = async (statements) => { batches++; return batch(statements); };
  const result = JSON.parse(await createBackup(database, 0));
  assert.equal(batches, 1);
  assert.deepEqual(Object.keys(result.data), backupTables);
  assert.equal(result.created_at, "1970-01-01T00:00:00.000Z");
  assert.equal(result.data.settings[0].value, "value");
});

test("backup table list covers all migration tables", () => {
  const directory = new URL("../migrations/", import.meta.url);
  const migrations = readdirSync(directory).filter((name) => name.endsWith(".sql"));
  const tables = migrations.flatMap((name) => Array.from(readFileSync(new URL(name, directory), "utf8").matchAll(/CREATE TABLE\s+(?:IF NOT EXISTS\s+)?([a-z_]+)/gi), (match) => match[1]));
  assert.deepEqual([...backupTables].sort(), tables.sort());
});

test("backup refuses excessive rows and size instead of truncating", async () => {
  await assert.rejects(createBackup(databaseWith({ requests: Array.from({ length: 5001 }, () => ({})) })), /row limit/);
  await assert.rejects(createBackup(databaseWith({ settings: [{ value: "x".repeat(5 * 1024 * 1024) }] })), /size limit/);
  await assert.rejects(createBackup({ prepare: (sql) => sql, batch: async () => [] }), /row limit/);
});
