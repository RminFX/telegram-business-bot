const encoder = new TextEncoder();

function hex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function giftCodeHash(code) {
  if (typeof code !== "string" || !/^[0-9a-f]{32}$/i.test(code)) return null;
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(code.toLowerCase()))));
}

export async function issueGiftCard(database, serviceName, validityDays, now = Math.floor(Date.now() / 1000), locationPolicy = "all") {
  if (typeof serviceName !== "string" || !serviceName.trim() || serviceName.length > 100 || !Number.isSafeInteger(validityDays) || validityDays < 1 || validityDays > 3650 || !Number.isSafeInteger(now) || !["all", "center", "home"].includes(locationPolicy)) throw new TypeError("Invalid gift card");
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const code = hex(bytes);
  const digest = await giftCodeHash(code);
  const expiresAt = now + validityDays * 86400;
  await database.prepare("INSERT INTO gift_cards (code_hash, service_name, created_at, expires_at, location_policy) VALUES (?, ?, ?, ?, ?)").bind(digest, serviceName.trim(), now, expiresAt, locationPolicy).run();
  return { code, expiresAt };
}

export async function redeemGiftCard(database, code, now = Math.floor(Date.now() / 1000), location = null) {
  const digest = await giftCodeHash(code);
  if (!digest || !Number.isSafeInteger(now) || (location !== null && !["center", "home"].includes(location))) return null;
  return database.prepare("UPDATE gift_cards SET status = 'redeemed', redeemed_at = ?, redeemed_location = ? WHERE code_hash = ? AND status = 'active' AND expires_at > ? AND (location_policy = 'all' OR location_policy = ?) RETURNING id, service_name, expires_at, redeemed_location").bind(now, location, digest, now, location).first();
}

async function encryptionKey(secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Gift encryption secret is not configured");
  const material = await crypto.subtle.digest("SHA-256", encoder.encode(`gift-code-v1:${secret}`));
  return crypto.subtle.importKey("raw", material, "AES-GCM", false, ["encrypt", "decrypt"]);
}

function fromHex(value) {
  if (typeof value !== "string" || value.length % 2 || !/^[0-9a-f]+$/i.test(value)) throw new Error("Invalid encrypted gift code");
  return Uint8Array.from(value.match(/../g), (byte) => Number.parseInt(byte, 16));
}

export async function claimGiftOrder(database, orderId, buyerChatId, secret, now = Math.floor(Date.now() / 1000)) {
  if (!Number.isSafeInteger(orderId) || orderId < 1 || typeof buyerChatId !== "string" || !Number.isSafeInteger(now)) throw new TypeError("Invalid gift order");
  const key = await encryptionKey(secret);
  const code = hex(crypto.getRandomValues(new Uint8Array(16)));
  const nonce = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: encoder.encode(`${orderId}:${buyerChatId}`) }, key, encoder.encode(code));
  const digest = await giftCodeHash(code);
  const claimed = await database.prepare("UPDATE gift_orders SET status = 'issued', code_hash = ?, code_ciphertext = ?, code_nonce = ?, issued_at = ? WHERE id = ? AND buyer_chat_id = ? AND status = 'approved' AND (validity_start = 'claim' OR (approved_at IS NOT NULL AND approved_at + validity_days * 86400 > ?)) RETURNING code_ciphertext, code_nonce, issued_at, validity_days, validity_start, approved_at, location_policy").bind(digest, hex(new Uint8Array(ciphertext)), hex(nonce), now, orderId, buyerChatId, now).first();
  const order = claimed || await database.prepare("SELECT code_ciphertext, code_nonce, issued_at, validity_days, validity_start, approved_at, location_policy FROM gift_orders WHERE id = ? AND buyer_chat_id = ? AND status = 'issued'").bind(orderId, buyerChatId).first();
  if (!order) return null;
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromHex(order.code_nonce), additionalData: encoder.encode(`${orderId}:${buyerChatId}`) }, key, fromHex(order.code_ciphertext));
  return { code: new TextDecoder().decode(decrypted), expiresAt: (order.validity_start === "approval" ? order.approved_at : order.issued_at) + order.validity_days * 86400, locationPolicy: order.location_policy };
}
