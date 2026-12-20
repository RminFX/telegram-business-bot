#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { databaseIdFromOutput, setupConfig, validateSetup } from "../src/setup-config.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const directory = resolve(root, "local-data");
const statePath = resolve(directory, "setup-state.json");
const configPath = resolve(directory, "wrangler.json");
const pendingSecretsPath = resolve(directory, "pending-secrets.json");
const lockPath = resolve(directory, "setup.lock");
const accountPath = resolve(directory, "cloudflare-account.json");
const wrangler = "wrangler@4.173.1";

const messages = {
  fa: {
    welcome: "راه‌انداز ربات — هر مرحله را با حوصله انجام دهید. برای توقف Ctrl+C را بزنید.",
    prerequisites: "به Node.js 22.19 یا جدیدتر، npm، اینترنت، حساب Cloudflare و ربات ساخته‌شده در BotFather نیاز دارید. سقف خدمات رایگان محدود است.",
    start: "شروع می‌کنید؟ (yes/no): ",
    name: "یک نام جدید انگلیسی برای Worker وارد کنید (حروف کوچک، عدد و خط تیره): ",
    subdomain: "نام زیردامنه workers.dev حساب Cloudflare را وارد کنید (فقط بخش قبل از workers.dev): ",
    admin: "شناسه عددی تلگرام مدیر اصلی را وارد کنید: ",
    token: "توکن ربات BotFather را وارد کنید (نمایش داده نمی‌شود): ",
    confirmName: "این نام باید مخصوص نصب جدید باشد؛ انتشار روی Worker موجود می‌تواند آن را جایگزین کند. برای تأیید نام را دوباره وارد کنید: ",
    resume: "تنظیمات یک نصب قبلی پیدا شد؛ ادامه می‌دهیم. برای نصب جداگانه از پوشه پروژه دیگری استفاده کنید.",
    login: "ابتدا اتصال حساب Cloudflare بررسی می‌شود. در صورت نیاز صفحه ورود باز می‌شود.",
    database: "در حال ساخت پایگاه داده جدید. ممکن است Cloudflare شرایط یا محدودیت‌های حساب را بررسی کند.",
    recover: "اگر پایگاه داده در اجرای قبلی ساخته شده، شناسه آن را از Cloudflare وارد کنید؛ برای تلاش دوباره بنویسید retry: ",
    databaseId: "شناسه پایگاه داده ساخته‌شده را از خروجی بالا یا داشبورد Cloudflare وارد کنید: ",
    migration: "ساختار پایگاه داده اعمال می‌شود.",
    deploy: "ربات منتشر و به تلگرام متصل می‌شود. اتصال وب‌هوک قبلی همین ربات جایگزین خواهد شد. مالک باید در تلگرام Start را بزند.",
    deployConfirm: "برای تأیید انتشار نام Worker را دوباره وارد کنید: ",
    done: "راه‌اندازی زیرساخت انجام شد. ربات را در تلگرام باز کنید، Start بزنید و از مدیریت، راه‌اندازی اولیه را کامل کنید.",
    backup: "فایل local-data/setup-state.json شامل کلید بازیابی کارت هدیه است؛ یک نسخه امن و محرمانه نگه دارید. توکن ربات داخل این فایل نیست.",
    pending: "فایل موقت محرمانه از اجرای قبلی باقی مانده است. پس از بررسی، آن را حذف و دوباره اجرا کنید: ",
    lock: "راه‌انداز دیگری فعال است یا قفل اجرای متوقف‌شده باقی مانده است. ابتدا فعال‌نبودن آن را بررسی و سپس فایل قفل را حذف کنید: ",
    invalid: "ورودی معتبر نیست؛ دوباره تلاش کنید.",
    cancelled: "راه‌اندازی متوقف شد.",
    failure: "راه‌اندازی کامل نشد. پیام خطا را بررسی و سپس همین فرمان را دوباره اجرا کنید.",
  },
  en: {
    welcome: "Bot setup — follow each step. Press Ctrl+C to stop.",
    prerequisites: "You need Node.js 22.19 or later, npm, internet access, a Cloudflare account and a bot from BotFather. Free service limits apply.",
    start: "Start? (yes/no): ",
    name: "Enter a new Worker name (lowercase letters, numbers and hyphens): ",
    subdomain: "Enter your Cloudflare workers.dev subdomain (only the part before workers.dev): ",
    admin: "Enter the main administrator's numeric Telegram ID: ",
    token: "Enter the BotFather token (it will not be displayed): ",
    confirmName: "Use a new name: deployment can replace an existing Worker. Re-enter the name to confirm: ",
    resume: "An existing setup was found and will be resumed. Use another project folder for a separate installation.",
    login: "Checking Cloudflare authentication; a login page may open if needed.",
    database: "Creating a new database. Cloudflare may check account requirements or limits.",
    recover: "If the database was created previously, enter its ID from Cloudflare; type retry to try creating it again: ",
    databaseId: "Enter the created database ID from the output above or your Cloudflare dashboard: ",
    migration: "Applying database migrations.",
    deploy: "The bot will be deployed and connected to Telegram, replacing its existing webhook. Its owner must press Start in the bot.",
    deployConfirm: "Re-enter the Worker name to confirm deployment: ",
    done: "Infrastructure setup is complete. Open the bot in Telegram, press Start and complete the initial setup from management.",
    backup: "Keep a secure, private backup of local-data/setup-state.json: it contains the gift-card recovery key. The bot token is not stored there.",
    pending: "A temporary secret file remains from an earlier run. Inspect and remove it before retrying: ",
    lock: "Another setup is running or a stopped run left its lock behind. Verify no setup is running, then remove the lock: ",
    invalid: "Invalid input; try again.",
    cancelled: "Setup stopped.",
    failure: "Setup did not finish. Check the error and run this command again.",
  },
};

