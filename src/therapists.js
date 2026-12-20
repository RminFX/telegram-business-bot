import { validateTelegramInitData } from "./telegram-auth.js";

export async function handleTherapists(request, env) {
  if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return new Response("Service unavailable", { status: 503 });
  const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
  if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return new Response("Unauthorized", { status: 401 });
  if (request.method === "GET") {
    const rows = await env.DB.prepare("SELECT id, name, active, branch_ids, service_ids FROM therapists ORDER BY id").all();
    return Response.json({ therapists: rows.results.map((row) => ({ ...row, branch_ids: row.branch_ids === null ? null : JSON.parse(row.branch_ids), service_ids: row.service_ids === null ? null : JSON.parse(row.service_ids) })) }, { headers: { "cache-control": "no-store" } });
  }
  if (!["POST", "PATCH"].includes(request.method)) return new Response("Method not allowed", { status: 405 });
  let payload;
  try { const text = await request.text(); if (text.length > 4096) return new Response("Payload too large", { status: 413 }); payload = JSON.parse(text); } catch { return new Response("Invalid request", { status: 400 }); }
  const validIds = (ids) => ids === null || (Array.isArray(ids) && ids.length <= 20 && ids.every((id) => Number.isSafeInteger(id) && id > 0) && new Set(ids).size === ids.length);
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || typeof payload.name !== "string" || !payload.name.trim() || payload.name.trim().length > 100 || ![0, 1].includes(payload.active) || !validIds(payload.branch_ids) || !validIds(payload.service_ids) || (request.method === "PATCH" && (!Number.isSafeInteger(payload.id) || payload.id < 1))) return new Response("Invalid request", { status: 400 });
  const branches = payload.branch_ids?.length ? payload.branch_ids : null;
  const services = payload.service_ids?.length ? payload.service_ids : null;
  if (branches) {
    const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM branches WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(branches)).first();
    if (count.count !== branches.length) return new Response("Invalid branches", { status: 400 });
  }
  if (services) {
    const count = await env.DB.prepare("SELECT COUNT(*) AS count FROM services WHERE id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(services)).first();
    if (count.count !== services.length) return new Response("Invalid services", { status: 400 });
  }
  const values = [payload.name.trim(), payload.active, branches ? JSON.stringify(branches) : null, services ? JSON.stringify(services) : null];
  const row = request.method === "POST"
    ? await env.DB.prepare("INSERT INTO therapists (name, active, branch_ids, service_ids) VALUES (?, ?, ?, ?) RETURNING id").bind(...values).first()
    : await env.DB.prepare("UPDATE therapists SET name = ?, active = ?, branch_ids = ?, service_ids = ? WHERE id = ? RETURNING id").bind(...values, payload.id).first();
  if (!row) return new Response("Not found", { status: 404 });
  return Response.json({ id: row.id }, { status: request.method === "POST" ? 201 : 200, headers: { "cache-control": "no-store" } });
}
