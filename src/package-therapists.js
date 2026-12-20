import { validateTelegramInitData } from "./telegram-auth.js";

export async function handlePackageTherapists(request, env, services = false) {
  const fail = (message, status) => new Response(message, { status, headers: { "cache-control": "no-store" } });
  if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return fail("Service unavailable", 503);
  const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
  if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return fail("Unauthorized", 401);
  if (request.method === "GET") {
    const field = services ? "service_ids" : "therapist_ids", table = services ? "services" : "therapists";
    const products = await env.DB.prepare(`SELECT id, name, ${field} FROM package_products WHERE active = 1 ORDER BY id`).all();
    const choices = await env.DB.prepare(`SELECT id, name, active FROM ${table} ORDER BY id LIMIT 100`).all();
    return Response.json({ products: products.results.map((product) => ({ ...product, [field]: product[field] === null ? [] : JSON.parse(product[field]) })), [services ? "services" : "therapists"]: choices.results }, { headers: { "cache-control": "no-store" } });
  }
  if (request.method !== "PUT") return fail("Method not allowed", 405);
  let payload;
  try { const body = await request.text(); if (body.length > 4096) return fail("Payload too large", 413); payload = JSON.parse(body); } catch { return fail("Invalid request", 400); }
  const field = services ? "service_ids" : "therapist_ids", table = services ? "services" : "therapists", selected = payload?.[field];
  if (!Number.isSafeInteger(payload?.id) || payload.id < 1 || !Array.isArray(selected) || selected.length > 100 || selected.some((id) => !Number.isSafeInteger(id) || id < 1) || new Set(selected).size !== selected.length) return fail("Invalid request", 400);
  const ids = JSON.stringify(selected);
  const result = await env.DB.prepare(`UPDATE package_products SET ${field} = ? WHERE id = ? AND active = 1 AND (SELECT COUNT(*) FROM ${table} WHERE id IN (SELECT value FROM json_each(?))) = ? RETURNING id`).bind(selected.length ? ids : null, payload.id, ids, selected.length).first();
  if (!result) return fail("Product or therapist not found", 404);
  return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
}
