import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { validateTelegramInitData } from "../src/telegram-auth.js";

function sign(parameters, token) {
  const data = [...parameters.entries()].sort(([first], [second]) => first < second ? -1 : first > second ? 1 : 0).map(([key, value]) => `${key}=${value}`).join("\n");
  const key = createHmac("sha256", "WebAppData").update(token).digest();
  parameters.set("hash", createHmac("sha256", key).update(data).digest("hex"));
  return parameters.toString();
}

const token = "test-token";
const time = 1800000000;
const parameters = new URLSearchParams({ auth_date: String(time), user: JSON.stringify({ id: 42 }) });
const valid = sign(parameters, token);
assert.deepEqual(await validateTelegramInitData(valid, token, time), { id: 42 });
assert.equal(await validateTelegramInitData(valid, "wrong-token", time), null);
assert.equal(await validateTelegramInitData(valid, token, time + 3601), null);
assert.equal(await validateTelegramInitData(valid, token, time - 31), null);
assert.equal(await validateTelegramInitData(`${valid}&user=other`, token, time), null);
assert.equal(await validateTelegramInitData(valid.replace("42", "43"), token, time), null);
