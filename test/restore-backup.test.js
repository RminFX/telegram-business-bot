import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createBackup } from "../src/backup.js";
import { restoreFile, restoreIntoEmpty } from "../scripts/restore-backup.mjs";
import { buildD1RestoreSql } from "../scripts/restore-d1.mjs";

function emptyDatabase() {
  const database = new DatabaseSync(":memory:");
  const directory = new URL("../migrations/", import.meta.url);
  for (const file of readdirSync(directory).filter((name) => name.endsWith(".sql")).sort()) database.exec(readFileSync(new URL(file, directory), "utf8"));
  return database;
}

async function backup(database) {
  return JSON.parse(await createBackup({
    prepare: (sql) => sql,
    batch: async (statements) => statements.map((sql) => ({ results: database.prepare(sql).all() })),
  }));
}

test("restore round trips records and preserves immutable triggers", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO settings VALUES ('brand_name', 'Test'); INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, status) VALUES ('12', 'Test', 60, 100, 'tomorrow', 'payment_approved'); INSERT INTO service_payments (request_id, amount, request_key, recorded_by) VALUES (1, 40, 'payment-one', '1'); INSERT INTO service_payment_corrections (payment_id, reason, recorded_by) VALUES (1, 'correction', '1'); INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at) VALUES ('12', 'Package', 4, 100, 2, unixepoch()+10000, unixepoch()); INSERT INTO package_member_changes (member_id, previous_revision, previous_name, previous_limit, previous_active, new_name, new_limit, new_active, reason, recorded_by) VALUES (1, 0, 'خریدار', NULL, 1, 'Buyer', 2, 1, 'change', '1');");
  const document = await backup(source);
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  const restored = await backup(target);
  assert.deepEqual(restored.data, document.data);
  assert.throws(() => target.prepare("DELETE FROM service_payments").run(), /immutable/);
  assert.throws(() => target.prepare("DELETE FROM package_member_changes").run(), /immutable/);
  assert.throws(() => restoreIntoEmpty(target, document), /empty schema/);
  source.close();
  target.close();
});

test("D1 restore SQL replaces data and recreates triggers", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO settings VALUES ('brand_name', 'D1 restore'); INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, status) VALUES ('12', 'Service', 60, 100, 'tomorrow', 'payment_approved');");
  const document = await backup(source);
  const target = emptyDatabase();
  target.exec(buildD1RestoreSql(source, document));
  assert.equal(target.prepare("SELECT value FROM settings WHERE key = 'brand_name'").get().value, "D1 restore");
  assert.equal(target.prepare("SELECT COUNT(*) AS count FROM requests").get().count, 1);
  assert.ok(target.prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'trigger'").get().count > 0);
  source.close();
  target.close();
});

test("order policies backup upgrades without losing accepted policies", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO services (name, duration_minutes, price) VALUES ('Service', 60, 100); INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, rules_text, rules_language, rules_accepted_at) VALUES ('12', 'Service', 60, 100, 'tomorrow', 'Terms', 'en', 1000)");
  const document = await backup(source);
  document.schema = "0036_order_policies";
  for (const service of document.data.services) delete service.home_price;
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.deepEqual({ ...target.prepare("SELECT rules_text, rules_language, rules_accepted_at FROM requests").get() }, { rules_text: "Terms", rules_language: "en", rules_accepted_at: 1000 });
  assert.equal(target.prepare("SELECT home_price FROM services").get().home_price, null);
  source.close();
  target.close();
});

test("travel quote history survives the service locations migration", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO services (name, duration_minutes, price, home_price) VALUES ('Service', 60, 100, 150); INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, status, location, base_price, deposit_percent_snapshot) VALUES ('12', 'Service', 60, 150, 'tomorrow', 'awaiting_quote', 'home', 150, 50); INSERT INTO travel_quotes (request_id, previous_version, travel_cost, recorded_by) VALUES (1, 0, 20, '1')");
  const document = await backup(source);
  document.schema = "0038_travel_quotes";
  for (const service of document.data.services) delete service.center_enabled;
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.deepEqual({ ...target.prepare("SELECT location, base_price, travel_cost, quote_version FROM requests").get() }, { location: "home", base_price: 150, travel_cost: 20, quote_version: 1 });
  assert.equal(target.prepare("SELECT COUNT(*) AS count FROM travel_quotes").get().count, 1);
  assert.equal(target.prepare("SELECT center_enabled FROM services").get().center_enabled, 1);
  source.close();
  target.close();
});

