import assert from "node:assert/strict";
import { databaseIdFromOutput, setupConfig, validateSetup } from "../src/setup-config.js";
import { telegramRequest } from "../scripts/setup.mjs";

const valid = { name: "example-bot", subdomain: "example-user", adminId: "123456", botToken: "123456:abcdefghijklmnopqrstuvwxyzABCDE" };
assert.doesNotThrow(() => validateSetup(valid));
for (const changes of [{ name: "-bad" }, { name: "bad.example" }, { subdomain: "bad.example" }, { adminId: "-1" }, { botToken: "bad" }]) assert.throws(() => validateSetup({ ...valid, ...changes }));
const databaseId = "12345678-1234-1234-1234-123456789abc";
const config = setupConfig({ ...valid, databaseId });
assert.equal(config.d1_databases[0].database_id, databaseId);
assert.equal(config.vars.WEB_APP_URL, "https://example-bot.example-user.workers.dev/app");
assert.throws(() => setupConfig({ ...valid, databaseId: "bad" }));
assert.equal(databaseIdFromOutput(`database_id = "${databaseId}"\n${databaseId}`), databaseId);
assert.equal(databaseIdFromOutput(`${databaseId} abcdefab-abcd-abcd-abcd-abcdefabcdef`), null);
assert.equal(databaseIdFromOutput("No ID"), null);
assert.deepEqual(await telegramRequest(valid.botToken, "getMe", {}, async () => Response.json({ ok: true, result: { id: 123 } })), { id: 123 });
await assert.rejects(telegramRequest(valid.botToken, "getMe", {}, async () => { throw new Error(`secret ${valid.botToken}`); }), (error) => !error.message.includes(valid.botToken));
await assert.rejects(telegramRequest(valid.botToken, "getMe", {}, async () => Response.json({ ok: false, description: valid.botToken }, { status: 401 })), (error) => !error.message.includes(valid.botToken));
