const encoder = new TextEncoder();

async function hmacKey(bytes, usages) {
  return crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, usages);
}

export async function validateTelegramInitData(initData, botToken, now = Math.floor(Date.now() / 1000)) {
  if (typeof initData !== "string" || initData.length > 8192 || !botToken) return null;
  const parameters = new URLSearchParams(initData);
  const entries = [...parameters.entries()];
  if (new Set(entries.map(([key]) => key)).size !== entries.length) return null;
  const hash = parameters.get("hash");
  const authDate = parameters.get("auth_date");
  if (!hash || !/^[a-f0-9]{64}$/i.test(hash) || !authDate || !/^\d+$/.test(authDate)) return null;
  const timestamp = Number(authDate);
  if (!Number.isSafeInteger(timestamp) || timestamp > now + 30 || now - timestamp > 3600) return null;
  const dataCheckString = entries.filter(([key]) => key !== "hash").sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0).map(([key, value]) => `${key}=${value}`).join("\n");
  const initialKey = await hmacKey(encoder.encode("WebAppData"), ["sign"]);
  const secret = await crypto.subtle.sign("HMAC", initialKey, encoder.encode(botToken));
  const validationKey = await hmacKey(secret, ["verify"]);
  const signature = Uint8Array.from(hash.match(/../g), (byte) => Number.parseInt(byte, 16));
  if (!await crypto.subtle.verify("HMAC", validationKey, signature, encoder.encode(dataCheckString))) return null;
  try {
    const user = JSON.parse(parameters.get("user") || "null");
    return user && Number.isSafeInteger(user.id) && user.id > 0 ? { id: user.id } : null;
  } catch {
    return null;
  }
}