test("older package records remain unrestricted when location settings are added", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO package_products (name, session_count, price, validity_days, max_members) VALUES ('Package', 2, 100, 30, 1); INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at) VALUES ('12', 'Package', 2, 100, 1, unixepoch()+1000, unixepoch())");
  const document = await backup(source);
  document.schema = "0039_service_locations";
  for (const table of ["package_products", "package_orders", "purchased_packages"]) for (const row of document.data[table]) delete row.location_policy;
  for (const row of document.data.package_redemptions) delete row.location;
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.equal(target.prepare("SELECT location_policy FROM package_products").get().location_policy, "all");
  assert.equal(target.prepare("SELECT location_policy FROM purchased_packages").get().location_policy, "all");
  source.close();
  target.close();
});

test("gift location migration preserves existing package restrictions", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO package_products (name, session_count, price, validity_days, max_members, location_policy) VALUES ('Package', 2, 100, 30, 1, 'home'); INSERT INTO gift_products (service_name, price, validity_days) VALUES ('Service', 100, 30)");
  const document = await backup(source);
  document.schema = "0040_package_locations";
  for (const table of ["gift_products", "gift_orders", "gift_cards"]) for (const row of document.data[table]) { delete row.location_policy; delete row.redeemed_location; }
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.equal(target.prepare("SELECT location_policy FROM package_products").get().location_policy, "home");
  assert.equal(target.prepare("SELECT location_policy FROM gift_products").get().location_policy, "all");
  source.close();
  target.close();
});

test("setup draft migration preserves gift location restrictions", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO gift_products (service_name, price, validity_days, location_policy) VALUES ('Service', 100, 30, 'home'); INSERT INTO setup_drafts (chat_id, brand_name) VALUES ('12', 'Brand')");
  const document = await backup(source);
  document.schema = "0041_gift_locations";
  for (const draft of document.data.setup_drafts) { delete draft.branch_name; delete draft.service_name; delete draft.service_duration; delete draft.service_price; }
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.equal(target.prepare("SELECT location_policy FROM gift_products").get().location_policy, "home");
  assert.deepEqual({ ...target.prepare("SELECT branch_name, service_name, service_duration, service_price FROM setup_drafts").get() }, { branch_name: null, service_name: null, service_duration: null, service_price: null });
  source.close();
  target.close();
});

test("invalid references roll back data and preserve triggers", async () => {
  const source = emptyDatabase();
  const document = await backup(source);
  source.exec("INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, status) VALUES ('12', 'Test', 60, 100, 'tomorrow', 'payment_approved'); INSERT INTO service_payments (request_id, amount, request_key, recorded_by) VALUES (1, 40, 'payment-one', '1');");
  const populated = await backup(source);
  document.data.service_payments = populated.data.service_payments;
  const target = emptyDatabase();
  const triggers = target.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE type = 'trigger'").get().count;
  assert.throws(() => restoreIntoEmpty(target, document), /references/);
  assert.equal(target.prepare("SELECT count(*) AS count FROM service_payments").get().count, 0);
  assert.equal(target.prepare("SELECT count(*) AS count FROM sqlite_schema WHERE type = 'trigger'").get().count, triggers);
  source.close();
  target.close();
});

test("previous backup schema upgrades without losing requests", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time) VALUES ('12', 'Test', 60, 100, 'tomorrow'); INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at) VALUES ('12', 'Package', 4, 100, 2, unixepoch()+10000, unixepoch())");
  const document = await backup(source);
  document.schema = "0028_service_payment_corrections";
  delete document.data.package_invitations;
  delete document.data.package_member_changes;
  for (const request of document.data.requests) { delete request.customer_phone; delete request.phone_policy; }
  for (const member of document.data.package_members) delete member.revision;
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.deepEqual({ ...target.prepare("SELECT customer_phone, phone_policy FROM requests").get() }, { customer_phone: null, phone_policy: "off" });
  assert.equal(target.prepare("SELECT revision FROM package_members").get().revision, 0);
  source.close();
  target.close();
});

test("previous member history survives the therapist migration", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at) VALUES ('12', 'Package', 4, 100, 2, unixepoch()+10000, unixepoch()); INSERT INTO package_member_changes (member_id, previous_revision, previous_name, previous_limit, previous_active, new_name, new_limit, new_active, reason, recorded_by) VALUES (1, 0, 'خریدار', NULL, 1, 'Buyer', 2, 1, 'change', '1');");
  const document = await backup(source);
  document.schema = "0031_package_member_changes";
  delete document.data.therapists;
  for (const request of document.data.requests) { delete request.therapist_id; delete request.therapist_name; }
  for (const session of document.data.customer_sessions) delete session.therapist_id;
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.equal(target.prepare("SELECT revision FROM package_members").get().revision, 1);
  assert.equal(target.prepare("SELECT COUNT(*) AS count FROM package_member_changes").get().count, 1);
  source.close();
  target.close();
});

