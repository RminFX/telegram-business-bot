#!/usr/bin/env node
import { DatabaseSync } from "node:sqlite";
import { openSync, closeSync, readFileSync, readdirSync, unlinkSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { backupTables } from "../src/backup.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const schema = "0042_setup_business";
const identifier = (value) => `"${value.replaceAll('"', '""')}"`;

export function restoreIntoEmpty(database, document) {
  if (!document || document.format !== "massage-assistant-backup" || document.version !== 1 || ![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations", "0038_travel_quotes", "0037_service_home_price", "0036_order_policies", "0035_package_services", "0034_package_therapists", "0033_therapist_assignments", "0032_therapists", "0031_package_member_changes", "0030_package_invitations", "0029_customer_phone", "0028_service_payment_corrections"].includes(document.schema) || typeof document.created_at !== "string" || !Number.isFinite(Date.parse(document.created_at)) || !document.data || typeof document.data !== "object" || Array.isArray(document.data)) throw new Error("Invalid or unsupported backup");
  if (document.schema !== schema && Array.isArray(document.data.setup_drafts)) document = { ...document, data: { ...document.data, setup_drafts: document.data.setup_drafts.map((row) => ({ ...row, branch_name: null, service_name: null, service_duration: null, service_price: null })) } };
  if (![schema, "0041_gift_locations"].includes(document.schema)) {
    const data = { ...document.data };
    for (const table of ["gift_products", "gift_orders", "gift_cards"]) if (Array.isArray(data[table])) data[table] = data[table].map((row) => ({ ...row, location_policy: "all", ...(table === "gift_cards" ? { redeemed_location: null } : {}) }));
    document = { ...document, data };
  }
  if (![schema, "0041_gift_locations", "0040_package_locations"].includes(document.schema)) {
    const data = { ...document.data };
    for (const table of ["package_products", "package_orders", "purchased_packages"]) if (Array.isArray(data[table])) data[table] = data[table].map((row) => ({ ...row, location_policy: "all" }));
    if (Array.isArray(data.package_redemptions)) data.package_redemptions = data.package_redemptions.map((row) => ({ ...row, location: null }));
    document = { ...document, data };
  }
  if (![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations"].includes(document.schema) && Array.isArray(document.data.services)) document = { ...document, data: { ...document.data, services: document.data.services.map((row) => ({ ...row, center_enabled: 1 })) } };
  if (![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations", "0038_travel_quotes"].includes(document.schema) && Array.isArray(document.data.requests)) document = { ...document, data: { ...document.data, travel_quotes: [], requests: document.data.requests.map((row) => ({ ...row, location: "center", base_price: null, travel_cost: null, deposit_percent_snapshot: null, quote_version: 0, accepted_quote_version: null })) } };
  if (![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations", "0038_travel_quotes", "0037_service_home_price"].includes(document.schema) && Array.isArray(document.data.services)) document = { ...document, data: { ...document.data, services: document.data.services.map((row) => ({ ...row, home_price: null })) } };
  if (document.schema === "0028_service_payment_corrections" && Array.isArray(document.data.requests)) document = { ...document, data: { ...document.data, requests: document.data.requests.map((row) => ({ ...row, customer_phone: null, phone_policy: "off" })) } };
  if (document.schema !== schema && !Object.hasOwn(document.data, "package_invitations")) document = { ...document, data: { ...document.data, package_invitations: [] } };
  if (![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations", "0038_travel_quotes", "0037_service_home_price", "0036_order_policies", "0035_package_services", "0034_package_therapists", "0033_therapist_assignments", "0032_therapists", "0031_package_member_changes"].includes(document.schema) && Array.isArray(document.data.package_members)) document = { ...document, data: { ...document.data, package_members: document.data.package_members.map((row) => ({ ...row, revision: 0 })), package_member_changes: [] } };
  if (![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations", "0038_travel_quotes", "0037_service_home_price", "0036_order_policies", "0035_package_services", "0034_package_therapists", "0033_therapist_assignments", "0032_therapists"].includes(document.schema) && Array.isArray(document.data.requests) && Array.isArray(document.data.customer_sessions)) document = { ...document, data: { ...document.data, therapists: [], requests: document.data.requests.map((row) => ({ ...row, therapist_id: null, therapist_name: null })), customer_sessions: document.data.customer_sessions.map((row) => ({ ...row, therapist_id: null })) } };
  if (![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations", "0038_travel_quotes", "0037_service_home_price", "0036_order_policies", "0035_package_services", "0034_package_therapists", "0033_therapist_assignments"].includes(document.schema) && Array.isArray(document.data.requests)) document = { ...document, data: { ...document.data, requests: document.data.requests.map((row) => ({ ...row, service_id: null, therapist_version: 0 })), therapist_assignments: [] } };
  if (![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations", "0038_travel_quotes", "0037_service_home_price", "0036_order_policies", "0035_package_services", "0034_package_therapists"].includes(document.schema)) {
    const data = { ...document.data };
    for (const table of ["package_products", "package_orders", "purchased_packages"]) if (Array.isArray(data[table])) data[table] = data[table].map((row) => ({ ...row, therapist_ids: null }));
    if (Array.isArray(data.package_redemptions)) data.package_redemptions = data.package_redemptions.map((row) => ({ ...row, therapist_id: null, therapist_name: null }));
    document = { ...document, data };
  }
  if (![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations", "0038_travel_quotes", "0037_service_home_price", "0036_order_policies", "0035_package_services"].includes(document.schema)) {
    const data = { ...document.data };
    for (const table of ["package_products", "package_orders", "purchased_packages"]) if (Array.isArray(data[table])) data[table] = data[table].map((row) => ({ ...row, service_ids: null }));
    if (Array.isArray(data.package_redemptions)) data.package_redemptions = data.package_redemptions.map((row) => ({ ...row, service_id: null, service_name: null }));
    document = { ...document, data };
  }
  if (![schema, "0041_gift_locations", "0040_package_locations", "0039_service_locations", "0038_travel_quotes", "0037_service_home_price", "0036_order_policies"].includes(document.schema)) {
    const data = { ...document.data };
    for (const table of ["requests", "package_orders", "gift_orders"]) if (Array.isArray(data[table])) data[table] = data[table].map((row) => ({ ...row, rules_text: null, rules_language: null, rules_accepted_at: null }));
    document = { ...document, data };
  }
  const names = Object.keys(document.data);
  if (names.length !== backupTables.length || backupTables.some((table) => !Object.hasOwn(document.data, table) || !Array.isArray(document.data[table]) || document.data[table].length > 5000)) throw new Error("Invalid backup tables");
  const columns = new Map();
  for (const table of backupTables) {
    const tableColumns = database.prepare(`PRAGMA table_info(${identifier(table)})`).all().map((entry) => entry.name);
    if (!tableColumns.length || database.prepare(`SELECT 1 FROM ${identifier(table)} LIMIT 1`).get()) throw new Error("Target must have the matching empty schema");
    columns.set(table, tableColumns);
    for (const row of document.data[table]) {
      if (!row || typeof row !== "object" || Array.isArray(row) || Object.keys(row).length !== tableColumns.length || tableColumns.some((column) => !Object.hasOwn(row, column))) throw new Error("Invalid backup row");
      if (tableColumns.some((column) => row[column] !== null && typeof row[column] !== "string" && !(typeof row[column] === "number" && Number.isSafeInteger(row[column])))) throw new Error("Invalid backup value");
    }
  }
  const triggers = database.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'trigger' AND sql IS NOT NULL ORDER BY name").all();
  database.exec("BEGIN IMMEDIATE");
  try {
    database.exec("PRAGMA defer_foreign_keys = ON");
    for (const trigger of triggers) database.exec(`DROP TRIGGER ${identifier(trigger.name)}`);
    for (const table of backupTables) {
      const fields = columns.get(table);
      const insert = database.prepare(`INSERT INTO ${identifier(table)} (${fields.map(identifier).join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`);
      for (const row of document.data[table]) insert.run(...fields.map((field) => row[field]));
    }
    if (database.prepare("PRAGMA foreign_key_check").all().length) throw new Error("Backup has invalid references");
    for (const trigger of triggers) database.exec(trigger.sql);
    if (database.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") throw new Error("Database integrity check failed");
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function restoreFile(inputPath, outputPath) {
  const raw = readFileSync(inputPath);
  if (raw.length > 5 * 1024 * 1024) throw new Error("Backup exceeds size limit");
  const document = JSON.parse(raw.toString("utf8"));
  const file = openSync(outputPath, "wx", 0o600);
  closeSync(file);
  let database;
  try {
    database = new DatabaseSync(outputPath);
    database.exec("PRAGMA foreign_keys = ON");
    const migrations = readdirSync(resolve(root, "migrations")).filter((name) => /^\d{4}_.+\.sql$/.test(name)).sort();
    if (migrations.at(-1) !== "0043_localized_notifications.sql") throw new Error("Unsupported migrations");
    for (const name of migrations) database.exec(readFileSync(resolve(root, "migrations", name), "utf8"));
    restoreIntoEmpty(database, document);
    database.close();
  } catch (error) {
    if (database) database.close();
    unlinkSync(outputPath);
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  if (process.argv.length !== 4) {
    console.error("Usage: node scripts/restore-backup.mjs BACKUP.json NEW-LOCAL-DATABASE.sqlite");
    process.exitCode = 1;
  } else {
    try {
      restoreFile(process.argv[2], process.argv[3]);
      console.log("Local database created. It has not been deployed or connected to Telegram.");
    } catch {
      console.error("Restore failed; check the backup, schema, and destination. Existing files are never overwritten.");
      process.exitCode = 1;
    }
  }
}
