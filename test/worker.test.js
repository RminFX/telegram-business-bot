import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker from "../src/index.js";
import { customerDashboardHtml } from "../src/customer-dashboard.js";
import { dashboardHtml } from "../src/dashboard.js";
import { branchDashboardHtml } from "../src/branch-dashboard.js";

async function healthCheck() {
  const response = await worker.fetch(new Request("https://example.test/health"), {});
  assert.equal(response.status, 200);
}

async function rejectsIncorrectSecret() {
  const env = { BOT_TOKEN: "test", WEBHOOK_SECRET: "expected", ADMIN_CHAT_ID: "1", DB: {} };
  const request = new Request("https://example.test/webhook", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "incorrect" } });
  const response = await worker.fetch(request, env);
  assert.equal(response.status, 401);
}

async function rejectsMissingConfiguration() {
  const response = await worker.fetch(new Request("https://example.test/webhook", { method: "POST" }), {});
  assert.equal(response.status, 503);
}

async function rejectsUnknownRoutes() {
  const response = await worker.fetch(new Request("https://example.test/other"), {});
  assert.equal(response.status, 404);
}

async function rejectsAdminActionsFromAnotherUser() {
  const statements = [];
  const database = {
    prepare(sql) {
      statements.push(sql);
      return { bind() { return this; }, async first() { return null; } };
    },
  };
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return Response.json({ ok: true, result: true });
  };
  try {
    const env = { BOT_TOKEN: "test", WEBHOOK_SECRET: "expected", ADMIN_CHAT_ID: "1", DB: database };
    const update = { callback_query: { id: "callback", data: "review:approve:1", from: { id: 2 }, message: { chat: { id: 2, type: "private" } } } };
    const request = new Request("https://example.test/webhook", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "expected", "content-type": "application/json" }, body: JSON.stringify(update) });
    const response = await worker.fetch(request, env);
    assert.equal(response.status, 200);
    assert.equal(statements.some((sql) => sql.includes("UPDATE requests")), false);
    assert.equal(calls.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

async function dashboardRequiresAuthenticatedAdmin() {
  const env = { BOT_TOKEN: "test", ADMIN_CHAT_ID: "1", DB: { prepare() { return { async all() { return { results: [] }; } }; } } };
  function signedInit(userId) {
    const values = new URLSearchParams({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: userId }) });
    const data = [...values.entries()].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0).map(([key, value]) => `${key}=${value}`).join("\n");
    const key = createHmac("sha256", "WebAppData").update(env.BOT_TOKEN).digest();
    values.set("hash", createHmac("sha256", key).update(data).digest("hex"));
    return values.toString();
  }
  for (const [initData, expected] of [["", 401], [signedInit(2), 401], [signedInit(1), 200]]) {
    const request = new Request("https://example.test/api/admin/services", { headers: { "x-telegram-init-data": initData } });
    assert.equal((await worker.fetch(request, env)).status, expected);
  }
}

await healthCheck();
await rejectsIncorrectSecret();
await rejectsMissingConfiguration();
await rejectsUnknownRoutes();
await rejectsAdminActionsFromAnotherUser();
await dashboardRequiresAuthenticatedAdmin();
const customerScript = customerDashboardHtml.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
assert.ok(customerScript);
assert.doesNotThrow(() => new Function(customerScript));
for (const html of [dashboardHtml, branchDashboardHtml]) {
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)?.[1];
  assert.ok(script);
  assert.doesNotThrow(() => new Function(script));
}