test("therapist backup upgrades and retains existing selections", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO therapists (name, active) VALUES ('Therapist', 1); INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, status, therapist_id, therapist_name) VALUES ('12', 'Test', 60, 100, 'tomorrow', 'awaiting_receipt', 1, 'Therapist');");
  const document = await backup(source);
  document.schema = "0032_therapists";
  delete document.data.therapist_assignments;
  for (const request of document.data.requests) { delete request.service_id; delete request.therapist_version; }
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.deepEqual({ ...target.prepare("SELECT therapist_id, therapist_name, service_id, therapist_version FROM requests").get() }, { therapist_id: 1, therapist_name: "Therapist", service_id: null, therapist_version: 0 });
  source.close();
  target.close();
});

test("previous backup keeps therapist assignment history when upgrading package restrictions", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO therapists (name, active) VALUES ('Therapist', 1); INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, status) VALUES ('12', 'Test', 60, 100, 'tomorrow', 'awaiting_receipt'); INSERT INTO therapist_assignments (request_id, previous_version, therapist_id, therapist_name, reason, recorded_by) VALUES (1, 0, 1, 'Therapist', 'confirmed', '1'); INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at) VALUES ('12', 'Package', 4, 100, 1, unixepoch()+10000, unixepoch());");
  const document = await backup(source);
  document.schema = "0033_therapist_assignments";
  for (const table of ["package_products", "package_orders", "purchased_packages"]) for (const row of document.data[table]) delete row.therapist_ids;
  for (const row of document.data.package_redemptions) { delete row.therapist_id; delete row.therapist_name; }
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.equal(target.prepare("SELECT therapist_version FROM requests").get().therapist_version, 1);
  assert.equal(target.prepare("SELECT COUNT(*) AS count FROM therapist_assignments").get().count, 1);
  assert.equal(target.prepare("SELECT therapist_ids FROM purchased_packages").get().therapist_ids, null);
  source.close();
  target.close();
});

test("previous package therapist restrictions survive the service migration", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO therapists (name, active) VALUES ('Therapist', 1); INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at, therapist_ids) VALUES ('12', 'Package', 4, 100, 1, unixepoch()+10000, unixepoch(), '[1]');");
  const document = await backup(source);
  document.schema = "0034_package_therapists";
  for (const table of ["package_products", "package_orders", "purchased_packages"]) for (const row of document.data[table]) delete row.service_ids;
  for (const row of document.data.package_redemptions) { delete row.service_id; delete row.service_name; }
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.deepEqual({ ...target.prepare("SELECT therapist_ids, service_ids FROM purchased_packages").get() }, { therapist_ids: "[1]", service_ids: null });
  source.close();
  target.close();
});

test("previous backup upgrades with unknown historical policy acceptance", async () => {
  const source = emptyDatabase();
  source.exec("INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, status) VALUES ('12', 'Test', 60, 100, 'tomorrow', 'awaiting_receipt');");
  const document = await backup(source);
  document.schema = "0035_package_services";
  for (const table of ["requests", "package_orders", "gift_orders"]) for (const row of document.data[table]) { delete row.rules_text; delete row.rules_language; delete row.rules_accepted_at; }
  const target = emptyDatabase();
  restoreIntoEmpty(target, document);
  assert.deepEqual({ ...target.prepare("SELECT rules_text, rules_language, rules_accepted_at FROM requests").get() }, { rules_text: null, rules_language: null, rules_accepted_at: null });
  source.close();
  target.close();
});

test("file restore creates a private new file and never overwrites", async () => {
  mkdirSync("local-data", { recursive: true });
  const directory = mkdtempSync(resolve("local-data/restore-test-"));
  try {
    const source = emptyDatabase();
    source.prepare("INSERT INTO settings VALUES (?, ?)").run("brand_name", "Test");
    const input = resolve(directory, "backup.json"), output = resolve(directory, "restored.sqlite");
    writeFileSync(input, JSON.stringify(await backup(source)));
    restoreFile(input, output);
    const result = new DatabaseSync(output);
    assert.equal(result.prepare("SELECT value FROM settings WHERE key = 'brand_name'").get().value, "Test");
    result.close();
    assert.throws(() => restoreFile(input, output), /exist/i);
    source.close();
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
