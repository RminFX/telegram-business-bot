import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { claimGiftOrder, giftCodeHash, issueGiftCard, redeemGiftCard } from "../src/gift-cards.js";

const sqlite = new DatabaseSync(":memory:");
for (const name of readdirSync(new URL("../migrations/", import.meta.url)).filter((entry) => entry.endsWith(".sql")).sort()) sqlite.exec(readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8"));
const database = {
  prepare(query) {
    let values = [];
    return { bind(...parameters) { values = parameters; return this; }, async run() { return sqlite.prepare(query).run(...values); }, async first() { return sqlite.prepare(query).get(...values) ?? null; } };
  },
};
try {
  const gift = await issueGiftCard(database, "آزمون", 1, 1000);
  assert.match(gift.code, /^[a-f0-9]{32}$/);
  assert.notEqual(sqlite.prepare("SELECT code_hash FROM gift_cards").get().code_hash, gift.code);
  assert.equal(await giftCodeHash("invalid"), null);
  assert.equal((await redeemGiftCard(database, gift.code.toUpperCase(), 1001)).service_name, "آزمون");
  assert.equal(await redeemGiftCard(database, gift.code, 1002), null);
  const expired = await issueGiftCard(database, "آزمون", 1, 1000);
  assert.equal(await redeemGiftCard(database, expired.code, expired.expiresAt), null);
  assert.throws(() => sqlite.exec("DELETE FROM gift_cards"), /cannot be deleted/);
  sqlite.prepare("INSERT INTO gift_orders (buyer_chat_id, service_name, price, validity_days, status) VALUES (?, ?, ?, ?, 'approved')").run("5", "آزمون", 100, 30);
  const secret = "test-secret-with-at-least-32-characters";
  const claimed = await claimGiftOrder(database, 1, "5", secret, 1000);
  assert.equal((await claimGiftOrder(database, 1, "5", secret, 1001)).code, claimed.code);
  assert.equal(await claimGiftOrder(database, 1, "6", secret, 1001), null);
  assert.notEqual(sqlite.prepare("SELECT code_ciphertext FROM gift_orders WHERE id = 1").get().code_ciphertext, claimed.code);
  assert.equal((await redeemGiftCard(database, claimed.code, 1001)).service_name, "آزمون");
  assert.equal(await redeemGiftCard(database, claimed.code, 1002), null);
  sqlite.prepare("INSERT INTO gift_orders (buyer_chat_id, service_name, price, validity_days, status, validity_start, approved_at) VALUES (?, ?, ?, ?, 'approved', 'approval', ?)").run("7", "آزمون", 100, 1, 1000);
  assert.equal(await claimGiftOrder(database, 2, "7", secret, 87400), null);
} finally {
  sqlite.close();
}