async function ask(prompt, secret = false) {
  const output = secret ? new Writable({ write(_chunk, _encoding, callback) { callback(); } }) : process.stdout;
  const input = createInterface({ input: process.stdin, output, terminal: true });
  try {
    if (secret) process.stdout.write(prompt);
    const answer = await input.question(secret ? "" : prompt);
    if (secret) process.stdout.write("\n");
    return answer.trim();
  } finally { input.close(); }
}

async function runWrangler(args, capture = false, accountId = null) {
  return new Promise((resolveRun, reject) => {
    const child = spawn("npx", ["--yes", wrangler, ...args], { cwd: root, env: { ...process.env, ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}) }, stdio: capture ? ["inherit", "pipe", "pipe"] : "inherit" });
    let output = "";
    if (capture) {
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => { output += chunk.toString(); process.stdout.write(chunk); });
    }
    child.once("error", reject);
    child.once("close", (code) => code === 0 ? resolveRun(output) : reject(new Error(`Wrangler exited with code ${code}`)));
  });
}

export async function telegramRequest(token, method, body = {}, request = fetch) {
  let response;
  try { response = await request(`https://api.telegram.org/bot${token}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); } catch { throw new Error("Could not connect to Telegram"); }
  let data;
  try { data = await response.json(); } catch { throw new Error("Telegram returned an invalid response"); }
  if (!response.ok || !data.ok) throw new Error(`Telegram ${method} failed (${response.status})`);
  return data.result;
}

async function saveState(state) {
  const temporary = resolve(directory, `setup-state-${randomBytes(8).toString("hex")}.tmp`);
  try { await writeFile(temporary, JSON.stringify(state, null, 2) + "\n", { mode: 0o600, flag: "wx" }); await rename(temporary, statePath); }
  finally { await unlink(temporary).catch((error) => { if (error.code !== "ENOENT") throw error; }); }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Run setup in an interactive terminal");
  if (process.platform === "win32") throw new Error("Run setup in WSL on Windows");
  const version = process.versions.node.split(".").map(Number);
  if (version[0] < 22 || (version[0] === 22 && version[1] < 19)) throw new Error("Node.js 22.19 or newer is required");
  const language = (await ask("زبان / Language (fa/en) [fa]: ")).toLowerCase() === "en" ? "en" : "fa";
  const text = messages[language];
  console.log(text.welcome, "\n", text.prerequisites);
  if ((await ask(text.start)).toLowerCase() !== "yes") return console.log(text.cancelled);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  let lock;
  try { lock = await open(lockPath, "wx", 0o600); } catch (error) { if (error.code === "EEXIST") throw new Error(text.lock + lockPath); throw error; }
  try {
  try { await readFile(pendingSecretsPath); throw new Error(text.pending + pendingSecretsPath); } catch (error) { if (error.code !== "ENOENT") throw error; }
  let state;
  try { state = JSON.parse(await readFile(statePath, "utf8")); console.log(text.resume); } catch (error) { if (error.code !== "ENOENT") throw error; }
  let botToken;
  if (!state) {
    const name = (await ask(text.name)).toLowerCase();
    const subdomain = (await ask(text.subdomain)).toLowerCase();
    const adminId = await ask(text.admin);
    botToken = await ask(text.token, true);
    validateSetup({ name, subdomain, adminId, botToken });
    if (await ask(text.confirmName) !== name) return console.log(text.cancelled);
    const bot = await telegramRequest(botToken, "getMe");
    state = { name, subdomain, adminId, botId: String(bot.id), webhookSecret: randomBytes(32).toString("hex"), giftSecret: randomBytes(32).toString("hex"), databaseId: null, createAttempted: false };
    await writeFile(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600, flag: "wx" });
    console.log(text.backup);
  } else {
    botToken = await ask(text.token, true);
    validateSetup({ ...state, botToken });
    if (!/^[a-f0-9]{64}$/.test(state.webhookSecret || "") || !/^[a-f0-9]{64}$/.test(state.giftSecret || "")) throw new Error("Invalid setup state; restore the original secure backup");
    const bot = await telegramRequest(botToken, "getMe");
    if (!state.botId || String(bot.id) !== state.botId) throw new Error("This token belongs to a different bot");
  }
  console.log(text.login);
  try { await runWrangler(["whoami"]); } catch { await runWrangler(["login"]); }
  let account;
  try { account = JSON.parse(await readFile(accountPath, "utf8")); } catch (error) { if (error.code !== "ENOENT") throw error; }
  if (!account) {
    const accountId = await ask(language === "fa" ? "شناسه Account ID کلودفلر را از داشبورد وارد کنید: " : "Enter the Cloudflare Account ID from your dashboard: ");
    if (!/^[a-f0-9]{32}$/i.test(accountId)) throw new Error("Invalid Cloudflare Account ID");
    account = { accountId: accountId.toLowerCase() };
    await writeFile(accountPath, JSON.stringify(account, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  }
  if (!/^[a-f0-9]{32}$/.test(account.accountId || "")) throw new Error("Invalid saved Cloudflare Account ID");
  if (!state.databaseId) {
    if (state.createAttempted) {
      const answer = await ask(text.recover);
      if (answer.toLowerCase() !== "retry") state.databaseId = answer;
    }
    if (!state.databaseId) {
      state.createAttempted = true;
      await saveState(state);
      console.log(text.database);
      const output = await runWrangler(["d1", "create", state.name + "-db"], true, account.accountId);
      state.databaseId = databaseIdFromOutput(output) || await ask(text.databaseId);
    }
    setupConfig(state);
    await saveState(state);
  }
  const config = setupConfig(state);
  await writeFile(configPath, JSON.stringify(config, null, 2) + "\n", { mode: 0o600 });
  console.log(text.migration);
  await runWrangler(["d1", "migrations", "apply", "DB", "--remote", "--config", configPath], false, account.accountId);
  console.log(text.deploy);
  if (await ask(text.deployConfirm) !== state.name) return console.log(text.cancelled);
  let secretsWritten = false;
  try {
    await writeFile(pendingSecretsPath, JSON.stringify({ BOT_TOKEN: botToken, ADMIN_CHAT_ID: state.adminId, WEBHOOK_SECRET: state.webhookSecret, GIFT_CODE_SECRET: state.giftSecret }), { mode: 0o600, flag: "wx" });
    secretsWritten = true;
    await runWrangler(["deploy", "--config", configPath, "--secrets-file", pendingSecretsPath], false, account.accountId);
  } finally { if (secretsWritten) await unlink(pendingSecretsPath).catch((error) => { if (error.code !== "ENOENT") throw error; }); }
  const origin = new URL(config.vars.WEB_APP_URL).origin;
  await telegramRequest(botToken, "setWebhook", { url: origin + "/webhook", secret_token: state.webhookSecret, allowed_updates: ["message", "callback_query"] });
  console.log(text.done, "\n", text.backup);
  } finally { await lock.close(); await unlink(lockPath); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((error) => { console.error(messages.fa.failure, "\n", messages.en.failure, "\n", error.message); process.exitCode = 1; });
