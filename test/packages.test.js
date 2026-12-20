import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const database = new DatabaseSync(":memory:");
database.exec("PRAGMA foreign_keys = ON");
database.exec(readFileSync(new URL("../migrations/0005_packages.sql", import.meta.url), "utf8"));
try {
  database.prepare("INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run("1", "test", 2, 100, 2, 200, 100);
  database.prepare("INSERT INTO package_members (package_id, display_name, session_limit) VALUES (1, ?, 1)").run("first");
  database.prepare("INSERT INTO package_members (package_id, display_name) VALUES (1, ?)").run("second");
  assert.throws(() => database.prepare("INSERT INTO package_members (package_id, display_name) VALUES (1, ?)").run("third"), /package member limit/);
  const redeem = database.prepare("INSERT INTO package_redemptions (package_id, member_id, request_key, created_at) VALUES (?, ?, ?, ?)");
  redeem.run(1, 1, "first", 101);
  assert.throws(() => redeem.run(1, 1, "second", 102), /member session limit/);
  assert.throws(() => redeem.run(1, 2, "first", 102), /UNIQUE/);
  assert.throws(() => redeem.run(1, 2, "expired", 200), /expired/);
  redeem.run(1, 2, "second", 102);
  assert.throws(() => redeem.run(1, 2, "third", 103), /sessions exhausted/);
  assert.throws(() => database.exec("DELETE FROM package_redemptions WHERE id = 1"), /cannot be deleted/);
  database.exec("UPDATE package_redemptions SET voided_at = 110 WHERE id = 1");
  assert.throws(() => database.exec("UPDATE package_redemptions SET voided_at = NULL WHERE id = 1"), /cannot be modified/);
  redeem.run(1, 2, "third", 111);
} finally {
  database.close();
}
