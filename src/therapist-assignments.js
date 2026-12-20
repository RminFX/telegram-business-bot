import { validateTelegramInitData } from "./telegram-auth.js";

export async function handleTherapistAssignments(request, env, branch) {
  const fail = (message, status) => new Response(message, { status, headers: { "cache-control": "no-store" } });
  if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return fail("Service unavailable", 503);
  const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
  if (!user) return fail("Unauthorized", 401);
  const actor = String(user.id);
  if (!branch && actor !== String(env.ADMIN_CHAT_ID)) return fail("Unauthorized", 401);
  if (branch) {
    const allowed = await env.DB.prepare("SELECT 1 AS allowed FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.chat_id = ? AND b.active = 1 LIMIT 1").bind(actor).first();
    if (!allowed) return fail("Unauthorized", 401);
  }
  const scope = branch ? "EXISTS (SELECT 1 FROM branch_staff staff JOIN branches b ON b.id = staff.branch_id WHERE staff.chat_id = ? AND staff.branch_id = r.branch_id AND b.active = 1)" : "? IS NOT NULL";
  if (request.method === "GET") {
    const id = new URL(request.url).searchParams.get("request_id");
    if (!id || !/^[1-9]\d{0,14}$/.test(id)) return fail("Invalid request", 400);
    const booking = await env.DB.prepare(`SELECT r.id, r.service_id, r.branch_id, r.therapist_id, r.therapist_name, r.therapist_version, r.status FROM requests r WHERE r.id = ? AND r.status != 'draft' AND ${scope}`).bind(Number(id), actor).first();
    if (!booking) return fail("Not found", 404);
    const therapists = await env.DB.prepare("SELECT t.id, t.name FROM therapists t WHERE t.active = 1 AND (t.branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.branch_ids) WHERE value = ?)) AND (t.service_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.service_ids) WHERE value = ?)) ORDER BY t.id LIMIT 100").bind(booking.branch_id, booking.service_id).all();
    const history = await env.DB.prepare("SELECT previous_name, therapist_name, reason, recorded_by, created_at FROM therapist_assignments WHERE request_id = ? ORDER BY id DESC LIMIT 100").bind(Number(id)).all();
    return Response.json({ booking, therapists: therapists.results, history: history.results }, { headers: { "cache-control": "no-store" } });
  }
  if (request.method !== "POST") return fail("Method not allowed", 405);
  let payload;
  try { const body = await request.text(); if (body.length > 4096) return fail("Payload too large", 413); payload = JSON.parse(body); } catch { return fail("Invalid request", 400); }
  if (payload?.confirmed !== true || !Number.isSafeInteger(payload.request_id) || payload.request_id < 1 || !Number.isSafeInteger(payload.version) || payload.version < 0 || (payload.therapist_id !== null && (!Number.isSafeInteger(payload.therapist_id) || payload.therapist_id < 1)) || typeof payload.reason !== "string" || !payload.reason.trim() || payload.reason.trim().length > 500) return fail("Invalid request", 400);
  let result;
  try {
    result = await env.DB.prepare(`INSERT INTO therapist_assignments (request_id, previous_version, previous_id, previous_name, therapist_id, therapist_name, reason, recorded_by) SELECT r.id, r.therapist_version, r.therapist_id, r.therapist_name, t.id, t.name, ?, ? FROM requests r LEFT JOIN therapists t ON t.id = ? WHERE r.id = ? AND r.therapist_version = ? AND (? IS NULL OR t.id IS NOT NULL) AND ${scope} RETURNING id`).bind(payload.reason.trim(), actor, payload.therapist_id, payload.request_id, payload.version, payload.therapist_id, actor).first();
  } catch { return fail("Assignment cannot be recorded", 409); }
  if (!result) return fail("Assignment cannot be recorded", 409);
  return Response.json({ id: result.id }, { status: 201, headers: { "cache-control": "no-store" } });
}
