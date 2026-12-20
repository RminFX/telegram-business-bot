import { brandTextColor } from "./branding.js";
import { createBackup } from "./backup.js";
import { handleTherapists } from "./therapists.js";
import { handleTherapistAssignments } from "./therapist-assignments.js";
import { handlePackageTherapists } from "./package-therapists.js";

const respond = (body, status = 200) => new Response(body, { status });
const customerLanguage = async (env, chatId) => (await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(`customer_language:${chatId}`).first())?.value === "en" ? "en" : "fa";
const validTimeZone = (value) => { if (typeof value !== "string" || value.length > 100) return null; try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(); return value; } catch { return null; } };
const businessTimeZone = async (env) => validTimeZone((await env.DB.prepare("SELECT value FROM settings WHERE key = 'business_timezone'").first())?.value) || "Asia/Tehran";
const normalizeDigits = (value) => value.replace(/[۰-۹٠-٩]/g, (digit) => String("۰۱۲۳۴۵۶۷۸۹".includes(digit) ? "۰۱۲۳۴۵۶۷۸۹".indexOf(digit) : "٠١٢٣٤٥٦٧٨٩".indexOf(digit)));
const normalizePhone = (value) => {
  if (typeof value !== "string" || value.length > 40 || !/^[+\d۰-۹٠-٩\s()-]+$/.test(value)) return null;
  const number = normalizeDigits(value).replace(/[\s()-]/g, "");
  return /^\+?\d{7,15}$/.test(number) ? number : null;
};
const phonePolicy = (value) => ["optional", "required"].includes(value) ? value : "off";
const availablePackage = `EXISTS (
  SELECT 1 FROM (SELECT id FROM branches WHERE active = 1 UNION ALL SELECT NULL WHERE NOT EXISTS (SELECT 1 FROM branches)) b
  LEFT JOIN services s ON s.active = 1 AND (p.service_ids IS NULL OR s.id IN (SELECT value FROM json_each(p.service_ids)))
    AND (s.branch_ids IS NULL OR b.id IN (SELECT value FROM json_each(s.branch_ids)))
    AND ((p.location_policy IN ('all', 'center') AND s.center_enabled = 1) OR (p.location_policy IN ('all', 'home') AND s.home_price IS NOT NULL))
  LEFT JOIN therapists t ON t.active = 1 AND (p.therapist_ids IS NULL OR t.id IN (SELECT value FROM json_each(p.therapist_ids)))
    AND (t.branch_ids IS NULL OR b.id IN (SELECT value FROM json_each(t.branch_ids)))
    AND (t.service_ids IS NULL OR s.id IN (SELECT value FROM json_each(t.service_ids)))
  WHERE (p.branch_ids IS NULL OR b.id IN (SELECT value FROM json_each(p.branch_ids)))
    AND ((p.service_ids IS NULL AND p.location_policy = 'all') OR s.id IS NOT NULL) AND (p.therapist_ids IS NULL OR t.id IS NOT NULL)
)`;
async function acceptedRules(env, payload) {
  if (!["fa", "en"].includes(payload.rules_language) || typeof payload.expected_rules !== "string" || payload.expected_rules.length > 2500 || typeof payload.rules_accepted !== "boolean") return null;
  const entries = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('rules_fa', 'rules_en')").all();
  const values = Object.fromEntries(entries.results.map(({ key, value }) => [key, value]));
  const fa = values.rules_fa || "", en = values.rules_en || "";
  const preferred = payload.rules_language === "fa" ? fa : en;
  const fallback = payload.rules_language === "fa" ? en : fa;
  const text = preferred || fallback;
  if (payload.expected_rules !== text || (text && !payload.rules_accepted)) return null;
  return { fa, en, text: text || null, language: text ? (preferred ? payload.rules_language : payload.rules_language === "fa" ? "en" : "fa") : null };
}
async function invitationHash(token) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function telegram(env, method, payload) {
  const response = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const result = await response.json();
  if (!response.ok || !result.ok) throw new Error("Telegram API request failed");
  return result.result;
}

async function send(env, chatId, text, keyboard) {
  return telegram(env, "sendMessage", {
    chat_id: chatId,
    text,
    ...(keyboard ? { reply_markup: { keyboard, resize_keyboard: true } } : {}),
  });
}

async function showMyPolicies(env, chatId) {
  const english = await customerLanguage(env, chatId) === "en";
  const types = [
    ["service", english ? "Service" : "خدمت", "requests", "chat_id", "service_name"],
    ["package", english ? "Package" : "پکیج", "package_orders", "buyer_chat_id", "product_name"],
    ["gift", english ? "Gift" : "هدیه", "gift_orders", "buyer_chat_id", "service_name"],
  ];
  const keyboard = [];
  for (const [kind, title, table, owner, name] of types) {
    const rows = await env.DB.prepare(`SELECT id, ${name} AS name FROM ${table} WHERE ${owner} = ? AND rules_accepted_at IS NOT NULL ORDER BY id DESC LIMIT 5`).bind(chatId).all();
    for (const row of rows.results) keyboard.push([{ text: `${title} #${row.id} — ${row.name}`, callback_data: `accepted_rules:${kind}:${row.id}` }]);
  }
  if (!keyboard.length) return send(env, chatId, english ? "No accepted policies are recorded for your recent orders." : "برای سفارش‌های اخیر شما پذیرش قوانینی ثبت نشده است.");
  return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Choose an order to view the accepted policies. Up to five recent orders of each type are shown." : "برای دیدن نسخه پذیرفته‌شده، سفارش را انتخاب کنید. حداکثر پنج سفارش اخیر هر نوع نشان داده می‌شود.", reply_markup: { inline_keyboard: keyboard } });
}

async function deliverNotifications(env, limit = 10) {
  for (let index = 0; index < limit; index++) {
    const now = Math.floor(Date.now() / 1000);
    const token = crypto.randomUUID();
    const notification = await env.DB.prepare("UPDATE notification_outbox SET lease_token = ?, lease_until = ? WHERE id = (SELECT id FROM notification_outbox WHERE status = 'pending' AND next_attempt <= ? AND (lease_until IS NULL OR lease_until <= ?) ORDER BY id LIMIT 1) AND status = 'pending' AND (lease_until IS NULL OR lease_until <= ?) RETURNING id, chat_id, text, attempts, branch_request_id, branch_receipt_version, reminder_request_id, reminder_scheduled_at, reminder_schedule_version").bind(token, now + 120, now, now, now).first();
    if (!notification) return;
    try {
      if (notification.branch_request_id !== null) {
        const allowed = await env.DB.prepare("SELECT 1 AS allowed FROM requests r JOIN branch_staff s ON s.branch_id = r.branch_id JOIN branches b ON b.id = r.branch_id WHERE r.id = ? AND r.receipt_version = ? AND r.status = 'pending_review' AND s.chat_id = ? AND b.active = 1").bind(notification.branch_request_id, notification.branch_receipt_version, notification.chat_id).first();
        if (!allowed) {
          await env.DB.prepare("UPDATE notification_outbox SET status = 'sent', suppressed_at = ?, lease_token = NULL, lease_until = NULL WHERE id = ? AND lease_token = ?").bind(now, notification.id, token).run();
          continue;
        }
      }
      if (notification.reminder_request_id !== null) {
        const active = await env.DB.prepare("SELECT 1 AS allowed FROM requests WHERE id = ? AND status = 'scheduled' AND scheduled_at = ? AND scheduled_at > ? AND (? IS NULL OR schedule_version = ?)").bind(notification.reminder_request_id, notification.reminder_scheduled_at, now, notification.reminder_schedule_version, notification.reminder_schedule_version).first();
        if (!active) {
          await env.DB.prepare("UPDATE notification_outbox SET status = 'sent', suppressed_at = ?, lease_token = NULL, lease_until = NULL WHERE id = ? AND lease_token = ?").bind(now, notification.id, token).run();
          continue;
        }
      }
      await send(env, notification.chat_id, notification.text);
      await env.DB.prepare("UPDATE notification_outbox SET status = 'sent', sent_at = ?, lease_token = NULL, lease_until = NULL WHERE id = ? AND lease_token = ?").bind(Math.floor(Date.now() / 1000), notification.id, token).run();
    } catch {
      const attempts = notification.attempts + 1;
      const nextAttempt = Math.floor(Date.now() / 1000) + Math.min(3600, 30 * 2 ** Math.min(attempts - 1, 7));
      await env.DB.prepare("UPDATE notification_outbox SET status = ?, attempts = ?, next_attempt = ?, lease_token = NULL, lease_until = NULL WHERE id = ? AND lease_token = ?").bind(attempts >= 10 ? "failed" : "pending", attempts, nextAttempt, notification.id, token).run();
    }
  }
}

async function mainMenu(env, chatId, cancelAwaiting = false) {
  const english = await customerLanguage(env, chatId) === "en";
  const session = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
  const cancellingReceipt = cancelAwaiting && (session?.step.startsWith("receipt:") || session?.step.startsWith("package_receipt:") || session?.step.startsWith("gift_receipt:"));
  if (session?.step.startsWith("confirm:") || session?.step.startsWith("phone:")) {
    const requestId = Number(session.step.split(":")[1]);
    await env.DB.prepare("UPDATE requests SET status = 'cancelled' WHERE id = ? AND chat_id = ? AND status = 'draft'").bind(requestId, chatId).run();
  }
  if (cancelAwaiting && session?.step.startsWith("receipt:")) {
    const requestId = Number(session.step.slice(8));
    await env.DB.prepare("UPDATE requests SET status = 'cancelled' WHERE id = ? AND chat_id = ? AND status = 'awaiting_receipt'").bind(requestId, chatId).run();
  }
  if (session?.step.startsWith("package_draft:") || (cancelAwaiting && session?.step.startsWith("package_receipt:"))) {
    const orderId = Number(session.step.split(":")[1]);
    await env.DB.prepare("UPDATE package_orders SET status = 'cancelled' WHERE id = ? AND buyer_chat_id = ? AND status IN ('draft', 'awaiting_receipt')").bind(orderId, chatId).run();
  }
  if (session?.step.startsWith("gift_draft:") || (cancelAwaiting && session?.step.startsWith("gift_receipt:"))) {
    const orderId = Number(session.step.split(":")[1]);
    await env.DB.prepare("UPDATE gift_orders SET status = 'cancelled' WHERE id = ? AND buyer_chat_id = ? AND status IN ('draft', 'awaiting_receipt')").bind(orderId, chatId).run();
  }
  if (session?.step.startsWith("setup:")) await env.DB.prepare("DELETE FROM setup_drafts WHERE chat_id = ?").bind(chatId).run();
  await env.DB.prepare("DELETE FROM customer_sessions WHERE chat_id = ?").bind(chatId).run();
  if (cancellingReceipt) await send(env, chatId, english ? "The request awaiting a receipt was cancelled. If you have already paid, contact support." : "درخواست در انتظار فیش لغو شد. اگر مبلغی پرداخت کرده‌اید، برای پیگیری با پشتیبانی تماس بگیرید.");
  const keyboard = english ? [["Services & appointments", "Buy package"], ["Gift cards", "My gift cards"], ["My requests", "My packages"], ["About", "Support"], ["Policies", "Help"]] : [["خدمات و درخواست نوبت", "خرید پکیج"], ["کارت هدیه", "کارت‌های من"], ["درخواست‌های من", "پکیج‌های من"], ["درباره ما", "پشتیبانی"], ["قوانین", "راهنما"]];
  keyboard.push(["زبان / Language"]);
  if (env.WEB_APP_URL) keyboard.push([english ? "Visual booking" : "درخواست گرافیکی"]);
  if (chatId === String(env.ADMIN_CHAT_ID)) keyboard.push([english ? "Management" : "مدیریت"]);
  const staff = await env.DB.prepare("SELECT 1 AS allowed FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.chat_id = ? AND b.active = 1 LIMIT 1").bind(chatId).first();
  if (staff && env.WEB_APP_URL) keyboard.push([english ? "Branch dashboard" : "پنل شعبه"]);
  const brand = await env.DB.prepare("SELECT value FROM settings WHERE key = 'brand_name'").first();
  const welcome = await env.DB.prepare("SELECT value FROM settings WHERE key = 'welcome_text'").first();
  return send(env, chatId, welcome?.value || (english ? (brand?.value ? `Welcome to ${brand.value}. Please choose an option.` : "Welcome. Please choose an option.") : (brand?.value ? `به ${brand.value} خوش آمدید. لطفاً یک گزینه را انتخاب کنید.` : "خوش آمدید. لطفاً یک گزینه را انتخاب کنید.")), keyboard);
}

async function setStep(env, chatId, step, serviceId = null) {
  await env.DB.prepare("INSERT INTO customer_sessions (chat_id, step, service_id) VALUES (?, ?, ?) ON CONFLICT(chat_id) DO UPDATE SET step = excluded.step, service_id = excluded.service_id, updated_at = CURRENT_TIMESTAMP").bind(chatId, step, serviceId).run();
}

async function confirmRequestDraft(env, chatId, requestId) {
  const draft = await env.DB.prepare("SELECT * FROM requests WHERE id = ? AND chat_id = ? AND status = 'draft'").bind(requestId, chatId).first();
  if (!draft || (draft.phone_policy === "required" && !draft.customer_phone)) return mainMenu(env, chatId);
  await setStep(env, chatId, `confirm:${draft.id}`);
  if (await customerLanguage(env, chatId) === "en") return telegram(env, "sendMessage", { chat_id: chatId, text: `Please review your request:\n\n${draft.branch_name ? `Branch: ${draft.branch_name}\n` : ""}Service: ${draft.service_name}${draft.therapist_name ? `\nPreferred therapist: ${draft.therapist_name}` : ""}\nDuration: ${draft.duration_minutes} minutes\n${draft.location === 'home' ? 'Location: customer location\nBase price' : 'Price'}: ${draft.price.toLocaleString('en-US')} tomans\n${draft.location === 'home' ? 'Travel cost will be quoted separately; do not pay before accepting the total.' : draft.deposit_amount === null ? 'The deposit will be agreed with the business.' : `Deposit: ${draft.deposit_amount.toLocaleString('en-US')} tomans`}\nPreferred time: ${draft.preferred_time}${draft.customer_phone ? `\nPhone: ${draft.customer_phone}` : ""}\n\nThe final appointment time will be arranged with the business.`, reply_markup: { inline_keyboard: [[{ text: draft.rules_text ? "Confirm request and accept policies" : "Confirm request", callback_data: `confirm:${draft.id}` }], [{ text: "Change preferred time", callback_data: `edit_time:${draft.id}` }], [{ text: "Policies", callback_data: `view_rules:service:${draft.id}` }]] } });
  return telegram(env, "sendMessage", { chat_id: chatId, text: `لطفاً درخواست را بررسی کنید:\n\n${draft.branch_name ? `شعبه: ${draft.branch_name}\n` : ""}خدمت: ${draft.service_name}${draft.therapist_name ? `\nماساژور پیشنهادی: ${draft.therapist_name}` : ""}\nمدت: ${draft.duration_minutes} دقیقه\n${draft.location === 'home' ? 'محل ارائه: محل مشتری\nقیمت پایه' : 'قیمت'}: ${draft.price.toLocaleString('fa-IR')} تومان\n${draft.location === 'home' ? 'هزینه رفت‌وآمد جداگانه اعلام می‌شود؛ تا تأیید مبلغ پرداخت نکنید.' : draft.deposit_amount === null ? "مبلغ بیعانه با هماهنگی تعیین می‌شود." : `بیعانه: ${draft.deposit_amount.toLocaleString('fa-IR')} تومان`}\nزمان پیشنهادی: ${draft.preferred_time}${draft.customer_phone ? `\nشماره تماس: ${draft.customer_phone}` : ""}\n\nزمان نهایی پس از هماهنگی مشخص می‌شود.`, reply_markup: { inline_keyboard: [[{ text: draft.rules_text ? "تأیید درخواست و پذیرش قوانین" : "تأیید درخواست", callback_data: `confirm:${draft.id}` }], [{ text: "تغییر زمان پیشنهادی", callback_data: `edit_time:${draft.id}` }], [{ text: "قوانین", callback_data: `view_rules:service:${draft.id}` }]] } });
}

async function notifyHomeRequest(env, requestId, branchId) {
  if (!env.ADMIN_CHAT_ID) return;
  try {
    await env.DB.prepare("INSERT INTO notification_outbox (chat_id, text) SELECT chat_id, ? FROM (SELECT ? AS chat_id UNION SELECT s.chat_id FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.branch_id = ? AND b.active = 1)").bind(`درخواست خدمت در محل شماره ${requestId} ثبت شد. برای اعلام هزینه رفت‌وآمد، پنل درخواست‌ها را باز کنید.`, String(env.ADMIN_CHAT_ID), branchId).run();
    await deliverNotifications(env);
  } catch {}
}

async function continueService(env, chatId, serviceId, branchId, home, previousStep) {
  const english = await customerLanguage(env, chatId) === "en";
  const selection = await env.DB.prepare("SELECT value FROM settings WHERE key = 'therapist_selection'").first();
  const therapists = selection?.value === 'customer' ? await env.DB.prepare("SELECT id, name FROM therapists WHERE active = 1 AND (branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(therapists.branch_ids) WHERE value = ?)) AND (service_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(therapists.service_ids) WHERE value = ?)) ORDER BY id LIMIT 50").bind(branchId, serviceId).all() : { results: [] };
  const step = (therapists.results.length ? 'therapist' : 'time') + (home ? '_home' : '');
  const updated = await env.DB.prepare("UPDATE customer_sessions SET step = ?, service_id = ?, therapist_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ? AND step = ? RETURNING chat_id").bind(step, serviceId, chatId, previousStep).first();
  if (!updated) return send(env, chatId, english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید.");
  if (therapists.results.length) return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Choose a therapist or let the business arrange one. This does not confirm an appointment time." : "ماساژور را انتخاب کنید یا هماهنگی را به مدیر بسپارید. انتخاب به معنی تأیید زمان نیست.", reply_markup: { inline_keyboard: [...therapists.results.map((item) => [{ text: item.name, callback_data: `therapist:${item.id}` }]), [{ text: english ? "Arrange with the business" : "هماهنگی با مدیر", callback_data: "therapist:0" }]] } });
  return send(env, chatId, english ? "Write your preferred time. The final time will be arranged with the business." : "زمان پیشنهادی خود را بنویسید. زمان نهایی پس از هماهنگی مشخص می‌شود.", english ? [["Back"], ["Cancel"]] : [["بازگشت"], ["انصراف"]]);
}

async function showServices(env, chatId, branchId = null) {
  const english = await customerLanguage(env, chatId) === "en";
  const branch = branchId ? await env.DB.prepare("SELECT name, address, map_url, working_hours FROM branches WHERE id = ? AND active = 1").bind(branchId).first() : null;
  if (branchId && !branch) return send(env, chatId, english ? "This branch is no longer available. Please start again." : "این شعبه دیگر در دسترس نیست؛ از منو دوباره تلاش کنید.");
  const services = await env.DB.prepare("SELECT id, name, duration_minutes, price, home_price, center_enabled FROM services WHERE active = 1 AND (center_enabled = 1 OR home_price IS NOT NULL) AND (branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(services.branch_ids) WHERE value = ?)) ORDER BY id").bind(branchId).all();
  if (!services.results.length) return send(env, chatId, english ? "No services are currently available." : "در حال حاضر خدمتی ثبت نشده است.");
  await env.DB.prepare("INSERT INTO customer_sessions (chat_id, step, branch_id) VALUES (?, 'service', ?) ON CONFLICT(chat_id) DO UPDATE SET step = 'service', service_id = NULL, therapist_id = NULL, branch_id = excluded.branch_id, updated_at = CURRENT_TIMESTAMP").bind(chatId, branchId).run();
  const options = services.results.map((service) => [{ text: english ? `${service.name} — ${service.duration_minutes} minutes — ${(service.center_enabled ? service.price : service.home_price).toLocaleString('en-US')} tomans${service.center_enabled ? '' : ' — customer location (base price)'}` : `${service.name} — ${service.duration_minutes} دقیقه — ${(service.center_enabled ? service.price : service.home_price).toLocaleString('fa-IR')} تومان${service.center_enabled ? '' : ' — محل مشتری (قیمت پایه)'}`, callback_data: `service:${service.id}` }]);
  const details = branch ? [english ? `Branch: ${branch.name}` : `شعبه: ${branch.name}`, branch.address && `${english ? 'Address' : 'آدرس'}: ${branch.address}`, branch.working_hours && `${english ? 'Hours' : 'ساعات کاری'}: ${branch.working_hours}`, branch.map_url && `${english ? 'Map' : 'نقشه'}: ${branch.map_url}`].filter(Boolean).join("\n") + "\n\n" : "";
  return telegram(env, "sendMessage", { chat_id: chatId, text: `${details}${english ? 'Choose a service:' : 'یک خدمت را انتخاب کنید:'}`, reply_markup: { inline_keyboard: options } });
}

async function adminMenu(env, chatId) {
  const english = await customerLanguage(env, chatId) === "en";
  await env.DB.prepare("DELETE FROM setup_drafts WHERE chat_id = ?").bind(chatId).run();
  await env.DB.prepare("DELETE FROM customer_sessions WHERE chat_id = ?").bind(chatId).run();
  const keyboard = english ? [["Add service", "Change price"], ["Payment details", "Deposit percentage"], ["Set support", "Initial setup"]] : [["افزودن خدمت", "تغییر قیمت"], ["اطلاعات پرداخت", "درصد بیعانه"], ["تنظیم پشتیبانی", "راه‌اندازی اولیه"]];
  if (env.WEB_APP_URL) keyboard.push([english ? "Dashboard" : "داشبورد"]);
  keyboard.push([english ? "Back" : "بازگشت"]);
  return send(env, chatId, english ? "Management: choose a section." : "مدیریت: یک بخش را انتخاب کنید.", keyboard);
}

async function showSetupSummary(env, chatId) {
  const draft = await env.DB.prepare("SELECT * FROM setup_drafts WHERE chat_id = ?").bind(chatId).first();
  if (!draft?.brand_name || !draft.support || !draft.payment || draft.deposit_percent == null || (draft.service_name && (draft.service_duration == null || draft.service_price == null))) return adminMenu(env, chatId);
  await setStep(env, chatId, "setup:confirm");
  if (await customerLanguage(env, chatId) === "en") {
    const service = draft.service_name ? `${draft.service_name} — ${draft.service_duration} minutes — ${draft.service_price.toLocaleString('en-US')} tomans` : "Later";
    return send(env, chatId, `Review your information:\n\nName: ${draft.brand_name}\nSupport: ${draft.support}\nPayment: ${draft.payment}\nDeposit: ${draft.deposit_percent}%\nNew branch: ${draft.branch_name || 'Later'}\nNew service: ${service}\n\nConfirm to apply these changes.`, [["Confirm and save"], ["Back"]]);
  }
  const service = draft.service_name ? `${draft.service_name} — ${draft.service_duration} دقیقه — ${draft.service_price.toLocaleString('fa-IR')} تومان` : "بعداً";
  return send(env, chatId, `اطلاعات را بررسی کنید:\n\nنام: ${draft.brand_name}\nپشتیبانی: ${draft.support}\nپرداخت: ${draft.payment}\nبیعانه: ${draft.deposit_percent} درصد\nشعبه جدید: ${draft.branch_name || 'بعداً'}\nخدمت جدید: ${service}\n\nبرای اعمال تغییرات تأیید کنید.`, [["تأیید و ذخیره"], ["بازگشت"]]);
}

async function adminMessage(env, chatId, text, session) {
  const english = await customerLanguage(env, chatId) === "en";
  const back = english ? [["Back"]] : [["بازگشت"]];
  const later = english ? [["Later"], ["Back"]] : [["بعداً"], ["بازگشت"]];
  const confirm = english ? [["Confirm and save"], ["Back"]] : [["تأیید و ذخیره"], ["بازگشت"]];
  if (text === "مدیریت") return adminMenu(env, chatId);
  if (text === "بازگشت") return mainMenu(env, chatId);
  if (text === "راه‌اندازی اولیه") {
    await env.DB.prepare("INSERT INTO setup_drafts (chat_id) VALUES (?) ON CONFLICT(chat_id) DO UPDATE SET brand_name = NULL, support = NULL, payment = NULL, deposit_percent = NULL, branch_name = NULL, service_name = NULL, service_duration = NULL, service_price = NULL").bind(chatId).run();
    await setStep(env, chatId, "setup:brand");
    return send(env, chatId, english ? "Step 1: Enter the business name." : "گام ۱: نام کسب‌وکار را بنویسید.", back);
  }
  if (session?.step.startsWith("setup:")) {
    if (!text || text.startsWith("/") || text.length > 500) return send(env, chatId, english ? "Enter a short, valid response or choose Back." : "لطفاً پاسخ کوتاه و معتبر وارد کنید یا بازگشت را بزنید.");
    if (session.step === "setup:confirm") {
      if (text !== "تأیید و ذخیره") return send(env, chatId, english ? "Choose Confirm and save, or Back to exit." : "برای ذخیره، تأیید و ذخیره را بزنید یا با بازگشت خارج شوید.", confirm);
      const draft = await env.DB.prepare("SELECT * FROM setup_drafts WHERE chat_id = ?").bind(chatId).first();
      if (!draft?.brand_name || !draft.support || !draft.payment || draft.deposit_percent == null || (draft.service_name && (draft.service_duration == null || draft.service_price == null))) return adminMenu(env, chatId);
      const settings = ["brand_name", "support", "payment", "deposit_percent"].map((key) => env.DB.prepare(`INSERT INTO settings (key, value) SELECT '${key}', CAST(${key} AS TEXT) FROM setup_drafts WHERE chat_id = ? ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(chatId));
      await env.DB.batch([...settings,
        env.DB.prepare("INSERT INTO branches (name) SELECT branch_name FROM setup_drafts WHERE chat_id = ? AND branch_name IS NOT NULL").bind(chatId),
        env.DB.prepare("INSERT INTO services (name, duration_minutes, price) SELECT service_name, service_duration, service_price FROM setup_drafts WHERE chat_id = ? AND service_name IS NOT NULL").bind(chatId),
        env.DB.prepare("DELETE FROM setup_drafts WHERE chat_id = ?").bind(chatId),
        env.DB.prepare("DELETE FROM customer_sessions WHERE chat_id = ? AND step = 'setup:confirm'").bind(chatId)]);
      await send(env, chatId, english ? "Initial settings saved. You can change other details later in Management." : "تنظیمات اولیه ذخیره شد. سایر جزئیات را می‌توانید بعداً در مدیریت تغییر دهید.");
      return adminMenu(env, chatId);
    }
    if (session.step === "setup:brand" && text.length > 100) return send(env, chatId, english ? "The business name must be at most 100 characters." : "نام کسب‌وکار نباید بیشتر از ۱۰۰ نویسه باشد.");
    if (session.step === "setup:deposit") {
      const normalized = normalizeDigits(text);
      const percent = Number(normalized);
      if (!/^\d+$/.test(normalized) || percent < 1 || percent > 100) return send(env, chatId, english ? "Enter a percentage between 1 and 100." : "درصد باید عددی بین ۱ تا ۱۰۰ باشد.");
      const draft = await env.DB.prepare("UPDATE setup_drafts SET deposit_percent = ? WHERE chat_id = ? RETURNING brand_name, support, payment, deposit_percent").bind(percent, chatId).first();
      if (!draft?.brand_name || !draft.support || !draft.payment) return adminMenu(env, chatId);
      await setStep(env, chatId, "setup:branch");
      return send(env, chatId, english ? "Enter a new branch name or choose Later. You can add other branches and addresses later." : "نام شعبه جدید را بنویسید یا بعداً را بزنید. می‌توانید شعبه‌های دیگر و آدرس را بعداً تنظیم کنید.", later);
    }
    if (session.step === "setup:branch") {
      if (text !== "بعداً" && text.length > 100) return send(env, chatId, english ? "The branch name must be at most 100 characters." : "نام شعبه نباید بیشتر از ۱۰۰ نویسه باشد.");
      await env.DB.prepare("UPDATE setup_drafts SET branch_name = ? WHERE chat_id = ?").bind(text === "بعداً" ? null : text, chatId).run();
      await setStep(env, chatId, "setup:service_name");
      return send(env, chatId, english ? "Enter a new service name or choose Later." : "نام خدمت جدید را بنویسید یا بعداً را بزنید.", later);
    }
    if (session.step === "setup:service_name") {
      if (text === "بعداً") return showSetupSummary(env, chatId);
      if (text.length > 100) return send(env, chatId, english ? "The service name must be at most 100 characters." : "نام خدمت نباید بیشتر از ۱۰۰ نویسه باشد.");
      await env.DB.prepare("UPDATE setup_drafts SET service_name = ? WHERE chat_id = ?").bind(text, chatId).run();
      await setStep(env, chatId, "setup:service_duration");
      return send(env, chatId, english ? "Enter the service duration in minutes." : "مدت خدمت را به دقیقه وارد کنید.", back);
    }
    if (session.step === "setup:service_duration" || session.step === "setup:service_price") {
      const normalized = normalizeDigits(text).replace(/[٬,\s]/g, ""), value = Number(normalized), duration = session.step === "setup:service_duration";
      if (!/^\d+$/.test(normalized) || !Number.isSafeInteger(value) || value < (duration ? 1 : 0) || value > (duration ? 1440 : 1000000000000)) return send(env, chatId, english ? (duration ? "Enter a duration from 1 to 1440 minutes." : "Enter a valid price in tomans.") : (duration ? "مدت را به دقیقه، از ۱ تا ۱۴۴۰ وارد کنید." : "قیمت معتبر را به تومان وارد کنید."));
      await env.DB.prepare(`UPDATE setup_drafts SET ${duration ? 'service_duration' : 'service_price'} = ? WHERE chat_id = ?`).bind(value, chatId).run();
      if (!duration) return showSetupSummary(env, chatId);
      await setStep(env, chatId, "setup:service_price");
      return send(env, chatId, english ? "Enter the service price in tomans." : "قیمت خدمت را به تومان وارد کنید.", back);
    }
    const steps = {
      "setup:brand": { column: "brand_name", next: "setup:support", prompt: english ? "Step 2: Enter the support contact details." : "گام ۲: راه ارتباط با پشتیبانی را بنویسید." },
      "setup:support": { column: "support", next: "setup:payment", prompt: english ? "Step 3: Enter the payment details." : "گام ۳: اطلاعات پرداخت را بنویسید." },
      "setup:payment": { column: "payment", next: "setup:deposit", prompt: english ? "Step 4: Enter the deposit percentage from 1 to 100." : "گام ۴: درصد بیعانه را از ۱ تا ۱۰۰ وارد کنید." },
    };
    const step = steps[session.step];
    if (!step) return adminMenu(env, chatId);
    const draft = await env.DB.prepare(`UPDATE setup_drafts SET ${step.column} = ? WHERE chat_id = ? RETURNING chat_id`).bind(text, chatId).first();
    if (!draft) return adminMenu(env, chatId);
    await setStep(env, chatId, step.next);
    return send(env, chatId, step.prompt, back);
  }
  if (session?.step.startsWith("schedule:")) {
    if (!text || text.startsWith("/") || text.length > 300) return send(env, chatId, english ? "Enter a short appointment time or choose Back." : "زمان جلسه را کوتاه بنویسید یا بازگشت را بزنید.");
    const requestId = Number(session.step.slice(9));
    const result = await env.DB.prepare("UPDATE requests SET scheduled_time = ?, status = 'scheduled', schedule_version = schedule_version + 1, status_actor = ?, status_note = NULL WHERE id = ? AND status = 'payment_approved' RETURNING chat_id").bind(text, chatId, requestId).first();
    if (!result) {
      await send(env, chatId, english ? "This request is no longer ready to schedule." : "این درخواست دیگر آماده ثبت زمان نیست.");
      return adminMenu(env, chatId);
    }
    await deliverNotifications(env);
    await send(env, chatId, english ? "Appointment time saved." : "زمان جلسه ثبت شد.");
    return adminMenu(env, chatId);
  }
  if (text === "داشبورد" && env.WEB_APP_URL) {
    let appUrl;
    try { appUrl = new URL(env.WEB_APP_URL); } catch { return send(env, chatId, english ? "The dashboard address is invalid." : "نشانی داشبورد معتبر نیست."); }
    if (appUrl.protocol !== "https:") return send(env, chatId, english ? "The dashboard address must use HTTPS." : "نشانی داشبورد باید امن باشد.");
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Use the button to open the dashboard." : "برای ورود به داشبورد، دکمه را بزنید.", reply_markup: { inline_keyboard: [[{ text: english ? "Open dashboard" : "باز کردن داشبورد", web_app: { url: appUrl.toString() } }]] } });
  }
  if (text === "افزودن خدمت") {
    await setStep(env, chatId, "admin:service_name");
    return send(env, chatId, english ? "Enter the service name." : "نام خدمت را بنویسید.", back);
  }
  if (text === "اطلاعات پرداخت") {
    await setStep(env, chatId, "admin:payment");
    return send(env, chatId, english ? "Enter the payment information shown to customers." : "متنی را که مشتری برای پرداخت می‌بیند بنویسید.", back);
  }
  if (text === "تنظیم پشتیبانی") {
    await setStep(env, chatId, "admin:support");
    return send(env, chatId, english ? "Enter the support contact details." : "اطلاعات ارتباط با پشتیبانی را بنویسید.", back);
  }
  if (text === "درصد بیعانه") {
    await setStep(env, chatId, "admin:deposit");
    return send(env, chatId, english ? "Enter the deposit percentage from 1 to 100." : "درصد بیعانه را از ۱ تا ۱۰۰ وارد کنید.", back);
  }
  if (text === "تغییر قیمت") {
    const services = await env.DB.prepare("SELECT id, name, price FROM services WHERE active = 1 ORDER BY id").all();
    if (!services.results.length) return send(env, chatId, english ? "No services have been added yet." : "هنوز خدمتی ثبت نشده است.");
    const buttons = services.results.map((service) => [{ text: `${service.name} — ${service.price.toLocaleString(english ? 'en-US' : 'fa-IR')} ${english ? 'tomans' : 'تومان'}`, callback_data: `price:${service.id}` }]);
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Choose a service:" : "خدمت را انتخاب کنید:", reply_markup: { inline_keyboard: buttons } });
  }
  if (!session?.step.startsWith("admin:")) return false;
  if (!text || text.startsWith("/") || text.length > 500) return send(env, chatId, english ? "Enter a short, valid response or choose Back." : "لطفاً پاسخ کوتاه و معتبر وارد کنید یا بازگشت را بزنید.");
  if (session.step === "admin:support") {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('support', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(text).run();
    await send(env, chatId, english ? "Support details saved." : "اطلاعات پشتیبانی ذخیره شد.");
    return adminMenu(env, chatId);
  }
  if (session.step === "admin:deposit") {
    const normalized = normalizeDigits(text);
    const percent = Number(normalized);
    if (!/^\d+$/.test(normalized) || percent < 1 || percent > 100) return send(env, chatId, english ? "Enter a percentage between 1 and 100." : "درصد باید عددی بین ۱ تا ۱۰۰ باشد.");
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('deposit_percent', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(normalized).run();
    await send(env, chatId, english ? "Deposit percentage saved." : "درصد بیعانه ذخیره شد.");
    return adminMenu(env, chatId);
  }
  if (session.step === "admin:payment") {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES ('payment', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(text).run();
    await send(env, chatId, english ? "Payment details saved." : "اطلاعات پرداخت ذخیره شد.");
    return adminMenu(env, chatId);
  }
  if (session.step === "admin:service_name") {
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(`draft_name:${chatId}`, text).run();
    await setStep(env, chatId, "admin:service_duration");
    return send(env, chatId, english ? "Enter the service duration in minutes." : "مدت خدمت را به دقیقه و با عدد وارد کنید.");
  }
  if (session.step === "admin:service_duration") {
    const normalized = normalizeDigits(text);
    const duration = Number(normalized);
    if (!/^\d+$/.test(normalized) || !Number.isSafeInteger(duration) || duration < 1 || duration > 1440) return send(env, chatId, english ? "Enter a duration from 1 to 1440 minutes." : "مدت باید یک عدد بین ۱ و ۱۴۴۰ دقیقه باشد.");
    await setStep(env, chatId, "admin:service_price", duration);
    return send(env, chatId, english ? "Enter the price in tomans." : "قیمت را به تومان و با عدد وارد کنید.");
  }
  if (session.step === "admin:service_price" || session.step === "admin:change_price") {
    const normalized = normalizeDigits(text).replace(/[,٬\s]/g, "");
    const price = Number(normalized);
    if (!/^\d+$/.test(normalized) || !Number.isSafeInteger(price) || price < 0 || price > 1000000000000) return send(env, chatId, english ? "Enter a valid price in tomans." : "لطفاً قیمت معتبر به تومان وارد کنید.");
    if (session.step === "admin:service_price") {
      const draft = await env.DB.prepare("SELECT value FROM settings WHERE key = ?").bind(`draft_name:${chatId}`).first();
      if (!draft) return adminMenu(env, chatId);
      await env.DB.prepare("INSERT INTO services (name, duration_minutes, price) VALUES (?, ?, ?)").bind(draft.value, session.service_id, price).run();
      await env.DB.prepare("DELETE FROM settings WHERE key = ?").bind(`draft_name:${chatId}`).run();
    } else {
      await env.DB.prepare("UPDATE services SET price = ? WHERE id = ? AND active = 1").bind(price, session.service_id).run();
    }
    await send(env, chatId, english ? "Saved." : "ذخیره شد.");
    return adminMenu(env, chatId);
  }
  return false;
}

async function receiveMessage(env, message) {
  if (!message.chat || message.chat.type !== "private" || !message.from || message.from.is_bot) return;
  const chatId = String(message.chat.id);
  const input = (message.text || "").trim();
  if (input === "/language" || input === "زبان / Language") return telegram(env, "sendMessage", { chat_id: chatId, text: "زبان را انتخاب کنید / Choose a language:", reply_markup: { inline_keyboard: [[{ text: "فارسی", callback_data: "language:fa" }, { text: "English", callback_data: "language:en" }]] } });
  const session = await env.DB.prepare("SELECT step, service_id, branch_id, therapist_id FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
  const englishCommands = { "Services & appointments": "خدمات و درخواست نوبت", "Buy package": "خرید پکیج", "Gift cards": "کارت هدیه", "My gift cards": "کارت‌های من", "My requests": "درخواست‌های من", "My packages": "پکیج‌های من", "Visual booking": "درخواست گرافیکی", "Branch dashboard": "پنل شعبه", About: "درباره ما", Support: "پشتیبانی", Policies: "قوانین", Help: "راهنما", Cancel: "انصراف", Back: "بازگشت", Skip: "رد کردن" };
  const englishAdminCommands = { Management: "مدیریت", "Add service": "افزودن خدمت", "Change price": "تغییر قیمت", "Payment details": "اطلاعات پرداخت", "Deposit percentage": "درصد بیعانه", "Set support": "تنظیم پشتیبانی", "Initial setup": "راه‌اندازی اولیه", Dashboard: "داشبورد", Later: "بعداً", "Confirm and save": "تأیید و ذخیره" };
  const enteringText = ["time", "time_home"].includes(session?.step) || /^(phone|setup|admin|schedule):/.test(session?.step || "");
  const customerControl = !enteringText || ["Back", "Cancel"].includes(input) || (session?.step.startsWith("phone:") && input === "Skip");
  const adminControl = !enteringText || (input === "Later" && ["setup:branch", "setup:service_name"].includes(session?.step)) || (input === "Confirm and save" && session?.step === "setup:confirm");
  const text = (customerControl && englishCommands[input]) || (adminControl && chatId === String(env.ADMIN_CHAT_ID) && englishAdminCommands[input]) || input;
  const english = await customerLanguage(env, chatId) === "en";
  const invitation = /^\/start(?:@[a-zA-Z0-9_]+)? join_([a-f0-9]{32})$/.exec(text);
  if (invitation) {
    const hash = await invitationHash(invitation[1]);
    const now = Math.floor(Date.now() / 1000);
    let accepted;
    try { accepted = await env.DB.prepare("UPDATE package_invitations SET claimed_at = ?, claimed_by = ? WHERE token_hash = ? AND claimed_at IS NULL AND expires_at > ? RETURNING member_id").bind(now, chatId, hash, now).first(); } catch { accepted = null; }
    if (!accepted) return send(env, chatId, english ? "This invitation is invalid or unavailable. Ask the buyer for a new invitation." : "دعوت معتبر یا قابل استفاده نیست. از خریدار بخواهید دعوت جدید بفرستد.");
    await send(env, chatId, english ? "Your account was linked to the package. Use My packages to see the balance." : "حساب شما به پکیج متصل شد. برای مشاهده مانده، از منوی «پکیج‌های من» استفاده کنید.");
    const session = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (!session) await mainMenu(env, chatId);
    return deliverNotifications(env);
  }
  if (text === "/start" || text === "/cancel" || text === "انصراف") {
    return mainMenu(env, chatId, text !== "/start");
  }
  if (text === "/help" || text === "راهنما") {
    return send(env, chatId, await customerLanguage(env, chatId) === "en" ? "Choose a service and suggest a time. The final appointment is confirmed after coordination. Use My requests, My packages or My gift cards to follow up or send receipts. Choose Support to contact the business. /start opens the menu; /cancel cancels the current process. Some sections are still in Persian." : "برای درخواست نوبت، خدمت و زمان پیشنهادی را انتخاب کنید؛ زمان نهایی پس از هماهنگی تأیید می‌شود. برای پیگیری یا ارسال فیش از «درخواست‌های من»، «پکیج‌های من» یا «کارت‌های من» استفاده کنید. برای ارتباط، «پشتیبانی» را بزنید. با /start به منو برمی‌گردید؛ /cancel فرایند فعلی را لغو می‌کند.");
  }
  if (text === "/my_policies") return showMyPolicies(env, chatId);
  if (text === "بازگشت" && ["time", "time_home", "therapist", "therapist_home", "location"].includes(session?.step)) return showServices(env, chatId, session.branch_id);
  if (text === "درخواست گرافیکی" && env.WEB_APP_URL) {
    let appUrl;
    try { appUrl = new URL(env.WEB_APP_URL); } catch { return send(env, chatId, english ? "The application address is invalid." : "نشانی برنامه معتبر نیست."); }
    if (appUrl.protocol !== "https:") return send(env, chatId, english ? "The application address must use HTTPS." : "نشانی برنامه باید امن باشد.");
    appUrl.pathname = "/customer-app";
    appUrl.search = "";
    appUrl.hash = "";
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Use the button to submit a request." : "برای ثبت درخواست دکمه را بزنید.", reply_markup: { inline_keyboard: [[{ text: english ? "Open booking" : "باز کردن درخواست نوبت", web_app: { url: appUrl.toString() } }]] } });
  }
  if (text === "پنل شعبه" && env.WEB_APP_URL) {
    const staff = await env.DB.prepare("SELECT 1 AS allowed FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.chat_id = ? AND b.active = 1 LIMIT 1").bind(chatId).first();
    if (!staff) return send(env, chatId, english ? "Access to the branch dashboard is not enabled." : "دسترسی به پنل شعبه فعال نیست.");
    let appUrl;
    try { appUrl = new URL(env.WEB_APP_URL); } catch { return send(env, chatId, english ? "The dashboard address is invalid." : "نشانی پنل معتبر نیست."); }
    if (appUrl.protocol !== "https:") return send(env, chatId, english ? "The dashboard address must use HTTPS." : "نشانی پنل باید امن باشد.");
    appUrl.pathname = "/branch-app";
    appUrl.search = "";
    appUrl.hash = "";
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Use the button to open the branch dashboard." : "برای ورود به پنل شعبه، دکمه را بزنید.", reply_markup: { inline_keyboard: [[{ text: english ? "Open branch dashboard" : "باز کردن پنل شعبه", web_app: { url: appUrl.toString() } }]] } });
  }
  if (chatId === String(env.ADMIN_CHAT_ID)) {
    const handled = await adminMessage(env, chatId, text, session);
    if (handled !== false) return handled;
  }
  if (text === "پشتیبانی") {
    const support = await env.DB.prepare("SELECT value FROM settings WHERE key = 'support'").first();
    return send(env, chatId, support?.value || (english ? "Support details have not been configured yet." : "اطلاعات پشتیبانی هنوز ثبت نشده است."));
  }
  if (text === "قوانین") {
    const entries = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('rules_fa', 'rules_en')").all();
    const rules = Object.fromEntries(entries.results.map(({ key, value }) => [key, value]));
    const preferred = english ? rules.rules_en : rules.rules_fa;
    const fallback = english ? rules.rules_fa : rules.rules_en;
    const text = preferred || (fallback ? `${english ? 'Policies are available in Persian:' : 'متن قوانین به انگلیسی است:'}\n\n${fallback}` : (english ? "Policies have not been configured; contact support for information." : "قوانین هنوز ثبت نشده‌اند؛ برای اطلاعات با پشتیبانی تماس بگیرید."));
    return telegram(env, "sendMessage", { chat_id: chatId, text, reply_markup: { inline_keyboard: [[{ text: english ? "Policies accepted for my orders" : "قوانین پذیرفته‌شده سفارش‌های من", callback_data: "my_policies" }]] } });
  }
  if (text === "درباره ما") {
    const settings = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('brand_name', 'address', 'map_url', 'website_url', 'channel_url', 'social_url')").all();
    const values = Object.fromEntries(settings.results.map(({ key, value }) => [key, value]));
    const lines = [values.brand_name, values.address && `${english ? 'Address' : 'آدرس'}: ${values.address}`, values.map_url && `${english ? 'Map' : 'نقشه'}: ${values.map_url}`, values.website_url && `${english ? 'Website' : 'وب‌سایت'}: ${values.website_url}`, values.channel_url && `${english ? 'Channel' : 'کانال'}: ${values.channel_url}`, values.social_url && `${english ? 'Social media' : 'شبکه اجتماعی'}: ${values.social_url}`].filter(Boolean);
    return send(env, chatId, lines.length ? lines.join("\n\n") : (english ? "Business information has not been configured yet." : "اطلاعات کسب‌وکار هنوز ثبت نشده است."));
  }
  if (text === "کارت هدیه") {
    if (!env.GIFT_CODE_SECRET || env.GIFT_CODE_SECRET.length < 32) return send(env, chatId, english ? "Gift card purchases are not enabled yet." : "امکان خرید کارت هدیه هنوز فعال نشده است.");
    const products = await env.DB.prepare("SELECT id, service_name, price FROM gift_products WHERE active = 1 ORDER BY id LIMIT 50").all();
    if (!products.results.length) return send(env, chatId, english ? "No gift cards are currently available." : "در حال حاضر کارت هدیه‌ای ارائه نمی‌شود.");
    await setStep(env, chatId, "gift_select");
    const keyboard = products.results.map((product) => [{ text: `${product.service_name} — ${product.price.toLocaleString(english ? 'en-US' : 'fa-IR')} ${english ? 'tomans' : 'تومان'}`, callback_data: `gift:${product.id}` }]);
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Choose a gift card service:" : "خدمت کارت هدیه را انتخاب کنید:", reply_markup: { inline_keyboard: keyboard } });
  }
  if (text === "کارت‌های من") {
    const orders = await env.DB.prepare("SELECT id, service_name, status FROM gift_orders WHERE buyer_chat_id = ? AND status IN ('awaiting_receipt', 'pending_review', 'approved', 'issued') ORDER BY id DESC LIMIT 10").bind(chatId).all();
    if (!orders.results.length) return send(env, chatId, english ? "You have no gift card orders." : "سفارش کارت هدیه‌ای برای شما ثبت نشده است.");
    const keyboard = orders.results.filter((order) => order.status !== 'pending_review').map((order) => [{ text: `${english ? (order.status === 'awaiting_receipt' ? 'Send receipt' : 'Get code') : (order.status === 'awaiting_receipt' ? 'ارسال فیش' : 'دریافت کد')}: ${order.service_name} #${order.id}`, callback_data: `${order.status === 'awaiting_receipt' ? 'resume_gift' : 'gift_claim'}:${order.id}` }]);
    if (orders.results.some((order) => order.status === 'pending_review')) await send(env, chatId, english ? "Some gift card receipts are under review." : "برخی سفارش‌های کارت هدیه در انتظار بررسی فیش هستند.");
    if (!keyboard.length) return;
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Choose a gift card:" : "کارت مورد نظر را انتخاب کنید:", reply_markup: { inline_keyboard: keyboard } });
  }
  if (text === "پکیج‌های من") {
    const packs = await env.DB.prepare("SELECT p.id, p.buyer_chat_id, p.product_name, p.session_count, p.expires_at, p.status, p.branch_ids, (SELECT COUNT(*) FROM package_redemptions r WHERE r.package_id = p.id AND r.voided_at IS NULL) AS used FROM purchased_packages p WHERE p.buyer_chat_id = ? OR EXISTS (SELECT 1 FROM package_members m WHERE m.package_id = p.id AND m.chat_id = ? AND m.active = 1) ORDER BY p.id DESC LIMIT 10").bind(chatId, chatId).all();
    const pending = await env.DB.prepare("SELECT id, product_name, status FROM package_orders WHERE buyer_chat_id = ? AND status IN ('awaiting_receipt', 'pending_review') ORDER BY id DESC LIMIT 10").bind(chatId).all();
    if (!packs.results.length && !pending.results.length) return send(env, chatId, english ? "You have no packages." : "پکیجی برای شما ثبت نشده است.");
    const now = Math.floor(Date.now() / 1000);
    const timeZone = await businessTimeZone(env);
    for (const pack of packs.results) {
      const branches = pack.branch_ids ? await env.DB.prepare("SELECT name, active FROM branches WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id").bind(pack.branch_ids).all() : null;
      const allowed = branches ? branches.results.map((branch) => branch.name + (branch.active ? '' : english ? ' (inactive)' : ' (غیرفعال)')).join(english ? ', ' : '، ') || (english ? 'No branch available; contact support' : 'شعبه‌ای موجود نیست؛ با پشتیبانی تماس بگیرید') : (english ? 'All branches' : 'همه شعبه‌ها');
      const expires = new Date(pack.expires_at * 1000).toLocaleString(english ? 'en-US' : 'fa-IR', { timeZone });
      await send(env, chatId, english ? `${pack.product_name}: ${Math.max(0, pack.session_count - pack.used).toLocaleString('en-US')} sessions remaining — ${pack.status !== 'active' ? 'inactive' : pack.expires_at <= now ? 'expired' : 'active'}\nExpires: ${expires} (${timeZone})\nAllowed branches: ${allowed}` : `${pack.product_name}: ${Math.max(0, pack.session_count - pack.used).toLocaleString('fa-IR')} جلسه باقی‌مانده — ${pack.status !== 'active' ? 'غیرفعال' : pack.expires_at <= now ? 'منقضی‌شده' : 'فعال'}\nپایان اعتبار: ${expires} (${timeZone})\nشعبه‌های مجاز: ${allowed}`);
      const ownMember = await env.DB.prepare("SELECT id FROM package_members WHERE package_id = ? AND chat_id = ? AND active = 1").bind(pack.id, chatId).first();
      if (ownMember) await telegram(env, "sendMessage", { chat_id: chatId, text: english ? "View your own session history:" : "برای دیدن جلسات خودتان:", reply_markup: { inline_keyboard: [[{ text: english ? "My sessions" : "جلسات من", callback_data: `my_package_sessions:${pack.id}` }]] } });
      if (pack.buyer_chat_id === chatId && pack.status === 'active' && pack.expires_at > now) {
        const guests = await env.DB.prepare("SELECT id, display_name FROM package_members WHERE package_id = ? AND active = 1 AND chat_id IS NULL ORDER BY id LIMIT 100").bind(pack.id).all();
        if (guests.results.length) await telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Choose a member to link their account:" : "برای اتصال حساب عضو، نام او را انتخاب کنید:", reply_markup: { inline_keyboard: guests.results.map((guest) => [{ text: guest.display_name, callback_data: `pkg_invite:${guest.id}` }]) } });
      }
    }
    const pendingLines = pending.results.map((order) => `${order.product_name} #${order.id}: ${english ? (order.status === 'awaiting_receipt' ? 'waiting for receipt' : 'receipt under review') : (order.status === 'awaiting_receipt' ? 'در انتظار ارسال فیش' : 'در انتظار بررسی فیش')}`);
    if (!pendingLines.length) return;
    const keyboard = pending.results.filter((order) => order.status === 'awaiting_receipt').map((order) => [{ text: `${english ? 'Send receipt' : 'ارسال فیش'}: ${order.product_name} #${order.id}`, callback_data: `resume_package:${order.id}` }]);
    return telegram(env, "sendMessage", { chat_id: chatId, text: `${english ? 'Package orders:' : 'سفارش‌های پکیج:'}\n\n${pendingLines.join("\n")}`, ...(keyboard.length ? { reply_markup: { inline_keyboard: keyboard } } : {}) });
  }
  if (text === "خرید پکیج") {
    const products = await env.DB.prepare(`SELECT p.id, p.name, p.session_count, p.price FROM package_products p WHERE p.active = 1 AND ${availablePackage} ORDER BY p.id LIMIT 50`).all();
    if (!products.results.length) return send(env, chatId, english ? "No packages are currently available." : "در حال حاضر پکیجی ارائه نمی‌شود.");
    await setStep(env, chatId, "package_select");
    const keyboard = products.results.map((product) => [{ text: `${product.name} — ${product.session_count} ${english ? 'sessions' : 'جلسه'} — ${product.price.toLocaleString(english ? 'en-US' : 'fa-IR')} ${english ? 'tomans' : 'تومان'}`, callback_data: `package:${product.id}` }]);
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Choose a package:" : "پکیج مورد نظر را انتخاب کنید:", reply_markup: { inline_keyboard: keyboard } });
  }
  if (text === "خدمات و درخواست نوبت") {
    const branches = await env.DB.prepare("SELECT id, name FROM branches WHERE active = 1 ORDER BY id LIMIT 50").all();
    if (!branches.results.length) {
      const configured = await env.DB.prepare("SELECT id FROM branches LIMIT 1").first();
      if (configured) return send(env, chatId, english ? "There are no active branches. Please contact support." : "در حال حاضر شعبه فعالی وجود ندارد؛ با پشتیبانی تماس بگیرید.");
    }
    if (branches.results.length < 2) return showServices(env, chatId, branches.results[0]?.id ?? null);
    await setStep(env, chatId, "branch_select");
    const options = branches.results.map((branch) => [{ text: branch.name, callback_data: `branch:${branch.id}` }]);
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Choose a branch:" : "شعبه را انتخاب کنید:", reply_markup: { inline_keyboard: options } });
  }
  if (text === "درخواست‌های من") {
    const requests = await env.DB.prepare("SELECT id, service_name, status, scheduled_time, branch_name, therapist_name, therapist_version FROM requests WHERE chat_id = ? ORDER BY id DESC LIMIT 10").bind(chatId).all();
    if (!requests.results.length) return send(env, chatId, english ? "You have no requests yet." : "هنوز درخواستی ثبت نکرده‌اید.");
    const statuses = english ? { draft: "draft", awaiting_quote: "waiting for travel quote", quote_offered: "travel quote ready for review", awaiting_receipt: "waiting for receipt", pending_review: "receipt under review", payment_approved: "payment approved; awaiting coordination", scheduled: "appointment scheduled", completed: "completed", needs_followup: "follow-up required", cancelled: "cancelled" } : { awaiting_quote: "در انتظار اعلام هزینه رفت‌وآمد", quote_offered: "هزینه رفت‌وآمد آماده بررسی", awaiting_receipt: "در انتظار فیش", pending_review: "در انتظار بررسی فیش", payment_approved: "پرداخت تأیید شده؛ در انتظار هماهنگی", scheduled: "زمان جلسه ثبت شده", completed: "برگزارشده", needs_followup: "نیازمند پیگیری", cancelled: "لغوشده" };
    const lines = requests.results.map((item) => `${item.id} — ${item.service_name}${item.branch_name ? ` — ${item.branch_name}` : ""}: ${statuses[item.status] || (english ? "under review" : "در حال بررسی")}${item.therapist_name ? `\n${english ? (item.therapist_version ? "Assigned therapist" : "Preferred therapist") : (item.therapist_version ? "ماساژور ثبت‌شده" : "ماساژور پیشنهادی")}: ${item.therapist_name}` : ""}${item.status === "scheduled" && item.scheduled_time ? `\n${english ? 'Appointment' : 'زمان جلسه'}: ${item.scheduled_time}` : ""}`);
    const keyboard = requests.results.filter((item) => ['awaiting_receipt', 'needs_followup', 'quote_offered'].includes(item.status)).map((item) => [{ text: english ? `${item.status === 'quote_offered' ? 'Review travel quote' : item.status === 'needs_followup' ? 'Resend receipt' : 'Send receipt'} for request ${item.id}` : `${item.status === 'quote_offered' ? 'بررسی هزینه رفت‌وآمد' : item.status === 'needs_followup' ? 'ارسال دوباره فیش' : 'ارسال فیش'} درخواست ${item.id}`, callback_data: `${item.status === 'quote_offered' ? 'review_quote' : item.status === 'needs_followup' ? 'resubmit_request' : 'resume_request'}:${item.id}` }]);
    return telegram(env, "sendMessage", { chat_id: chatId, text: `${english ? 'Your recent requests:' : 'آخرین درخواست‌های شما:'}\n\n${lines.join("\n")}`, ...(keyboard.length ? { reply_markup: { inline_keyboard: keyboard } } : {}) });
  }
  if (["time", "time_home"].includes(session?.step) && text && !text.startsWith("/")) {
    if (text.length > 300) return send(env, chatId, english ? "Please enter a shorter preferred time." : "لطفاً زمان پیشنهادی را کوتاه‌تر بنویسید.");
    const service = await env.DB.prepare("SELECT id, name, duration_minutes, price, home_price, center_enabled FROM services WHERE id = ? AND active = 1 AND (branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(services.branch_ids) WHERE value = ?))").bind(session.service_id, session.branch_id).first();
    const home = session.step === "time_home";
    if (!service || (home ? service.home_price === null : !service.center_enabled)) { await send(env, chatId, english ? "This service is no longer available; choose again." : "این خدمت دیگر در دسترس نیست؛ دوباره انتخاب کنید."); return mainMenu(env, chatId); }
    const branch = session.branch_id ? await env.DB.prepare("SELECT id, name, payment FROM branches WHERE id = ? AND active = 1").bind(session.branch_id).first() : null;
    if (session.branch_id && !branch) { await send(env, chatId, english ? "This branch is no longer available; choose again." : "این شعبه دیگر در دسترس نیست؛ دوباره انتخاب کنید."); return mainMenu(env, chatId); }
    const depositSetting = await env.DB.prepare("SELECT value FROM settings WHERE key = 'deposit_percent'").first();
    const percent = depositSetting && /^\d+$/.test(depositSetting.value) && Number(depositSetting.value) >= 1 && Number(depositSetting.value) <= 100 ? Number(depositSetting.value) : null;
    const price = home ? service.home_price : service.price;
    const deposit = home || percent === null ? null : Math.ceil(price * percent / 100);
    const setting = await env.DB.prepare("SELECT value FROM settings WHERE key = 'customer_phone_policy'").first();
    const policy = phonePolicy(setting?.value);
    const therapist = session.therapist_id ? await env.DB.prepare("SELECT id, name FROM therapists WHERE id = ? AND active = 1 AND (branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(therapists.branch_ids) WHERE value = ?)) AND (service_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(therapists.service_ids) WHERE value = ?))").bind(session.therapist_id, session.branch_id, service.id).first() : null;
    if (session.therapist_id && !therapist) { await send(env, chatId, english ? "The selected therapist is no longer available; choose again." : "ماساژور انتخاب‌شده دیگر در دسترس نیست؛ دوباره انتخاب کنید."); return mainMenu(env, chatId); }
    const result = await env.DB.prepare(`INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, status, deposit_amount, branch_id, branch_name, branch_payment, phone_policy, therapist_id, therapist_name, service_id, rules_text, rules_language, location, base_price, deposit_percent_snapshot) SELECT ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?, (SELECT name FROM therapists WHERE id = ?), ?, COALESCE(NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_en' : 'rules_fa'}'), ''), NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_fa' : 'rules_en'}'), '')), CASE WHEN NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_en' : 'rules_fa'}'), '') IS NOT NULL THEN '${english ? 'en' : 'fa'}' WHEN NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_fa' : 'rules_en'}'), '') IS NOT NULL THEN '${english ? 'fa' : 'en'}' ELSE NULL END, ?, ?, ? WHERE (? IS NULL OR EXISTS (SELECT 1 FROM therapists t WHERE t.id = ? AND t.active = 1 AND (t.branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.branch_ids) WHERE value = ?)) AND (t.service_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.service_ids) WHERE value = ?)))) AND EXISTS (SELECT 1 FROM services s WHERE s.id = ? AND s.active = 1 AND ${home ? 's.home_price' : 's.price'} = ? AND ${home ? '1 = 1' : 's.center_enabled = 1'} AND (s.branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(s.branch_ids) WHERE value = ?)))`).bind(chatId, service.name, service.duration_minutes, price, text, deposit, branch?.id ?? null, branch?.name ?? null, branch?.payment || null, policy, therapist?.id ?? null, therapist?.id ?? null, service.id, home ? 'home' : 'center', home ? price : null, home ? percent : null, therapist?.id ?? null, therapist?.id ?? null, session.branch_id, service.id, service.id, price, session.branch_id).run();
    if (!result.meta.changes) { await send(env, chatId, english ? "The selected therapist is no longer available; choose again." : "ماساژور انتخاب‌شده دیگر در دسترس نیست؛ دوباره انتخاب کنید."); return mainMenu(env, chatId); }
    if (policy !== "off") {
      await setStep(env, chatId, `phone:${result.meta.last_row_id}`);
      return send(env, chatId, english ? (policy === "required" ? "Enter your phone number so the business can contact you." : "Enter your phone number, or choose Skip.") : (policy === "required" ? "برای هماهنگی، شماره تماس خود را بنویسید." : "در صورت تمایل شماره تماس خود را بنویسید یا رد کردن را بزنید."), english ? (policy === "optional" ? [["Skip"], ["Cancel"]] : [["Cancel"]]) : (policy === "optional" ? [["رد کردن"], ["انصراف"]] : [["انصراف"]]));
    }
    return confirmRequestDraft(env, chatId, result.meta.last_row_id);
  }
  if (session?.step.startsWith("phone:")) {
    const requestId = Number(session.step.slice(6));
    const draft = await env.DB.prepare("SELECT phone_policy FROM requests WHERE id = ? AND chat_id = ? AND status = 'draft'").bind(requestId, chatId).first();
    if (!draft) return mainMenu(env, chatId);
    const skipped = text === "رد کردن" && draft.phone_policy === "optional";
    const phone = skipped ? null : normalizePhone(text);
    if (!skipped && !phone) return send(env, chatId, english ? "Enter a valid phone number containing 7 to 15 digits." : "شماره معتبر با ۷ تا ۱۵ رقم وارد کنید.");
    await env.DB.prepare("UPDATE requests SET customer_phone = ? WHERE id = ? AND chat_id = ? AND status = 'draft'").bind(phone, requestId, chatId).run();
    return confirmRequestDraft(env, chatId, requestId);
  }
  if (session?.step.startsWith("gift_receipt:") && message.photo?.length) {
    const orderId = Number(session.step.slice(13));
    const photo = message.photo[message.photo.length - 1];
    const order = await env.DB.prepare("UPDATE gift_orders SET receipt_file_id = ?, receipt_version = receipt_version + 1, status = 'pending_review' WHERE id = ? AND buyer_chat_id = ? AND status = 'awaiting_receipt' RETURNING *").bind(photo.file_id, orderId, chatId).first();
    if (!order) return send(env, chatId, english ? "This request is not awaiting a receipt." : "این درخواست در انتظار فیش نیست.");
    try {
      await telegram(env, "sendPhoto", { chat_id: env.ADMIN_CHAT_ID, photo: photo.file_id, caption: `خرید کارت هدیه ${order.id}\n${order.service_name}\nقیمت: ${order.price.toLocaleString('fa-IR')} تومان\nمبلغ لازم برای فعال‌سازی: ${(order.activation_amount ?? order.price).toLocaleString('fa-IR')} تومان\nشناسه خریدار: ${chatId}`, reply_markup: { inline_keyboard: [[{ text: "تأیید پرداخت و فعال‌سازی", callback_data: `gift_approve:${order.id}:${order.receipt_version}` }, { text: "نیاز به پیگیری", callback_data: `gift_followup:${order.id}:${order.receipt_version}` }]] } });
    } catch (error) {
      await env.DB.prepare("UPDATE gift_orders SET receipt_file_id = NULL, status = 'awaiting_receipt' WHERE id = ? AND status = 'pending_review' AND receipt_version = ?").bind(orderId, order.receipt_version).run();
      throw error;
    }
    await env.DB.prepare("DELETE FROM customer_sessions WHERE chat_id = ?").bind(chatId).run();
    return send(env, chatId, english ? "Your gift card receipt was sent for review." : "فیش کارت هدیه برای بررسی ارسال شد.");
  }
  if (session?.step.startsWith("package_receipt:") && message.photo?.length) {
    const orderId = Number(session.step.slice(16));
    const photo = message.photo[message.photo.length - 1];
    const order = await env.DB.prepare("UPDATE package_orders SET receipt_file_id = ?, receipt_version = receipt_version + 1, status = 'pending_review' WHERE id = ? AND buyer_chat_id = ? AND status = 'awaiting_receipt' RETURNING *").bind(photo.file_id, orderId, chatId).first();
    if (!order) return send(env, chatId, english ? "This request is not awaiting a receipt." : "این درخواست در انتظار فیش نیست.");
    try {
      await telegram(env, "sendPhoto", { chat_id: env.ADMIN_CHAT_ID, photo: photo.file_id, caption: `خرید پکیج ${order.id}\n${order.product_name}\nقیمت: ${order.price.toLocaleString('fa-IR')} تومان\nمبلغ لازم برای فعال‌سازی: ${(order.activation_amount ?? order.price).toLocaleString('fa-IR')} تومان\nشناسه خریدار: ${chatId}`, reply_markup: { inline_keyboard: [[{ text: "تأیید پرداخت و فعال‌سازی", callback_data: `package_approve:${order.id}:${order.receipt_version}` }, { text: "نیاز به پیگیری", callback_data: `package_followup:${order.id}:${order.receipt_version}` }]] } });
    } catch (error) {
      await env.DB.prepare("UPDATE package_orders SET receipt_file_id = NULL, status = 'awaiting_receipt' WHERE id = ? AND status = 'pending_review' AND receipt_version = ?").bind(orderId, order.receipt_version).run();
      throw error;
    }
    await env.DB.prepare("DELETE FROM customer_sessions WHERE chat_id = ?").bind(chatId).run();
    return send(env, chatId, english ? "Your receipt was sent for review. The package will be activated after the required payment is approved." : "فیش برای بررسی ارسال شد. پس از تأیید پرداخت لازم، پکیج فعال می‌شود.");
  }
  if (session?.step.startsWith("receipt:") && message.photo?.length) {
    const requestId = Number(session.step.slice(8));
    const photo = message.photo[message.photo.length - 1];
    const request = await env.DB.prepare("SELECT * FROM requests WHERE id = ? AND chat_id = ? AND status = 'awaiting_receipt'").bind(requestId, chatId).first();
    if (!request) return mainMenu(env, chatId);
    const claimed = await env.DB.prepare("UPDATE requests SET receipt_file_id = ?, receipt_version = receipt_version + 1, status = 'pending_review' WHERE id = ? AND chat_id = ? AND status = 'awaiting_receipt' RETURNING id, receipt_version").bind(photo.file_id, requestId, chatId).first();
    if (!claimed) return send(env, chatId, english ? "This receipt was already submitted for review." : "این فیش قبلاً برای بررسی ثبت شده است.");
    try {
      const depositText = request.deposit_amount === null ? "نامشخص؛ نیازمند هماهنگی" : `${request.deposit_amount.toLocaleString('fa-IR')} تومان`;
      await telegram(env, "sendPhoto", { chat_id: env.ADMIN_CHAT_ID, photo: photo.file_id, caption: `درخواست ${request.id}\n${request.branch_name ? `شعبه: ${request.branch_name}\n` : ""}خدمت: ${request.service_name}${request.therapist_name ? `\nماساژور پیشنهادی: ${request.therapist_name}` : ""}\nقیمت خدمت: ${request.price.toLocaleString('fa-IR')} تومان\nبیعانه مورد انتظار: ${depositText}\nزمان پیشنهادی: ${request.preferred_time}\nشناسه گفتگو: ${chatId}${request.customer_phone ? `\nشماره تماس: ${request.customer_phone}` : ""}`, reply_markup: { inline_keyboard: [[{ text: "تأیید پرداخت", callback_data: `review:approve:${request.id}:${claimed.receipt_version}` }, { text: "نیاز به پیگیری", callback_data: `review:followup:${request.id}:${claimed.receipt_version}` }]] } });
    } catch (error) {
      await env.DB.prepare("UPDATE requests SET receipt_file_id = NULL, status = 'awaiting_receipt' WHERE id = ? AND status = 'pending_review' AND receipt_version = ?").bind(requestId, claimed.receipt_version).run();
      throw error;
    }
    await env.DB.prepare("DELETE FROM customer_sessions WHERE chat_id = ?").bind(chatId).run();
    await deliverNotifications(env);
    return send(env, chatId, english ? "Your receipt was sent for review. The final appointment time will be arranged after review." : "فیش برای بررسی ارسال شد. پس از بررسی و هماهنگی، زمان نهایی اعلام می‌شود.", english ? [["Services & appointments"], ["My requests"]] : [["خدمات و درخواست نوبت"], ["درخواست‌های من"]]);
  }
  return send(env, chatId, session?.step.startsWith("receipt:") ? (english ? "Send a photo of your receipt or choose Cancel." : "لطفاً عکس فیش را ارسال کنید یا انصراف را بزنید.") : (english ? "Send /start to begin." : "برای شروع /start را بزنید."));
}

async function receiveCallback(env, callback) {
  if (!callback.message || callback.message.chat.type !== "private" || callback.from?.is_bot) return;
  const chatId = String(callback.message.chat.id);
  if (String(callback.from.id) !== chatId) return;
  if (callback.data === "language:fa" || callback.data === "language:en") {
    const language = callback.data.slice(9);
    await env.DB.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(`customer_language:${chatId}`, language).run();
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    const session = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (session) return send(env, chatId, language === "en" ? "Language saved. Some sections are still in Persian. Your current process remains open; /start returns to the menu." : "زبان ذخیره شد. فرایند فعلی باز است؛ برای بازگشت به منو /start را بزنید.");
    if (language === "en") await send(env, chatId, "Language saved. Some sections are still in Persian.");
    return mainMenu(env, chatId);
  }
  const english = await customerLanguage(env, chatId) === "en";
  const myPackageSessions = /^my_package_sessions:(\d{1,15})$/.exec(callback.data || "");
  if (myPackageSessions) {
    const member = await env.DB.prepare("SELECT id, session_limit FROM package_members WHERE package_id = ? AND chat_id = ? AND active = 1").bind(Number(myPackageSessions[1]), chatId).first();
    if (!member) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This package is unavailable to your account." : "این پکیج برای حساب شما در دسترس نیست." });
    const rows = await env.DB.prepare("SELECT created_at, voided_at, service_name, therapist_name, location FROM package_redemptions WHERE package_id = ? AND member_id = ? ORDER BY id DESC LIMIT 10").bind(Number(myPackageSessions[1]), member.id).all();
    const used = await env.DB.prepare("SELECT COUNT(*) AS count FROM package_redemptions WHERE package_id = ? AND member_id = ? AND voided_at IS NULL").bind(Number(myPackageSessions[1]), member.id).first();
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    const timeZone = await businessTimeZone(env);
    const entries = rows.results.map((row) => `${new Date(row.created_at * 1000).toLocaleString(english ? 'en-US' : 'fa-IR', { timeZone })} (${timeZone}) — ${row.voided_at ? (english ? 'reversed' : 'اصلاح‌شده') : (english ? 'recorded' : 'ثبت‌شده')}${row.service_name ? ` — ${row.service_name}` : ''}${row.therapist_name ? ` — ${row.therapist_name}` : ''}`);
    const limit = member.session_limit === null ? (english ? 'No individual limit' : 'بدون سقف فردی') : (english ? `Individual limit: ${member.session_limit}` : `سقف فردی: ${member.session_limit.toLocaleString('fa-IR')}`);
    return send(env, chatId, `${english ? `Your recorded sessions: ${used.count}` : `جلسات ثبت‌شده شما: ${used.count.toLocaleString('fa-IR')}`}\n${limit}\n\n${entries.length ? entries.join('\n') : (english ? 'No sessions are recorded for you.' : 'جلسه‌ای برای شما ثبت نشده است.')}`);
  }
  const quoteReview = /^review_quote:(\d{1,15})$/.exec(callback.data || "");
  if (quoteReview) {
    const quote = await env.DB.prepare("SELECT id, service_name, base_price, travel_cost, price, deposit_amount, quote_version FROM requests WHERE id = ? AND chat_id = ? AND status = 'quote_offered' AND location = 'home'").bind(Number(quoteReview[1]), chatId).first();
    if (!quote) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This quote is no longer available. Refresh your requests." : "این مبلغ دیگر در دسترس نیست؛ فهرست درخواست‌ها را تازه کنید." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? `Request ${quote.id} — ${quote.service_name}\nBase price: ${quote.base_price.toLocaleString('en-US')} tomans\nTravel cost: ${quote.travel_cost.toLocaleString('en-US')} tomans\nTotal: ${quote.price.toLocaleString('en-US')} tomans\n${quote.deposit_amount === null ? 'The payment amount will be agreed with the business.' : `Deposit: ${quote.deposit_amount.toLocaleString('en-US')} tomans`}\nConfirm the amount if you agree.` : `درخواست ${quote.id} — ${quote.service_name}\nقیمت پایه: ${quote.base_price.toLocaleString('fa-IR')} تومان\nهزینه رفت‌وآمد: ${quote.travel_cost.toLocaleString('fa-IR')} تومان\nمبلغ کل: ${quote.price.toLocaleString('fa-IR')} تومان\n${quote.deposit_amount === null ? 'مبلغ پرداخت با هماهنگی تعیین می‌شود.' : `بیعانه: ${quote.deposit_amount.toLocaleString('fa-IR')} تومان`}\nدر صورت موافقت، مبلغ را تأیید کنید.`, reply_markup: { inline_keyboard: [[{ text: english ? "Confirm amount" : "تأیید مبلغ", callback_data: `accept_quote:${quote.id}:${quote.quote_version}` }]] } });
  }
  const quoteAcceptance = /^accept_quote:(\d{1,15}):(\d{1,15})$/.exec(callback.data || "");
  if (quoteAcceptance) {
    const accepted = await env.DB.prepare("UPDATE requests SET status = 'awaiting_receipt', accepted_quote_version = quote_version WHERE id = ? AND chat_id = ? AND location = 'home' AND status = 'quote_offered' AND quote_version = ? RETURNING id").bind(Number(quoteAcceptance[1]), chatId, Number(quoteAcceptance[2])).first();
    if (!accepted) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "The amount changed or was already accepted. Refresh your requests." : "مبلغ تغییر کرده یا قبلاً تأیید شده است؛ فهرست درخواست‌ها را تازه کنید." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Amount confirmed. Use the button to view payment details and send a receipt." : "مبلغ تأیید شد. برای دیدن اطلاعات پرداخت و ارسال فیش، دکمه زیر را بزنید.", reply_markup: { inline_keyboard: [[{ text: english ? "Payment details and receipt" : "اطلاعات پرداخت و ارسال فیش", callback_data: `resume_request:${accepted.id}` }]] } });
  }
  if (callback.data === "my_policies") {
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return showMyPolicies(env, chatId);
  }
  const acceptedPolicy = /^accepted_rules:(service|package|gift):(\d+)$/.exec(callback.data || "");
  if (acceptedPolicy) {
    const table = { service: "requests", package: "package_orders", gift: "gift_orders" }[acceptedPolicy[1]];
    const owner = acceptedPolicy[1] === "service" ? "chat_id" : "buyer_chat_id";
    const policy = await env.DB.prepare(`SELECT rules_text, rules_language, rules_accepted_at FROM ${table} WHERE id = ? AND ${owner} = ? AND rules_accepted_at IS NOT NULL`).bind(Number(acceptedPolicy[2]), chatId).first();
    if (!policy?.rules_text) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "No accepted policies are available for this order." : "قوانین پذیرفته‌شده برای این سفارش موجود نیست." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? `Accepted policies for order ${acceptedPolicy[2]}${policy.rules_language === 'fa' ? ' (Persian)' : ''}:\n\n${policy.rules_text}` : `قوانین پذیرفته‌شده برای سفارش شماره ${acceptedPolicy[2]}${policy.rules_language === "en" ? " (انگلیسی)" : ""}:\n\n${policy.rules_text}`);
  }
  const viewRules = /^view_rules:(service|package|gift):(\d+)$/.exec(callback.data || "");
  if (viewRules) {
    const current = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    const step = { service: "confirm", package: "package_draft", gift: "gift_draft" }[viewRules[1]];
    if (current?.step !== `${step}:${viewRules[2]}`) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This draft is no longer active." : "این پیش‌نویس دیگر فعال نیست." });
    const table = { service: "requests", package: "package_orders", gift: "gift_orders" }[viewRules[1]];
    const owner = viewRules[1] === "service" ? "chat_id" : "buyer_chat_id";
    const rules = await env.DB.prepare(`SELECT rules_text AS value, rules_language FROM ${table} WHERE id = ? AND ${owner} = ? AND status = 'draft'`).bind(Number(viewRules[2]), chatId).first();
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, rules?.value ? `${english && rules.rules_language === 'fa' ? 'Policies are available in Persian:\n\n' : !english && rules.rules_language === 'en' ? 'متن قوانین به انگلیسی است:\n\n' : ''}${rules.value}` : (english ? "Policies have not been configured; contact support for information." : "قوانین هنوز ثبت نشده‌اند؛ برای اطلاعات با پشتیبانی تماس بگیرید."));
  }
  const editTime = /^edit_time:(\d+)$/.exec(callback.data || "");
  if (editTime) {
    const id = Number(editTime[1]);
    const draft = await env.DB.prepare("UPDATE requests SET status = 'cancelled' WHERE id = ? AND chat_id = ? AND status = 'draft' AND service_id IS NOT NULL AND EXISTS (SELECT 1 FROM customer_sessions WHERE chat_id = ? AND step = ?) RETURNING service_id, branch_id, therapist_id, location").bind(id, chatId, chatId, `confirm:${id}`).first();
    if (!draft?.service_id) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This draft can no longer be edited." : "این پیش‌نویس دیگر قابل ویرایش نیست." });
    await env.DB.prepare("UPDATE customer_sessions SET step = ?, service_id = ?, branch_id = ?, therapist_id = ?, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ? AND step = ?").bind(draft.location === 'home' ? 'time_home' : 'time', draft.service_id, draft.branch_id, draft.therapist_id, chatId, `confirm:${id}`).run();
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? "Write a new preferred time. The final time will be arranged with the business." : "زمان پیشنهادی تازه را بنویسید. زمان نهایی پس از هماهنگی مشخص می‌شود.", english ? [["Back"], ["Cancel"]] : [["بازگشت"], ["انصراف"]]);
  }
  const invite = /^pkg_invite:(\d+)$/.exec(callback.data || "");
  if (invite) {
    const token = crypto.randomUUID().replaceAll("-", "");
    const hash = await invitationHash(token);
    const now = Math.floor(Date.now() / 1000);
    let created;
    try {
      created = await env.DB.prepare("INSERT INTO package_invitations (member_id, token_hash, created_at, expires_at) SELECT m.id, ?, ?, MIN(p.expires_at, ?) FROM package_members m JOIN purchased_packages p ON p.id = m.package_id WHERE m.id = ? AND m.active = 1 AND m.chat_id IS NULL AND p.buyer_chat_id = ? AND p.status = 'active' AND p.expires_at > ? ON CONFLICT(member_id) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, expires_at = excluded.expires_at WHERE package_invitations.claimed_at IS NULL RETURNING member_id").bind(hash, now, now + 86400, Number(invite[1]), chatId, now).first();
    } catch { created = null; }
    if (!created) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This member cannot be invited." : "عضو برای دعوت در دسترس نیست." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Invitation ready." : "دعوت آماده شد." });
    let link = "";
    try {
      const bot = await telegram(env, "getMe", {});
      if (typeof bot?.username === "string" && /^[a-zA-Z0-9_]{5,32}$/.test(bot.username)) link = `https://t.me/${bot.username}?start=join_${token}\n\n`;
    } catch {}
    return send(env, chatId, english ? `Send this invitation only to the intended member:\n\n${link}If the link does not open, the member can send this command to this bot:\n/start join_${token}\n\nThe invitation is single-use and valid for at most 24 hours. Creating a new invitation invalidates the previous one for this member.` : `این دعوت را فقط برای عضو مورد نظر بفرستید:\n\n${link}اگر پیوند باز نشد، عضو می‌تواند این دستور را در گفت‌وگوی همین ربات ارسال کند:\n/start join_${token}\n\nدعوت یک‌بار مصرف است و حداکثر ۲۴ ساعت اعتبار دارد. ساخت دعوت جدید، دعوت قبلی این عضو را باطل می‌کند.`);
  }
  const resubmit = /^resubmit_request:(\d+)$/.exec(callback.data || "");
  if (resubmit) {
    const current = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (current && (current.step.startsWith("confirm:") || current.step.startsWith("phone:") || current.step.startsWith("package_draft:") || current.step.startsWith("gift_draft:"))) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Complete or cancel the current request first." : "ابتدا درخواست فعلی را تکمیل یا لغو کنید." });
    const request = await env.DB.prepare("UPDATE requests SET status = 'awaiting_receipt' WHERE id = ? AND chat_id = ? AND status = 'needs_followup' RETURNING id").bind(Number(resubmit[1]), chatId).first();
    if (!request) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Request requiring follow-up not found." : "درخواست نیازمند پیگیری پیدا نشد." });
    await setStep(env, chatId, `receipt:${request.id}`);
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? "Please send a new receipt photo. Contact support if needed." : "لطفاً عکس فیش جدید را ارسال کنید. در صورت نیاز با پشتیبانی هماهنگ کنید.", english ? [["Cancel"]] : [["انصراف"]]);
  }
  const resume = /^resume_(request|package|gift):(\d+)$/.exec(callback.data || "");
  if (resume) {
    const queries = {
      request: "SELECT id, deposit_amount AS amount, branch_payment AS payment FROM requests WHERE id = ? AND chat_id = ? AND status = 'awaiting_receipt'",
      package: "SELECT id, COALESCE(activation_amount, price) AS amount, payment_instructions AS payment FROM package_orders WHERE id = ? AND buyer_chat_id = ? AND status = 'awaiting_receipt'",
      gift: "SELECT id, COALESCE(activation_amount, price) AS amount, payment_instructions AS payment FROM gift_orders WHERE id = ? AND buyer_chat_id = ? AND status = 'awaiting_receipt'",
    };
    const order = await env.DB.prepare(queries[resume[1]]).bind(Number(resume[2]), chatId).first();
    if (!order) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Request awaiting a receipt not found." : "درخواست در انتظار فیش پیدا نشد." });
    const current = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (current && (current.step.startsWith("confirm:") || current.step.startsWith("phone:") || current.step.startsWith("package_draft:") || current.step.startsWith("gift_draft:"))) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Complete or cancel the current request first." : "ابتدا درخواست فعلی را تکمیل یا لغو کنید." });
    const step = { request: "receipt", package: "package_receipt", gift: "gift_receipt" }[resume[1]];
    await setStep(env, chatId, `${step}:${order.id}`);
    const payment = order.payment || (await env.DB.prepare("SELECT value FROM settings WHERE key = 'payment'").first())?.value;
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? `${order.amount === null ? "The amount will be agreed with the business." : `Amount due: ${order.amount.toLocaleString('en-US')} tomans.`}\n${payment ? `Payment details:\n${payment}` : "Contact support for payment details."}\nAfter payment, send a photo of the receipt.` : `${order.amount === null ? "مبلغ با هماهنگی تعیین می‌شود." : `مبلغ لازم: ${order.amount.toLocaleString('fa-IR')} تومان.`}\n${payment ? `اطلاعات پرداخت:\n${payment}` : "برای اطلاعات پرداخت با پشتیبانی تماس بگیرید."}\nپس از پرداخت عکس فیش را ارسال کنید.`, english ? [["Cancel"]] : [["انصراف"]]);
  }
  const purchaseFollowup = /^(gift|package)_followup:(\d+):(\d+)$/.exec(callback.data || "");
  if (purchaseFollowup && chatId === String(env.ADMIN_CHAT_ID)) {
    const table = purchaseFollowup[1] === "gift" ? "gift_orders" : "package_orders";
    const order = await env.DB.prepare(`UPDATE ${table} SET status = 'awaiting_receipt' WHERE id = ? AND status = 'pending_review' AND receipt_version = ? RETURNING id`).bind(Number(purchaseFollowup[2]), Number(purchaseFollowup[3])).first();
    if (!order) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This request was already reviewed or is unavailable." : "این درخواست قبلاً بررسی شده یا موجود نیست." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Follow-up requested." : "درخواست پیگیری ثبت شد." });
    return deliverNotifications(env);
  }
  const giftApproval = /^gift_approve:(\d+):(\d+)$/.exec(callback.data || "");
  if (giftApproval && chatId === String(env.ADMIN_CHAT_ID)) {
    const order = await env.DB.prepare("UPDATE gift_orders SET status = 'approved', approved_at = unixepoch() WHERE id = ? AND status = 'pending_review' AND receipt_version = ? RETURNING buyer_chat_id, validity_start").bind(Number(giftApproval[1]), Number(giftApproval[2])).first();
    if (!order) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This request was already reviewed or is unavailable." : "این درخواست قبلاً بررسی شده یا موجود نیست." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Payment approved." : "پرداخت تأیید شد." });
    return deliverNotifications(env);
  }
  const giftClaim = /^gift_claim:(\d+)$/.exec(callback.data || "");
  if (giftClaim) {
    if (!env.GIFT_CODE_SECRET || env.GIFT_CODE_SECRET.length < 32) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "The card cannot currently be claimed; contact support." : "کارت فعلاً قابل دریافت نیست؛ با پشتیبانی تماس بگیرید." });
    const card = await claimGiftOrder(env.DB, Number(giftClaim[1]), chatId, env.GIFT_CODE_SECRET);
    if (!card) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This card is not available to this account." : "کارت برای این حساب در دسترس نیست." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? `Gift card code:\n${card.code}\nAllowed location: ${card.locationPolicy === 'center' ? 'center' : card.locationPolicy === 'home' ? 'customer location' : 'center or customer location'}${card.locationPolicy !== 'center' ? '\nTravel cost is arranged separately.' : ''}\n\nSend this code and these conditions to the recipient. Anyone with the code can use the card.` : `کد کارت هدیه:\n${card.code}\nمحل مجاز: ${card.locationPolicy === 'center' ? 'مرکز' : card.locationPolicy === 'home' ? 'محل مشتری' : 'مرکز یا محل مشتری'}${card.locationPolicy !== 'center' ? '\nهزینه رفت‌وآمد جداگانه هماهنگ می‌شود.' : ''}\n\nاین کد و شرایط را برای دریافت‌کننده بفرستید. هر کس کد را داشته باشد می‌تواند از کارت استفاده کند.`);
  }
  const giftSelection = /^gift:(\d+)$/.exec(callback.data || "");
  if (giftSelection) {
    const session = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (session?.step !== "gift_select") return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید." });
    const product = await env.DB.prepare("SELECT * FROM gift_products WHERE id = ? AND active = 1").bind(Number(giftSelection[1])).first();
    if (!product) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This card is unavailable." : "این کارت در دسترس نیست." });
    const activationAmount = Math.ceil(product.price * product.activation_percent / 100);
    const order = await env.DB.prepare(`INSERT INTO gift_orders (buyer_chat_id, service_name, price, validity_days, activation_amount, validity_start, location_policy, rules_text, rules_language) VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_en' : 'rules_fa'}'), ''), NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_fa' : 'rules_en'}'), '')), CASE WHEN NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_en' : 'rules_fa'}'), '') IS NOT NULL THEN '${english ? 'en' : 'fa'}' WHEN NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_fa' : 'rules_en'}'), '') IS NOT NULL THEN '${english ? 'fa' : 'en'}' ELSE NULL END) RETURNING id, rules_text`).bind(chatId, product.service_name, product.price, product.validity_days, activationAmount, product.validity_start, product.location_policy).first();
    await setStep(env, chatId, `gift_draft:${order.id}`);
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    if (english) return telegram(env, "sendMessage", { chat_id: chatId, text: `Gift card: ${product.service_name}\nPrice: ${product.price.toLocaleString('en-US')} tomans\nPayment required for activation: ${activationAmount.toLocaleString('en-US')} tomans\nAllowed location: ${product.location_policy === 'center' ? 'center' : product.location_policy === 'home' ? 'customer location' : 'center or customer location'}${product.location_policy !== 'center' ? '\nTravel cost is arranged separately.' : ''}\nValidity: ${product.validity_days} days from ${product.validity_start === 'approval' ? 'payment approval' : 'claiming the code'}.`, reply_markup: { inline_keyboard: [[{ text: order.rules_text ? "Confirm and accept policies" : "Confirm and continue", callback_data: `gift_confirm:${order.id}` }], [{ text: "Policies", callback_data: `view_rules:gift:${order.id}` }]] } });
    return telegram(env, "sendMessage", { chat_id: chatId, text: `کارت هدیه: ${product.service_name}\nقیمت: ${product.price.toLocaleString('fa-IR')} تومان\nپرداخت لازم برای فعال‌سازی: ${activationAmount.toLocaleString('fa-IR')} تومان\nمحل مجاز: ${product.location_policy === 'center' ? 'مرکز' : product.location_policy === 'home' ? 'محل مشتری' : 'مرکز یا محل مشتری'}${product.location_policy !== 'center' ? '\nهزینه رفت‌وآمد جداگانه هماهنگ می‌شود.' : ''}\nاعتبار: ${product.validity_days} روز از ${product.validity_start === 'approval' ? 'تأیید پرداخت' : 'دریافت کد'}.`, reply_markup: { inline_keyboard: [[{ text: order.rules_text ? "تأیید و پذیرش قوانین" : "تأیید و ادامه", callback_data: `gift_confirm:${order.id}` }], [{ text: english ? "Policies" : "قوانین", callback_data: `view_rules:gift:${order.id}` }]] } });
  }
  const giftConfirmation = /^gift_confirm:(\d+)$/.exec(callback.data || "");
  if (giftConfirmation) {
    const session = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (session?.step !== `gift_draft:${giftConfirmation[1]}`) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید." });
    const payment = await env.DB.prepare("SELECT value FROM settings WHERE key = 'payment'").first();
    const order = await env.DB.prepare("UPDATE gift_orders SET status = 'awaiting_receipt', payment_instructions = ?, rules_accepted_at = CASE WHEN rules_text IS NOT NULL THEN unixepoch() ELSE NULL END WHERE id = ? AND buyer_chat_id = ? AND status = 'draft' RETURNING id, price, activation_amount").bind(payment?.value || null, Number(giftConfirmation[1]), chatId).first();
    if (!order) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This request can no longer be confirmed." : "این درخواست دیگر قابل تأیید نیست." });
    await setStep(env, chatId, `gift_receipt:${order.id}`);
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? `Gift card order submitted. Payment required for activation: ${(order.activation_amount ?? order.price).toLocaleString('en-US')} tomans.\n${payment ? `Payment details:\n${payment.value}` : "Contact support for payment details."}\nAfter payment, send a photo of the receipt.` : `درخواست کارت ثبت شد. پرداخت لازم برای فعال‌سازی: ${(order.activation_amount ?? order.price).toLocaleString('fa-IR')} تومان.\n${payment ? `اطلاعات پرداخت:\n${payment.value}` : "برای اطلاعات پرداخت با پشتیبانی هماهنگ کنید."}\nپس از پرداخت عکس فیش را ارسال کنید.`, english ? [["Cancel"]] : [["انصراف"]]);
  }
  const packageApproval = /^package_approve:(\d+):(\d+)$/.exec(callback.data || "");
  if (packageApproval && chatId === String(env.ADMIN_CHAT_ID)) {
    const order = await env.DB.prepare("UPDATE package_orders SET status = 'approved' WHERE id = ? AND status = 'pending_review' AND receipt_version = ? RETURNING buyer_chat_id, product_name").bind(Number(packageApproval[1]), Number(packageApproval[2])).first();
    if (!order) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This request was already reviewed or is unavailable." : "درخواست قبلاً بررسی شده یا موجود نیست." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Package activated." : "پکیج فعال شد." });
    return deliverNotifications(env);
  }
  const packageSelection = /^package:(\d+)$/.exec(callback.data || "");
  if (packageSelection) {
    const session = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (session?.step !== "package_select") return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید." });
    const product = await env.DB.prepare(`SELECT p.* FROM package_products p WHERE p.id = ? AND p.active = 1 AND ${availablePackage}`).bind(Number(packageSelection[1])).first();
    if (!product) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This package is unavailable." : "این پکیج موجود نیست." });
    const allowedBranches = product.branch_ids ? await env.DB.prepare("SELECT name, active FROM branches WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id").bind(product.branch_ids).all() : null;
    if (allowedBranches && !allowedBranches.results.some((branch) => branch.active)) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "No active branch is available for this package." : "شعبه فعالی برای این پکیج وجود ندارد." });
    const activationAmount = Math.ceil(product.price * product.activation_percent / 100);
    const order = await env.DB.prepare(`INSERT INTO package_orders (buyer_chat_id, product_name, session_count, price, validity_days, max_members, activation_amount, branch_ids, therapist_ids, service_ids, location_policy, rules_text, rules_language) SELECT ?, p.name, p.session_count, p.price, p.validity_days, p.max_members, ?, p.branch_ids, p.therapist_ids, p.service_ids, p.location_policy, COALESCE(NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_en' : 'rules_fa'}'), ''), NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_fa' : 'rules_en'}'), '')), CASE WHEN NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_en' : 'rules_fa'}'), '') IS NOT NULL THEN '${english ? 'en' : 'fa'}' WHEN NULLIF((SELECT value FROM settings WHERE key = '${english ? 'rules_fa' : 'rules_en'}'), '') IS NOT NULL THEN '${english ? 'fa' : 'en'}' ELSE NULL END FROM package_products p WHERE p.id = ? AND p.active = 1 AND p.version = ? AND ${availablePackage} RETURNING id, rules_text`).bind(chatId, activationAmount, product.id, product.version).first();
    if (!order) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "The package or its conditions changed; select it again." : "پکیج یا شرایط آن تغییر کرده است؛ دوباره انتخاب کنید." });
    const allowedTherapists = product.therapist_ids ? await env.DB.prepare("SELECT name FROM therapists WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id").bind(product.therapist_ids).all() : null;
    const allowedServices = product.service_ids ? await env.DB.prepare("SELECT name FROM services WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id").bind(product.service_ids).all() : null;
    await setStep(env, chatId, `package_draft:${order.id}`);
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    if (english) return telegram(env, "sendMessage", { chat_id: chatId, text: `Review package:\n${product.name}\n${product.session_count} sessions\nPrice: ${product.price.toLocaleString('en-US')} tomans\nPayment required for activation: ${activationAmount.toLocaleString('en-US')} tomans\nValidity: ${product.validity_days} days from payment approval\nMaximum members: ${product.max_members}\nAllowed branches: ${allowedBranches ? allowedBranches.results.map((branch) => branch.name + (branch.active ? '' : ' (inactive)')).join(', ') : 'all branches'}\nAllowed therapists: ${allowedTherapists ? allowedTherapists.results.map((item) => item.name).join(', ') : 'by arrangement'}\nAllowed location: ${product.location_policy === 'center' ? 'center' : product.location_policy === 'home' ? 'customer location' : 'center or customer location'}${product.location_policy !== 'center' ? '\nTravel cost is arranged separately.' : ''}\nAllowed services: ${allowedServices ? allowedServices.results.map((item) => item.name).join(', ') : 'by arrangement'}`, reply_markup: { inline_keyboard: [[{ text: order.rules_text ? "Confirm and accept policies" : "Confirm and continue", callback_data: `package_confirm:${order.id}` }], [{ text: "Policies", callback_data: `view_rules:package:${order.id}` }]] } });
    return telegram(env, "sendMessage", { chat_id: chatId, text: `بررسی پکیج:\n${product.name}\n${product.session_count} جلسه\nقیمت: ${product.price.toLocaleString('fa-IR')} تومان\nپرداخت لازم برای فعال‌سازی: ${activationAmount.toLocaleString('fa-IR')} تومان\nاعتبار: ${product.validity_days} روز از تأیید پرداخت\nحداکثر اعضا: ${product.max_members}\nشعبه‌های مجاز: ${allowedBranches ? allowedBranches.results.map((branch) => branch.name + (branch.active ? '' : ' (غیرفعال)')).join('، ') : 'همه شعبه‌ها'}\nماساژورهای مجاز: ${allowedTherapists ? allowedTherapists.results.map((item) => item.name).join('، ') : 'با هماهنگی'}\nمحل مجاز: ${product.location_policy === 'center' ? 'مرکز' : product.location_policy === 'home' ? 'محل مشتری' : 'مرکز یا محل مشتری'}${product.location_policy !== 'center' ? '\nهزینه رفت‌وآمد جداگانه هماهنگ می‌شود.' : ''}\nخدمات مجاز: ${allowedServices ? allowedServices.results.map((item) => item.name).join('، ') : 'با هماهنگی'}`, reply_markup: { inline_keyboard: [[{ text: order.rules_text ? "تأیید و پذیرش قوانین" : "تأیید و ادامه", callback_data: `package_confirm:${order.id}` }], [{ text: english ? "Policies" : "قوانین", callback_data: `view_rules:package:${order.id}` }]] } });
  }
  const packageConfirmation = /^package_confirm:(\d+)$/.exec(callback.data || "");
  if (packageConfirmation) {
    const session = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (session?.step !== `package_draft:${packageConfirmation[1]}`) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید." });
    const payment = await env.DB.prepare("SELECT value FROM settings WHERE key = 'payment'").first();
    const order = await env.DB.prepare(`UPDATE package_orders AS p SET status = 'awaiting_receipt', payment_instructions = ?, rules_accepted_at = CASE WHEN rules_text IS NOT NULL THEN unixepoch() ELSE NULL END WHERE id = ? AND buyer_chat_id = ? AND status = 'draft' AND ${availablePackage} RETURNING id, price, activation_amount`).bind(payment?.value || null, Number(packageConfirmation[1]), chatId).first();
    if (!order) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This request can no longer be confirmed." : "این درخواست دیگر قابل تأیید نیست." });
    await setStep(env, chatId, `package_receipt:${order.id}`);
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? `Package order submitted. Payment required for activation: ${(order.activation_amount ?? order.price).toLocaleString('en-US')} tomans.\n${payment ? `Payment details:\n${payment.value}` : "Contact support for payment details."}\nAfter payment, send a photo of the receipt.` : `درخواست ثبت شد. پرداخت لازم برای فعال‌سازی: ${(order.activation_amount ?? order.price).toLocaleString('fa-IR')} تومان.\n${payment ? `اطلاعات پرداخت:\n${payment.value}` : "برای دریافت اطلاعات پرداخت با پشتیبانی هماهنگ کنید."}\nپس از پرداخت عکس فیش را ارسال کنید.`, english ? [["Cancel"]] : [["انصراف"]]);
  }
  const schedule = /^schedule:(\d+)$/.exec(callback.data || "");
  if (schedule && chatId === String(env.ADMIN_CHAT_ID)) {
    const booking = await env.DB.prepare("SELECT id FROM requests WHERE id = ? AND status = 'payment_approved'").bind(Number(schedule[1])).first();
    if (!booking) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This request is not ready to be scheduled." : "این درخواست آماده ثبت زمان نیست." });
    await setStep(env, chatId, `schedule:${booking.id}`);
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? "Enter the time agreed with the customer." : "زمانی را که با مشتری هماهنگ کرده‌اید بنویسید.", english ? [["Back"]] : [["بازگشت"]]);
  }
  const confirmation = /^confirm:(\d+)$/.exec(callback.data || "");
  if (confirmation) {
    const session = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (session?.step !== callback.data) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This request can no longer be confirmed." : "این درخواست دیگر قابل تأیید نیست." });
    const payment = await env.DB.prepare("SELECT value FROM settings WHERE key = 'payment'").first();
    const request = await env.DB.prepare("UPDATE requests SET status = CASE WHEN location = 'home' THEN 'awaiting_quote' ELSE 'awaiting_receipt' END, branch_payment = COALESCE(branch_payment, ?), rules_accepted_at = CASE WHEN rules_text IS NOT NULL THEN unixepoch() ELSE NULL END WHERE id = ? AND chat_id = ? AND status = 'draft' AND (phone_policy != 'required' OR customer_phone IS NOT NULL) RETURNING id, price, deposit_amount, branch_payment, branch_id, location").bind(payment?.value || null, Number(confirmation[1]), chatId).first();
    if (!request) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This request can no longer be confirmed." : "این درخواست دیگر قابل تأیید نیست." });
    if (request.location === 'home') {
      await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Request submitted." : "درخواست ثبت شد." });
      await send(env, chatId, english ? "Your request was submitted. A travel quote will appear under My requests for your approval. Do not pay before accepting the amount." : "درخواست ثبت شد. هزینه رفت‌وآمد پس از بررسی برای تأیید شما در بخش درخواست‌های من اعلام می‌شود. تا پیش از تأیید مبلغ پرداخت نکنید.");
      await notifyHomeRequest(env, request.id, request.branch_id);
      return mainMenu(env, chatId);
    }
    await setStep(env, chatId, `receipt:${request.id}`);
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Request submitted." : "درخواست ثبت شد." });
    return send(env, chatId, english ? `Request submitted. Service price: ${request.price.toLocaleString('en-US')} tomans. ${request.deposit_amount === null ? "The deposit will be agreed with the business." : `Deposit: ${request.deposit_amount.toLocaleString('en-US')} tomans.`} The appointment time is not yet confirmed.\n\n${request.branch_payment || payment?.value ? `Payment details:\n${request.branch_payment || payment.value}` : "Contact support for payment details."}\n\nAfter payment, send a photo of the receipt.` : `درخواست ثبت شد. مبلغ خدمت: ${request.price.toLocaleString('fa-IR')} تومان. ${request.deposit_amount === null ? "مبلغ بیعانه با هماهنگی تعیین می‌شود." : `بیعانه: ${request.deposit_amount.toLocaleString('fa-IR')} تومان.`} زمان نهایی هنوز تأیید نشده است.\n\n${request.branch_payment || payment?.value ? `اطلاعات پرداخت:\n${request.branch_payment || payment.value}` : "برای دریافت اطلاعات پرداخت با پشتیبانی هماهنگ کنید."}\n\nپس از پرداخت عکس فیش را ارسال کنید.`, english ? [["Cancel"]] : [["انصراف"]]);
  }
  const review = /^review:(approve|followup):(\d+):(\d+)$/.exec(callback.data || "");
  if (review && chatId === String(env.ADMIN_CHAT_ID)) {
    const status = review[1] === "approve" ? "payment_approved" : "needs_followup";
    const result = await env.DB.prepare("UPDATE requests SET status = ? WHERE id = ? AND status = 'pending_review' AND receipt_version = ? RETURNING chat_id").bind(status, Number(review[2]), Number(review[3])).first();
    if (!result) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "The request was already reviewed or is unavailable." : "درخواست بررسی شده یا موجود نیست." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Saved." : "ثبت شد." });
    await deliverNotifications(env);
    if (status === "payment_approved") return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "You can record the time after arranging it with the customer." : "بعد از هماهنگی با مشتری می‌توانید زمان را ثبت کنید.", reply_markup: { inline_keyboard: [[{ text: english ? "Set appointment time" : "ثبت زمان جلسه", callback_data: `schedule:${review[2]}` }]] } });
    return;
  }
  const price = /^price:(\d+)$/.exec(callback.data || "");
  if (price && chatId === String(env.ADMIN_CHAT_ID)) {
    const service = await env.DB.prepare("SELECT id FROM services WHERE id = ? AND active = 1").bind(Number(price[1])).first();
    if (!service) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Service unavailable." : "خدمت موجود نیست." });
    await setStep(env, chatId, "admin:change_price", service.id);
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? "Enter the new price in tomans." : "قیمت جدید را به تومان وارد کنید.", english ? [["Back"]] : [["بازگشت"]]);
  }
  const branchSelection = /^branch:(\d+)$/.exec(callback.data || "");
  if (branchSelection) {
    const current = await env.DB.prepare("SELECT step FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (current?.step !== "branch_select") return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید." });
    const branch = await env.DB.prepare("SELECT id FROM branches WHERE id = ? AND active = 1").bind(Number(branchSelection[1])).first();
    if (!branch) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This branch is unavailable." : "این شعبه در دسترس نیست." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return showServices(env, chatId, branch.id);
  }
  const therapistSelection = /^therapist:(\d+)$/.exec(callback.data || "");
  if (therapistSelection) {
    const current = await env.DB.prepare("SELECT step, service_id, branch_id FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (!["therapist", "therapist_home"].includes(current?.step)) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید." });
    const id = Number(therapistSelection[1]);
    if (!Number.isSafeInteger(id)) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This therapist is no longer available." : "ماساژور دیگر در دسترس نیست." });
    const therapist = id ? await env.DB.prepare("SELECT id FROM therapists WHERE id = ? AND active = 1 AND (branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(therapists.branch_ids) WHERE value = ?)) AND (service_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(therapists.service_ids) WHERE value = ?))").bind(id, current.branch_id, current.service_id).first() : null;
    if (id && !therapist) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This therapist is no longer available." : "ماساژور دیگر در دسترس نیست." });
    await env.DB.prepare("UPDATE customer_sessions SET step = ?, therapist_id = ?, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ? AND step = ?").bind(current.step === 'therapist_home' ? 'time_home' : 'time', therapist?.id ?? null, chatId, current.step).run();
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return send(env, chatId, english ? "Write your preferred time. The final time will be arranged with the business." : "زمان پیشنهادی خود را بنویسید. زمان نهایی پس از هماهنگی مشخص می‌شود.", english ? [["Back"], ["Cancel"]] : [["بازگشت"], ["انصراف"]]);
  }
  const locationSelection = /^location:(center|home)$/.exec(callback.data || "");
  if (locationSelection) {
    const current = await env.DB.prepare("SELECT step, service_id, branch_id FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
    if (current?.step !== 'location') return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید." });
    const available = await env.DB.prepare("SELECT id FROM services WHERE id = ? AND active = 1 AND ((? = 'center' AND center_enabled = 1) OR (? = 'home' AND home_price IS NOT NULL)) AND (branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(services.branch_ids) WHERE value = ?))").bind(current.service_id, locationSelection[1], locationSelection[1], current.branch_id).first();
    if (!available) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This option is no longer available." : "این گزینه دیگر در دسترس نیست." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return continueService(env, chatId, current.service_id, current.branch_id, locationSelection[1] === 'home', 'location');
  }
  const match = /^service:(\d+)$/.exec(callback.data || "");
  const session = await env.DB.prepare("SELECT step, branch_id FROM customer_sessions WHERE chat_id = ?").bind(chatId).first();
  if (!match || session?.step !== "service") return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید." });
  const service = await env.DB.prepare("SELECT id, price, home_price, center_enabled FROM services WHERE id = ? AND active = 1 AND (center_enabled = 1 OR home_price IS NOT NULL) AND (branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(services.branch_ids) WHERE value = ?))").bind(Number(match[1]), session.branch_id).first();
  if (!service) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "This service is unavailable." : "این خدمت در دسترس نیست." });
  if (!service.center_enabled && service.home_price !== null) {
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return continueService(env, chatId, service.id, session.branch_id, true, 'service');
  }
  if (service.home_price !== null) {
    const updated = await env.DB.prepare("UPDATE customer_sessions SET step = 'location', service_id = ?, therapist_id = NULL, updated_at = CURRENT_TIMESTAMP WHERE chat_id = ? AND step = 'service' RETURNING chat_id").bind(service.id, chatId).first();
    if (!updated) return telegram(env, "answerCallbackQuery", { callback_query_id: callback.id, text: english ? "Please start again from the menu." : "لطفاً دوباره از منو شروع کنید." });
    await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
    return telegram(env, "sendMessage", { chat_id: chatId, text: english ? "Choose a location. Travel cost is quoted separately." : "محل ارائه خدمت را انتخاب کنید. هزینه رفت‌وآمد جداگانه اعلام می‌شود.", reply_markup: { inline_keyboard: [[{ text: english ? `Center — ${service.price.toLocaleString('en-US')} tomans` : `مرکز — ${service.price.toLocaleString('fa-IR')} تومان`, callback_data: 'location:center' }], [{ text: english ? `Customer location — base ${service.home_price.toLocaleString('en-US')} tomans` : `محل مشتری — پایه ${service.home_price.toLocaleString('fa-IR')} تومان`, callback_data: 'location:home' }]] } });
  }
  await telegram(env, "answerCallbackQuery", { callback_query_id: callback.id });
  return continueService(env, chatId, service.id, session.branch_id, false, 'service');
}

export default {
  async scheduled(controller, env, context) {
    if (env.BOT_TOKEN && env.DB) context.waitUntil(deliverNotifications(env));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/health" && request.method === "GET") return respond("ok");
    if (url.pathname === "/api/admin/therapists") return handleTherapists(request, env);
    if (url.pathname === "/api/admin/package-therapists") return handlePackageTherapists(request, env);
    if (url.pathname === "/api/admin/package-services") return handlePackageTherapists(request, env, true);
    if (["/api/admin/package-locations", "/api/admin/gift-locations"].includes(url.pathname)) {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      const gift = url.pathname === "/api/admin/gift-locations", table = gift ? "gift_products" : "package_products", name = gift ? "service_name" : "name";
      if (request.method === "GET") {
        const products = await env.DB.prepare(`SELECT id, ${name} AS name, location_policy FROM ${table} WHERE active = 1 ORDER BY id`).all();
        return Response.json({ products: products.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "PUT") return respond("Method not allowed", 405);
      let payload;
      try { const body = await request.text(); if (body.length > 4096) return respond("Payload too large", 413); payload = JSON.parse(body); } catch { return respond("Invalid request", 400); }
      if (!Number.isSafeInteger(payload?.id) || payload.id < 1 || !["all", "center", "home"].includes(payload.location_policy)) return respond("Invalid request", 400);
      const product = await env.DB.prepare(`UPDATE ${table} SET location_policy = ? WHERE id = ? AND active = 1 RETURNING id`).bind(payload.location_policy, payload.id).first();
      if (!product) return respond("Not found", 404);
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    if (["/api/admin/therapist-assignments", "/api/branch/therapist-assignments"].includes(url.pathname)) {
      const response = await handleTherapistAssignments(request, env, url.pathname.startsWith("/api/branch/"));
      if (response.ok && request.method === "POST") await deliverNotifications(env);
      return response;
    }
    if (url.pathname === "/api/branding" && request.method === "GET") {
      if (!env.DB) return respond("Service unavailable", 503);
      const entries = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('brand_name', 'logo_url', 'brand_color')").all();
      const settings = Object.fromEntries(entries.results.map(({ key, value }) => [key, value]));
      let logoUrl = null;
      try { if (settings.logo_url && new URL(settings.logo_url).protocol === "https:") logoUrl = settings.logo_url; } catch {}
      const textColor = brandTextColor(settings.brand_color || "");
      return Response.json({ name: settings.brand_name || "", logo_url: logoUrl, color: textColor ? settings.brand_color : null, text_color: textColor }, { headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });
    }
    if (url.pathname === "/app" && request.method === "GET") return new Response(dashboardHtml, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org; style-src 'unsafe-inline'; img-src 'self' https:; frame-ancestors https://web.telegram.org https://*.telegram.org" } });
    if (url.pathname === "/branch-app" && request.method === "GET") return new Response(branchDashboardHtml, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org; style-src 'unsafe-inline'; img-src 'self' https:; frame-ancestors https://web.telegram.org https://*.telegram.org" } });
    if (url.pathname === "/customer-app" && request.method === "GET") return new Response(customerDashboardHtml, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org; style-src 'unsafe-inline'; img-src 'self' https:; frame-ancestors https://web.telegram.org https://*.telegram.org" } });
    if (["/api/admin/travel-quotes", "/api/branch/travel-quotes"].includes(url.pathname)) {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user) return respond("Unauthorized", 401);
      const actor = String(user.id), owner = url.pathname === "/api/admin/travel-quotes";
      if (owner && actor !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (!owner && !await env.DB.prepare("SELECT 1 AS allowed FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.chat_id = ? AND b.active = 1 LIMIT 1").bind(actor).first()) return respond("Unauthorized", 401);
      const scope = owner ? "1 = 1" : "EXISTS (SELECT 1 FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.chat_id = ? AND s.branch_id = requests.branch_id AND b.active = 1)";
      if (request.method !== "POST") return respond("Method not allowed", 405);
      let payload;
      try { const body = await request.text(); if (body.length > 4096) return respond("Payload too large", 413); payload = JSON.parse(body); } catch { return respond("Invalid request", 400); }
      if (payload?.confirmed !== true || !Number.isSafeInteger(payload.request_id) || payload.request_id < 1 || !Number.isSafeInteger(payload.quote_version) || payload.quote_version < 0 || !Number.isSafeInteger(payload.travel_cost) || payload.travel_cost < 0 || payload.travel_cost > 1000000000000) return respond("Invalid request", 400);
      try {
        const values = [payload.quote_version, payload.travel_cost, actor, payload.request_id, payload.quote_version];
        if (!owner) values.push(actor);
        const quote = await env.DB.prepare(`INSERT INTO travel_quotes (request_id, previous_version, travel_cost, recorded_by) SELECT id, ?, ?, ? FROM requests WHERE id = ? AND quote_version = ? AND location = 'home' AND status IN ('awaiting_quote', 'quote_offered') AND ${scope} RETURNING id`).bind(...values).first();
        if (!quote) return respond("Quote cannot be recorded", 409);
        await deliverNotifications(env);
        return Response.json(quote, { status: 201, headers: { "cache-control": "no-store" } });
      } catch { return respond("Quote cannot be recorded", 409); }
    }
    if (url.pathname === "/api/customer/travel-quote") {
      if (!env.BOT_TOKEN || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user) return respond("Unauthorized", 401);
      if (request.method !== "POST") return respond("Method not allowed", 405);
      let payload;
      try { const body = await request.text(); if (body.length > 4096) return respond("Payload too large", 413); payload = JSON.parse(body); } catch { return respond("Invalid request", 400); }
      if (payload?.confirmed !== true || !Number.isSafeInteger(payload.request_id) || payload.request_id < 1 || !Number.isSafeInteger(payload.quote_version) || payload.quote_version < 1) return respond("Invalid request", 400);
      const accepted = await env.DB.prepare("UPDATE requests SET status = 'awaiting_receipt', accepted_quote_version = quote_version WHERE id = ? AND chat_id = ? AND location = 'home' AND status = 'quote_offered' AND quote_version = ? RETURNING id, price, deposit_amount, branch_payment AS payment").bind(payload.request_id, String(user.id), payload.quote_version).first();
      if (!accepted) return respond("Quote changed or cannot be accepted", 409);
      return Response.json(accepted, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/customer/requests") {
      if (!env.BOT_TOKEN || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const branches = await env.DB.prepare("SELECT id, name, address, map_url, working_hours FROM branches WHERE active = 1 ORDER BY id").all();
        const services = await env.DB.prepare("SELECT id, name, duration_minutes, price, home_price, center_enabled, branch_ids FROM services WHERE active = 1 AND (center_enabled = 1 OR home_price IS NOT NULL) AND (EXISTS (SELECT 1 FROM branches WHERE active = 1) OR NOT EXISTS (SELECT 1 FROM branches)) ORDER BY id").all();
        const deposit = await env.DB.prepare("SELECT value FROM settings WHERE key = 'deposit_percent'").first();
        const phone = await env.DB.prepare("SELECT value FROM settings WHERE key = 'customer_phone_policy'").first();
        const selection = await env.DB.prepare("SELECT value FROM settings WHERE key = 'therapist_selection'").first();
        const ruleSettings = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('rules_fa', 'rules_en')").all();
        const rules = Object.fromEntries(ruleSettings.results.map(({ key, value }) => [key, value]));
        const therapists = selection?.value === "customer" ? await env.DB.prepare("SELECT id, name, branch_ids, service_ids FROM therapists WHERE active = 1 ORDER BY id LIMIT 100").all() : { results: [] };
        const percent = deposit && /^\d+$/.test(deposit.value) && Number(deposit.value) >= 1 && Number(deposit.value) <= 100 ? Number(deposit.value) : null;
        return Response.json({ branches: branches.results, services: services.results.map((service) => ({ ...service, branch_ids: service.branch_ids === null ? null : JSON.parse(service.branch_ids) })), rules: { fa: rules.rules_fa || "", en: rules.rules_en || "" }, deposit_percent: percent, phone_policy: phonePolicy(phone?.value), therapist_selection: selection?.value === "customer" ? "customer" : "owner", therapists: therapists.results.map((therapist) => ({ ...therapist, branch_ids: therapist.branch_ids === null ? null : JSON.parse(therapist.branch_ids), service_ids: therapist.service_ids === null ? null : JSON.parse(therapist.service_ids) })) }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "POST") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 16000) return respond("Payload too large", 413);
      let payload;
      try { const text = await request.text(); if (text.length > 16000) return respond("Payload too large", 413); payload = JSON.parse(text); } catch { return respond("Invalid request", 400); }
      if (!Number.isSafeInteger(payload?.service_id) || payload.service_id < 1 || (payload.branch_id !== null && (!Number.isSafeInteger(payload.branch_id) || payload.branch_id < 1)) || typeof payload.preferred_time !== "string" || !payload.preferred_time.trim() || payload.preferred_time.trim().length > 300 || !Number.isSafeInteger(payload.expected_price) || payload.expected_price < 0 || (payload.expected_deposit_percent !== null && (!Number.isSafeInteger(payload.expected_deposit_percent) || payload.expected_deposit_percent < 1 || payload.expected_deposit_percent > 100)) || typeof payload.request_key !== "string" || !/^[a-zA-Z0-9-]{16,100}$/.test(payload.request_key)) return respond("Invalid request", 400);
      const location = payload.location ?? "center";
      if (!["center", "home"].includes(location)) return respond("Invalid request", 400);
      const chatId = String(user.id);
      const existing = await env.DB.prepare("SELECT id, status, location, CASE WHEN location = 'home' AND accepted_quote_version IS NULL THEN NULL ELSE deposit_amount END AS deposit_amount, CASE WHEN location = 'home' AND accepted_quote_version IS NULL THEN NULL ELSE branch_payment END AS payment FROM requests WHERE chat_id = ? AND customer_key = ?").bind(chatId, payload.request_key).first();
      if (existing) return Response.json(existing, { headers: { "cache-control": "no-store" } });
      const rules = await acceptedRules(env, payload);
      if (!rules) return respond("Policies changed or not accepted", 409);
      const phoneSetting = await env.DB.prepare("SELECT value FROM settings WHERE key = 'customer_phone_policy'").first();
      const policy = phonePolicy(phoneSetting?.value);
      if ((payload.expected_phone_policy ?? "off") !== policy) return respond("Settings changed", 409);
      const rawPhone = payload.customer_phone ?? "";
      if (typeof rawPhone !== "string") return respond("Invalid phone", 400);
      const phone = rawPhone.trim() ? normalizePhone(rawPhone) : null;
      if ((rawPhone.trim() && !phone) || (policy === "required" && !phone) || (policy === "off" && phone)) return respond("Invalid phone", 400);
      const selection = await env.DB.prepare("SELECT value FROM settings WHERE key = 'therapist_selection'").first();
      const selectionMode = selection?.value === "customer" ? "customer" : "owner";
      if ((payload.expected_therapist_selection ?? "owner") !== selectionMode) return respond("Settings changed", 409);
      const therapistId = payload.therapist_id ?? null;
      if (therapistId !== null && (!Number.isSafeInteger(therapistId) || therapistId < 1 || selectionMode !== "customer")) return respond("Invalid therapist", 400);
      const deposit = await env.DB.prepare("SELECT value FROM settings WHERE key = 'deposit_percent'").first();
      const percent = deposit && /^\d+$/.test(deposit.value) && Number(deposit.value) >= 1 && Number(deposit.value) <= 100 ? Number(deposit.value) : null;
      if (percent !== payload.expected_deposit_percent) return respond("Price changed", 409);
      const home = location === "home";
      const amount = home || percent === null ? null : Math.ceil(payload.expected_price * percent / 100);
      const priceColumn = home ? "s.home_price" : "s.price";
      const created = await env.DB.prepare(`INSERT INTO requests (chat_id, service_name, duration_minutes, price, preferred_time, status, deposit_amount, branch_id, branch_name, branch_payment, customer_key, customer_phone, phone_policy, therapist_id, therapist_name, service_id, rules_text, rules_language, rules_accepted_at, location, base_price, deposit_percent_snapshot) SELECT ?, s.name, s.duration_minutes, ${priceColumn}, ?, '${home ? "awaiting_quote" : "awaiting_receipt"}', ?, b.id, b.name, COALESCE(NULLIF(b.payment, ''), (SELECT value FROM settings WHERE key = 'payment')), ?, ?, ?, t.id, t.name, s.id, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE unixepoch() END, ?, ${home ? "s.home_price" : "NULL"}, ? FROM services s LEFT JOIN branches b ON b.id = ? AND b.active = 1 LEFT JOIN therapists t ON t.id = ? AND t.active = 1 WHERE s.id = ? AND s.active = 1 AND ${priceColumn} = ? AND ${home ? '1 = 1' : 's.center_enabled = 1'} AND (s.branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(s.branch_ids) WHERE value = b.id)) AND ((? IS NULL AND NOT EXISTS (SELECT 1 FROM branches)) OR b.id IS NOT NULL) AND (? IS NULL OR (t.id IS NOT NULL AND (t.branch_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.branch_ids) WHERE value = b.id)) AND (t.service_ids IS NULL OR EXISTS (SELECT 1 FROM json_each(t.service_ids) WHERE value = s.id)))) AND COALESCE((SELECT value FROM settings WHERE key = 'deposit_percent'), '') = ? AND COALESCE((SELECT value FROM settings WHERE key = 'customer_phone_policy'), 'off') = ? AND COALESCE((SELECT value FROM settings WHERE key = 'therapist_selection'), 'owner') = ? AND COALESCE((SELECT value FROM settings WHERE key = 'rules_fa'), '') = ? AND COALESCE((SELECT value FROM settings WHERE key = 'rules_en'), '') = ? ON CONFLICT DO NOTHING RETURNING id, status, location, deposit_amount, CASE WHEN location = 'home' THEN NULL ELSE branch_payment END AS payment`).bind(chatId, payload.preferred_time.trim(), amount, payload.request_key, phone, policy, rules.text, rules.language, rules.text, location, home ? percent : null, payload.branch_id, therapistId, payload.service_id, payload.expected_price, payload.branch_id, therapistId, deposit?.value || "", phoneSetting?.value || "off", selection?.value || "owner", rules.fa, rules.en).first();
      if (created) {
        if (home) await notifyHomeRequest(env, created.id, payload.branch_id);
        return Response.json(created, { status: 201, headers: { "cache-control": "no-store" } });
      }
      const concurrent = await env.DB.prepare("SELECT id, status, location, CASE WHEN location = 'home' AND accepted_quote_version IS NULL THEN NULL ELSE deposit_amount END AS deposit_amount, CASE WHEN location = 'home' AND accepted_quote_version IS NULL THEN NULL ELSE branch_payment END AS payment FROM requests WHERE chat_id = ? AND customer_key = ?").bind(chatId, payload.request_key).first();
      if (concurrent) return Response.json(concurrent, { headers: { "cache-control": "no-store" } });
      return respond("Selection changed", 409);
    }
    if (url.pathname === "/api/customer/products") {
      if (!env.BOT_TOKEN || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const packages = await env.DB.prepare(`SELECT id, name, session_count, price, validity_days, max_members, activation_percent, branch_ids, therapist_ids, service_ids, location_policy, version FROM package_products p WHERE active = 1 AND ${availablePackage} ORDER BY id LIMIT 50`).all();
        const gifts = env.GIFT_CODE_SECRET && env.GIFT_CODE_SECRET.length >= 32 ? await env.DB.prepare("SELECT id, service_name, price, validity_days, activation_percent, validity_start, location_policy, version FROM gift_products WHERE active = 1 ORDER BY id LIMIT 50").all() : { results: [] };
        const branches = await env.DB.prepare("SELECT id, name FROM branches WHERE active = 1 ORDER BY id LIMIT 50").all();
        const therapists = await env.DB.prepare("SELECT id, name FROM therapists ORDER BY id LIMIT 100").all();
        const services = await env.DB.prepare("SELECT id, name FROM services ORDER BY id LIMIT 100").all();
        return Response.json({ packages: packages.results.map((product) => ({ ...product, branch_ids: product.branch_ids === null ? null : JSON.parse(product.branch_ids), therapist_ids: product.therapist_ids === null ? null : JSON.parse(product.therapist_ids), service_ids: product.service_ids === null ? null : JSON.parse(product.service_ids) })), gifts: gifts.results, branches: branches.results, therapists: therapists.results, services: services.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "POST") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 16000) return respond("Payload too large", 413);
      let payload;
      try { const text = await request.text(); if (text.length > 16000) return respond("Payload too large", 413); payload = JSON.parse(text); } catch { return respond("Invalid request", 400); }
      if (!payload || !["package", "gift"].includes(payload.kind) || !Number.isSafeInteger(payload.product_id) || payload.product_id < 1 || !Number.isSafeInteger(payload.version) || payload.version < 0 || typeof payload.request_key !== "string" || !/^[a-zA-Z0-9-]{16,100}$/.test(payload.request_key)) return respond("Invalid request", 400);
      if (payload.kind === "gift" && (!env.GIFT_CODE_SECRET || env.GIFT_CODE_SECRET.length < 32)) return respond("Service unavailable", 503);
      const chatId = String(user.id);
      const table = payload.kind === "package" ? "package_orders" : "gift_orders";
      const existing = await env.DB.prepare(`SELECT id, activation_amount, payment_instructions AS payment FROM ${table} WHERE buyer_chat_id = ? AND customer_key = ?`).bind(chatId, payload.request_key).first();
      if (existing) return Response.json(existing, { headers: { "cache-control": "no-store" } });
      const rules = await acceptedRules(env, payload);
      if (!rules) return respond("Policies changed or not accepted", 409);
      let created;
      if (payload.kind === "package") {
        created = await env.DB.prepare(`INSERT INTO package_orders (buyer_chat_id, product_name, session_count, price, validity_days, max_members, activation_amount, branch_ids, therapist_ids, service_ids, location_policy, payment_instructions, status, customer_key, rules_text, rules_language, rules_accepted_at) SELECT ?, name, session_count, price, validity_days, max_members, (price / 100) * activation_percent + ((price % 100) * activation_percent + 99) / 100, branch_ids, therapist_ids, service_ids, location_policy, (SELECT value FROM settings WHERE key = 'payment'), 'awaiting_receipt', ?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE unixepoch() END FROM package_products p WHERE id = ? AND active = 1 AND version = ? AND ${availablePackage} AND COALESCE((SELECT value FROM settings WHERE key = 'rules_fa'), '') = ? AND COALESCE((SELECT value FROM settings WHERE key = 'rules_en'), '') = ? ON CONFLICT DO NOTHING RETURNING id, activation_amount, payment_instructions AS payment`).bind(chatId, payload.request_key, rules.text, rules.language, rules.text, payload.product_id, payload.version, rules.fa, rules.en).first();
      } else {
        created = await env.DB.prepare("INSERT INTO gift_orders (buyer_chat_id, service_name, price, validity_days, activation_amount, validity_start, location_policy, payment_instructions, status, customer_key, rules_text, rules_language, rules_accepted_at) SELECT ?, service_name, price, validity_days, (price / 100) * activation_percent + ((price % 100) * activation_percent + 99) / 100, validity_start, location_policy, (SELECT value FROM settings WHERE key = 'payment'), 'awaiting_receipt', ?, ?, ?, CASE WHEN ? IS NULL THEN NULL ELSE unixepoch() END FROM gift_products WHERE id = ? AND active = 1 AND version = ? AND COALESCE((SELECT value FROM settings WHERE key = 'rules_fa'), '') = ? AND COALESCE((SELECT value FROM settings WHERE key = 'rules_en'), '') = ? ON CONFLICT DO NOTHING RETURNING id, activation_amount, payment_instructions AS payment").bind(chatId, payload.request_key, rules.text, rules.language, rules.text, payload.product_id, payload.version, rules.fa, rules.en).first();
      }
      if (created) return Response.json(created, { status: 201, headers: { "cache-control": "no-store" } });
      const concurrent = await env.DB.prepare(`SELECT id, activation_amount, payment_instructions AS payment FROM ${table} WHERE buyer_chat_id = ? AND customer_key = ?`).bind(chatId, payload.request_key).first();
      if (concurrent) return Response.json(concurrent, { headers: { "cache-control": "no-store" } });
      return respond("Selection changed", 409);
    }
    if (url.pathname === "/api/admin/order-policies") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method !== "GET") return respond("Method not allowed", 405);
      const kind = url.searchParams.get("kind"), id = url.searchParams.get("id");
      if (!["service", "package", "gift"].includes(kind) || !id || !/^[1-9]\d{0,14}$/.test(id)) return respond("Invalid request", 400);
      const table = { service: "requests", package: "package_orders", gift: "gift_orders" }[kind];
      const policy = await env.DB.prepare(`SELECT rules_text, rules_language, rules_accepted_at FROM ${table} WHERE id = ?`).bind(Number(id)).first();
      if (!policy) return respond("Not found", 404);
      return Response.json(policy, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/backup") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method !== "POST") return respond("Method not allowed", 405);
      let payload;
      try { const body = await request.text(); if (body.length > 512) return respond("Payload too large", 413); payload = JSON.parse(body); } catch { return respond("Invalid request", 400); }
      if (payload?.confirmed !== true) return respond("Invalid request", 400);
      try { return new Response(await createBackup(env.DB), { headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" } }); }
      catch { return respond("Backup unavailable or exceeds supported size", 503); }
    }
    if (["/api/admin/service-payments", "/api/branch/service-payments"].includes(url.pathname)) {
      if (!env.BOT_TOKEN || !env.DB || !env.ADMIN_CHAT_ID) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user) return respond("Unauthorized", 401);
      const actor = String(user.id), owner = url.pathname === "/api/admin/service-payments";
      if (owner && actor !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      const scope = owner ? "1 = 1" : "EXISTS (SELECT 1 FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.chat_id = ? AND s.branch_id = requests.branch_id AND b.active = 1)";
      if (!owner) {
        const staff = await env.DB.prepare("SELECT 1 AS allowed FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.chat_id = ? AND b.active = 1 LIMIT 1").bind(actor).first();
        if (!staff) return respond("Unauthorized", 401);
      }
      if (request.method === "GET") {
        const requestId = url.searchParams.get("request_id");
        if (!requestId || !/^[1-9]\d{0,14}$/.test(requestId)) return respond("Invalid request", 400);
        const booking = await env.DB.prepare(`SELECT id, price, status, deposit_amount, (SELECT COALESCE(SUM(p.amount), 0) FROM service_payments p WHERE p.request_id = requests.id AND NOT EXISTS (SELECT 1 FROM service_payment_corrections c WHERE c.payment_id = p.id)) AS recorded_amount FROM requests WHERE id = ? AND ${scope}`).bind(...(owner ? [Number(requestId)] : [Number(requestId), actor])).first();
        if (!booking) return respond("Not found", 404);
        const payments = await env.DB.prepare("SELECT p.id, p.amount, p.recorded_by, p.created_at, c.reason AS correction_reason, c.recorded_by AS corrected_by, c.created_at AS corrected_at FROM service_payments p LEFT JOIN service_payment_corrections c ON c.payment_id = p.id WHERE p.request_id = ? ORDER BY p.id DESC LIMIT 100").bind(booking.id).all();
        return Response.json({ booking, payments: payments.results }, { headers: { "cache-control": "no-store" } });
      }
      if (!["POST", "PATCH"].includes(request.method)) return respond("Method not allowed", 405);
      let payload;
      try { const body = await request.text(); if (body.length > 4096) return respond("Payload too large", 413); payload = JSON.parse(body); } catch { return respond("Invalid request", 400); }
      if (request.method === "PATCH") {
        if (!owner) return respond("Unauthorized", 401);
        if (payload?.confirmed !== true || !Number.isSafeInteger(payload.payment_id) || payload.payment_id < 1 || typeof payload.reason !== "string" || !payload.reason.trim() || payload.reason.trim().length > 500) return respond("Invalid request", 400);
        try {
          const correction = await env.DB.prepare("INSERT INTO service_payment_corrections (payment_id, reason, recorded_by) SELECT id, ?, ? FROM service_payments WHERE id = ? ON CONFLICT DO NOTHING RETURNING payment_id").bind(payload.reason.trim(), actor, payload.payment_id).first();
          if (correction) return Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } });
        } catch { return respond("Correction cannot be recorded", 409); }
        return respond("Correction cannot be recorded", 409);
      }
      if (payload?.confirmed !== true || !Number.isSafeInteger(payload.request_id) || payload.request_id < 1 || !Number.isSafeInteger(payload.amount) || payload.amount < 1 || payload.amount > 1000000000000 || typeof payload.request_key !== "string" || !/^[a-zA-Z0-9-]{16,100}$/.test(payload.request_key)) return respond("Invalid request", 400);
      const access = await env.DB.prepare(`SELECT id FROM requests WHERE id = ? AND ${scope}`).bind(...(owner ? [payload.request_id] : [payload.request_id, actor])).first();
      if (!access) return respond("Not found", 404);
      const previous = await env.DB.prepare("SELECT id, request_id, amount, recorded_by FROM service_payments WHERE request_key = ?").bind(payload.request_key).first();
      if (previous) return previous.request_id === payload.request_id && previous.amount === payload.amount && previous.recorded_by === actor ? Response.json({ id: previous.id }, { headers: { "cache-control": "no-store" } }) : respond("Payment cannot be recorded", 409);
      try {
        const payment = await env.DB.prepare(`INSERT INTO service_payments (request_id, amount, request_key, recorded_by) SELECT id, ?, ?, ? FROM requests WHERE id = ? AND ${scope} RETURNING id`).bind(...(owner ? [payload.amount, payload.request_key, actor, payload.request_id] : [payload.amount, payload.request_key, actor, payload.request_id, actor])).first();
        if (payment) return Response.json(payment, { status: 201, headers: { "cache-control": "no-store" } });
      } catch {
        const concurrent = await env.DB.prepare("SELECT id, request_id, amount, recorded_by FROM service_payments WHERE request_key = ?").bind(payload.request_key).first();
        if (concurrent && concurrent.request_id === payload.request_id && concurrent.amount === payload.amount && concurrent.recorded_by === actor) return Response.json({ id: concurrent.id }, { headers: { "cache-control": "no-store" } });
      }
      return respond("Payment cannot be recorded", 409);
    }
    if (url.pathname === "/api/branch/requests") {
      if (!env.BOT_TOKEN || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user) return respond("Unauthorized", 401);
      const staffId = String(user.id);
      const allowed = await env.DB.prepare("SELECT 1 AS allowed FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.chat_id = ? AND b.active = 1 LIMIT 1").bind(staffId).first();
      if (!allowed) return respond("Unauthorized", 401);
      const scope = "EXISTS (SELECT 1 FROM branch_staff s JOIN branches b ON b.id = s.branch_id WHERE s.chat_id = ? AND s.branch_id = requests.branch_id AND b.active = 1)";
      if (request.method === "GET") {
        const historyId = url.searchParams.get("history");
        if (historyId !== null) {
          if (!/^[1-9]\d{0,14}$/.test(historyId)) return respond("Invalid request", 400);
          const allowedRequest = await env.DB.prepare(`SELECT id FROM requests WHERE id = ? AND ${scope}`).bind(Number(historyId), staffId).first();
          if (!allowedRequest) return respond("Not found", 404);
          const history = await env.DB.prepare("SELECT previous_status, new_status, scheduled_time, actor, note, created_at FROM appointment_events WHERE request_id = ? ORDER BY id DESC LIMIT 50").bind(Number(historyId)).all();
          return Response.json({ history: history.results, time_zone: await businessTimeZone(env) }, { headers: { "cache-control": "no-store" } });
        }
        const result = await env.DB.prepare(`SELECT id, chat_id, customer_phone, therapist_name, service_name, status, preferred_time, scheduled_time, branch_name, price, deposit_amount, receipt_version, schedule_version, location, base_price, travel_cost, quote_version FROM requests WHERE status != 'draft' AND ${scope} ORDER BY id DESC LIMIT 50`).bind(staffId).all();
        return Response.json({ requests: result.results, time_zone: await businessTimeZone(env) }, { headers: { "cache-control": "no-store" } });
      }
      if (!["POST", "PATCH"].includes(request.method)) return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (!Number.isSafeInteger(payload?.id) || payload.id < 1) return respond("Invalid request", 400);
      if (request.method === "POST") {
        if (payload.action !== "receipt" || !Number.isSafeInteger(payload.receipt_version) || payload.receipt_version < 0) return respond("Invalid request", 400);
        const receipt = await env.DB.prepare(`SELECT id, receipt_file_id FROM requests WHERE id = ? AND status = 'pending_review' AND receipt_version = ? AND receipt_file_id IS NOT NULL AND ${scope}`).bind(payload.id, payload.receipt_version, staffId).first();
        if (!receipt) return respond("Not found", 404);
        try { await telegram(env, "sendPhoto", { chat_id: staffId, photo: receipt.receipt_file_id, caption: `فیش درخواست ${receipt.id}` }); } catch { return respond("Delivery failed", 502); }
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      }
      if (payload.confirmed !== true || !["approve_payment", "followup", "schedule", "complete", "cancel"].includes(payload.action)) return respond("Invalid request", 400);
      let result; if (["approve_payment", "followup"].includes(payload.action) && (!Number.isSafeInteger(payload.receipt_version) || payload.receipt_version < 0)) return respond("Invalid request", 400);
      if (["schedule", "complete", "cancel"].includes(payload.action) && (!Number.isSafeInteger(payload.schedule_version ?? (payload.action === "schedule" ? 0 : null)) || (payload.schedule_version ?? 0) < 0)) return respond("Invalid request", 400);
      if (payload.action === "cancel" && (typeof payload.note !== "string" || !payload.note.trim() || payload.note.trim().length > 300)) return respond("Invalid request", 400);
      if (payload.action === "schedule") {
        if (typeof payload.scheduled_time !== "string" || !payload.scheduled_time.trim() || payload.scheduled_time.trim().length > 300 || (payload.scheduled_at != null && (!Number.isSafeInteger(payload.scheduled_at) || payload.scheduled_at <= Math.floor(Date.now() / 1000) || payload.scheduled_at > Math.floor(Date.now() / 1000) + 31536000))) return respond("Invalid request", 400);
        result = await env.DB.prepare(`UPDATE requests SET scheduled_time = ?, scheduled_at = ?, status = 'scheduled', schedule_version = schedule_version + 1, status_actor = ?, status_note = NULL WHERE id = ? AND status IN ('payment_approved', 'scheduled') AND schedule_version = ? AND ${scope} RETURNING id`).bind(payload.scheduled_time.trim(), payload.scheduled_at ?? null, staffId, payload.id, payload.schedule_version ?? 0, staffId).first();
      } else if (payload.action === "complete" || payload.action === "cancel") {
        result = await env.DB.prepare(`UPDATE requests SET status = ?, schedule_version = schedule_version + 1, status_actor = ?, status_note = ? WHERE id = ? AND status IN ('payment_approved', 'scheduled') AND (? = 'cancel' OR status = 'scheduled') AND schedule_version = ? AND ${scope} RETURNING id`).bind(payload.action === "complete" ? "completed" : "cancelled", staffId, payload.action === "cancel" ? payload.note.trim() : null, payload.id, payload.action, payload.schedule_version, staffId).first();
      } else {
        result = await env.DB.prepare(`UPDATE requests SET status = ? WHERE id = ? AND status = 'pending_review' AND receipt_version = ? AND ${scope} RETURNING id`).bind(payload.action === "approve_payment" ? "payment_approved" : "needs_followup", payload.id, payload.receipt_version, staffId).first();
      }
      if (!result) return respond("Request cannot be updated", 409);
      await deliverNotifications(env);
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/requests") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const historyId = url.searchParams.get("history");
        if (historyId !== null) {
          if (!/^[1-9]\d{0,14}$/.test(historyId)) return respond("Invalid request", 400);
          const exists = await env.DB.prepare("SELECT id FROM requests WHERE id = ?").bind(Number(historyId)).first();
          if (!exists) return respond("Not found", 404);
          const history = await env.DB.prepare("SELECT previous_status, new_status, scheduled_time, actor, note, created_at FROM appointment_events WHERE request_id = ? ORDER BY id DESC LIMIT 50").bind(Number(historyId)).all();
          return Response.json({ history: history.results }, { headers: { "cache-control": "no-store" } });
        }
        const result = await env.DB.prepare("SELECT id, chat_id, customer_phone, therapist_name, service_name, status, preferred_time, scheduled_time, created_at, branch_name, price, deposit_amount, receipt_version, schedule_version, location, base_price, travel_cost, quote_version FROM requests WHERE status != 'draft' ORDER BY id DESC LIMIT 50").all();
        return Response.json({ requests: result.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "PATCH" && request.method !== "POST") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (request.method === "POST") {
        if (payload?.action !== "receipt" || !Number.isSafeInteger(payload.id) || payload.id < 1 || !Number.isSafeInteger(payload.receipt_version) || payload.receipt_version < 0) return respond("Invalid request", 400);
        const receipt = await env.DB.prepare("SELECT receipt_file_id FROM requests WHERE id = ? AND status = 'pending_review' AND receipt_version = ?").bind(payload.id, payload.receipt_version).first();
        if (!receipt?.receipt_file_id) return respond("Not found", 404);
        try { await telegram(env, "sendPhoto", { chat_id: String(user.id), photo: receipt.receipt_file_id, caption: `فیش درخواست شماره ${payload.id}` }); } catch { return respond("Receipt delivery failed", 502); }
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      }
      if (payload?.confirmed !== true || !Number.isSafeInteger(payload.id) || payload.id < 1 || !["approve_payment", "followup", "schedule", "complete", "cancel"].includes(payload.action)) return respond("Invalid request", 400);
      let result; if (["approve_payment", "followup"].includes(payload.action) && (!Number.isSafeInteger(payload.receipt_version) || payload.receipt_version < 0)) return respond("Invalid request", 400);
      if (["schedule", "complete", "cancel"].includes(payload.action) && (!Number.isSafeInteger(payload.schedule_version ?? (payload.action === "schedule" ? 0 : null)) || (payload.schedule_version ?? 0) < 0)) return respond("Invalid request", 400);
      if (payload.action === "cancel" && (typeof payload.note !== "string" || !payload.note.trim() || payload.note.trim().length > 300)) return respond("Invalid request", 400);
      if (payload.action === "schedule") {
        if (typeof payload.scheduled_time !== "string" || !payload.scheduled_time.trim() || payload.scheduled_time.trim().length > 300 || (payload.scheduled_at != null && (!Number.isSafeInteger(payload.scheduled_at) || payload.scheduled_at <= Math.floor(Date.now() / 1000) || payload.scheduled_at > Math.floor(Date.now() / 1000) + 31536000))) return respond("Invalid request", 400);
        result = await env.DB.prepare("UPDATE requests SET scheduled_time = ?, scheduled_at = ?, status = 'scheduled', schedule_version = schedule_version + 1, status_actor = ?, status_note = NULL WHERE id = ? AND status IN ('payment_approved', 'scheduled') AND schedule_version = ? RETURNING id").bind(payload.scheduled_time.trim(), payload.scheduled_at ?? null, String(user.id), payload.id, payload.schedule_version ?? 0).first();
      } else if (payload.action === "complete" || payload.action === "cancel") {
        result = await env.DB.prepare("UPDATE requests SET status = ?, schedule_version = schedule_version + 1, status_actor = ?, status_note = ? WHERE id = ? AND status IN ('payment_approved', 'scheduled') AND (? = 'cancel' OR status = 'scheduled') AND schedule_version = ? RETURNING id").bind(payload.action === "complete" ? "completed" : "cancelled", String(user.id), payload.action === "cancel" ? payload.note.trim() : null, payload.id, payload.action, payload.schedule_version).first();
      } else {
        result = await env.DB.prepare("UPDATE requests SET status = ? WHERE id = ? AND status = 'pending_review' AND receipt_version = ? RETURNING id").bind(payload.action === "approve_payment" ? "payment_approved" : "needs_followup", payload.id, payload.receipt_version).first();
      }
      if (!result) return respond("Request cannot be updated", 409);
      await deliverNotifications(env);
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/package-wallets") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const packageId = url.searchParams.get("package_id");
        if (packageId !== null) {
          if (!/^[1-9]\d{0,14}$/.test(packageId)) return respond("Invalid request", 400);
          const pack = await env.DB.prepare("SELECT branch_ids, therapist_ids, service_ids, location_policy FROM purchased_packages WHERE id = ?").bind(Number(packageId)).first();
          if (!pack) return respond("Not found", 404);
          const members = await env.DB.prepare("SELECT m.id, m.display_name, m.chat_id, m.session_limit, (SELECT COUNT(*) FROM package_redemptions r WHERE r.member_id = m.id AND r.voided_at IS NULL) AS used FROM package_members m WHERE m.package_id = ? AND m.active = 1 ORDER BY m.id").bind(Number(packageId)).all();
          const allMembers = await env.DB.prepare("SELECT m.id, m.display_name, m.chat_id, m.session_limit, m.active, m.revision, m.chat_id = p.buyer_chat_id AS is_buyer, (SELECT COUNT(*) FROM package_redemptions r WHERE r.member_id = m.id AND r.voided_at IS NULL) AS used FROM package_members m JOIN purchased_packages p ON p.id = m.package_id WHERE m.package_id = ? ORDER BY m.id").bind(Number(packageId)).all();
          const changes = await env.DB.prepare("SELECT c.member_id, c.previous_name, c.new_name, c.previous_limit, c.new_limit, c.previous_active, c.new_active, c.reason, c.recorded_by, c.created_at FROM package_member_changes c JOIN package_members m ON m.id = c.member_id WHERE m.package_id = ? ORDER BY c.id DESC LIMIT 100").bind(Number(packageId)).all();
          const branches = await env.DB.prepare("SELECT id, name FROM branches WHERE active = 1 AND (? IS NULL OR id IN (SELECT value FROM json_each(?))) ORDER BY id").bind(pack.branch_ids, pack.branch_ids).all();
          const therapists = await env.DB.prepare("SELECT id, name, branch_ids, service_ids FROM therapists WHERE active = 1 AND (? IS NULL OR id IN (SELECT value FROM json_each(?))) ORDER BY id").bind(pack.therapist_ids, pack.therapist_ids).all();
          const services = await env.DB.prepare("SELECT id, name, branch_ids, center_enabled, home_price FROM services WHERE active = 1 AND (? IS NULL OR id IN (SELECT value FROM json_each(?))) ORDER BY id").bind(pack.service_ids, pack.service_ids).all();
          const redemptions = await env.DB.prepare("SELECT r.id, r.created_at, r.voided_at, r.therapist_name, r.service_name, r.location, m.display_name, b.name AS branch_name, c.reason AS correction_reason FROM package_redemptions r JOIN package_members m ON m.id = r.member_id LEFT JOIN branches b ON b.id = r.branch_id LEFT JOIN package_redemption_corrections c ON c.redemption_id = r.id WHERE r.package_id = ? ORDER BY r.id DESC LIMIT 50").bind(Number(packageId)).all();
          return Response.json({ members: members.results, all_members: allMembers.results, member_changes: changes.results, branches: branches.results, branch_required: pack.branch_ids !== null, therapists: therapists.results.map((item) => ({ ...item, branch_ids: item.branch_ids === null ? null : JSON.parse(item.branch_ids), service_ids: item.service_ids === null ? null : JSON.parse(item.service_ids) })), therapist_required: pack.therapist_ids !== null, services: services.results.map((item) => ({ ...item, branch_ids: item.branch_ids === null ? null : JSON.parse(item.branch_ids) })), service_required: pack.service_ids !== null, location_policy: pack.location_policy, redemptions: redemptions.results }, { headers: { "cache-control": "no-store" } });
        }
        const result = await env.DB.prepare("SELECT p.id, p.product_name, p.buyer_chat_id, p.session_count, p.expires_at, p.status, (SELECT COUNT(*) FROM package_redemptions r WHERE r.package_id = p.id AND r.voided_at IS NULL) AS used FROM purchased_packages p ORDER BY p.id DESC LIMIT 50").all();
        return Response.json({ packages: result.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "POST") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (payload?.action === "issue") {
        if (payload.confirmed !== true || !Number.isSafeInteger(payload.product_id) || payload.product_id < 1 || typeof payload.buyer_chat_id !== "string" || !/^[1-9]\d{0,19}$/.test(payload.buyer_chat_id) || typeof payload.issue_key !== "string" || !/^[a-zA-Z0-9-]{16,100}$/.test(payload.issue_key)) return respond("Invalid request", 400);
        const product = await env.DB.prepare("SELECT * FROM package_products WHERE id = ? AND active = 1").bind(payload.product_id).first();
        if (!product) return respond("Not found", 404);
        const now = Math.floor(Date.now() / 1000);
        const result = await env.DB.prepare("INSERT INTO purchased_packages (buyer_chat_id, product_name, session_count, price, max_members, expires_at, created_at, issue_key, branch_ids, therapist_ids, service_ids, location_policy) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(issue_key) WHERE issue_key IS NOT NULL DO NOTHING RETURNING id").bind(payload.buyer_chat_id, product.name, product.session_count, product.price, product.max_members, now + product.validity_days * 86400, now, payload.issue_key, product.branch_ids, product.therapist_ids, product.service_ids, product.location_policy).first();
        if (!result) return respond("Already processed", 409);
        return Response.json({ id: result.id }, { status: 201, headers: { "cache-control": "no-store" } });
      }
      if (payload?.action === "add_member") {
        if (payload.confirmed !== true || !Number.isSafeInteger(payload.package_id) || payload.package_id < 1 || typeof payload.name !== "string" || !payload.name.trim() || payload.name.trim().length > 100 || (payload.chat_id != null && (typeof payload.chat_id !== "string" || !/^[1-9]\d{0,19}$/.test(payload.chat_id))) || (payload.session_limit != null && (!Number.isSafeInteger(payload.session_limit) || payload.session_limit < 1))) return respond("Invalid request", 400);
        const pack = await env.DB.prepare("SELECT id FROM purchased_packages WHERE id = ? AND status = 'active' AND expires_at > ?").bind(payload.package_id, Math.floor(Date.now() / 1000)).first();
        if (!pack) return respond("Not found", 404);
        try { await env.DB.prepare("INSERT INTO package_members (package_id, display_name, chat_id, session_limit) VALUES (?, ?, ?, ?)").bind(payload.package_id, payload.name.trim(), payload.chat_id ?? null, payload.session_limit ?? null).run(); } catch { return respond("Member cannot be added", 409); }
        return Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } });
      }
      if (payload?.action === "edit_member") {
        if (payload.confirmed !== true || !Number.isSafeInteger(payload.package_id) || payload.package_id < 1 || !Number.isSafeInteger(payload.member_id) || payload.member_id < 1 || !Number.isSafeInteger(payload.revision) || payload.revision < 0 || typeof payload.name !== "string" || !payload.name.trim() || payload.name.trim().length > 100 || (payload.session_limit !== null && (!Number.isSafeInteger(payload.session_limit) || payload.session_limit < 1 || payload.session_limit > 1000)) || ![0, 1].includes(payload.active) || typeof payload.reason !== "string" || !payload.reason.trim() || payload.reason.trim().length > 500) return respond("Invalid request", 400);
        let change;
        try { change = await env.DB.prepare("INSERT INTO package_member_changes (member_id, previous_revision, previous_name, previous_limit, previous_active, new_name, new_limit, new_active, reason, recorded_by) SELECT id, revision, display_name, session_limit, active, ?, ?, ?, ?, ? FROM package_members WHERE id = ? AND package_id = ? AND revision = ? RETURNING id").bind(payload.name.trim(), payload.session_limit, payload.active, payload.reason.trim(), String(user.id), payload.member_id, payload.package_id, payload.revision).first(); } catch { return respond("Member cannot be updated", 409); }
        if (!change) return respond("Member changed or not found", 409);
        return Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } });
      }
      if (payload?.action === "redeem") {
        if (payload.confirmed !== true || !Number.isSafeInteger(payload.package_id) || payload.package_id < 1 || !Number.isSafeInteger(payload.member_id) || payload.member_id < 1 || (payload.branch_id != null && (!Number.isSafeInteger(payload.branch_id) || payload.branch_id < 1)) || (payload.therapist_id != null && (!Number.isSafeInteger(payload.therapist_id) || payload.therapist_id < 1)) || (payload.service_id != null && (!Number.isSafeInteger(payload.service_id) || payload.service_id < 1)) || (payload.location != null && !["center", "home"].includes(payload.location)) || typeof payload.request_key !== "string" || !/^[a-zA-Z0-9-]{16,100}$/.test(payload.request_key)) return respond("Invalid request", 400);
        try { await env.DB.prepare("INSERT INTO package_redemptions (package_id, member_id, request_key, created_at, branch_id, therapist_id, therapist_name, service_id, service_name, location) VALUES (?, ?, ?, ?, ?, ?, (SELECT name FROM therapists WHERE id = ?), ?, (SELECT name FROM services WHERE id = ?), ?)").bind(payload.package_id, payload.member_id, payload.request_key, Math.floor(Date.now() / 1000), payload.branch_id ?? null, payload.therapist_id ?? null, payload.therapist_id ?? null, payload.service_id ?? null, payload.service_id ?? null, payload.location ?? null).run(); } catch { return respond("Session cannot be registered", 409); }
        return Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } });
      }
      if (payload?.action === "correct_redemption") {
        if (payload.confirmed !== true || !Number.isSafeInteger(payload.redemption_id) || payload.redemption_id < 1 || typeof payload.reason !== "string" || !payload.reason.trim() || payload.reason.trim().length > 500) return respond("Invalid request", 400);
        try { await env.DB.prepare("INSERT INTO package_redemption_corrections (redemption_id, reason, recorded_by) VALUES (?, ?, ?)").bind(payload.redemption_id, payload.reason.trim(), String(user.id)).run(); } catch { return respond("Correction cannot be recorded", 409); }
        return Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } });
      }
      return respond("Invalid request", 400);
    }
    if (url.pathname === "/api/admin/purchase-orders") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const packages = await env.DB.prepare("SELECT id, buyer_chat_id, product_name AS name, price, activation_amount, receipt_version FROM package_orders WHERE status = 'pending_review' ORDER BY id DESC LIMIT 50").all();
        const gifts = await env.DB.prepare("SELECT id, buyer_chat_id, service_name AS name, price, activation_amount, receipt_version FROM gift_orders WHERE status = 'pending_review' ORDER BY id DESC LIMIT 50").all();
        return Response.json({ packages: packages.results, gifts: gifts.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "POST") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (!['package', 'gift'].includes(payload?.kind) || !['receipt', 'approve', 'followup'].includes(payload?.action) || !Number.isSafeInteger(payload?.order_id) || payload.order_id < 1 || !Number.isSafeInteger(payload.receipt_version) || payload.receipt_version < 0 || payload.confirmed !== true) return respond("Invalid request", 400);
      const table = payload.kind === 'package' ? 'package_orders' : 'gift_orders';
      if (payload.action === 'receipt') {
        const order = await env.DB.prepare(`SELECT receipt_file_id FROM ${table} WHERE id = ? AND status = 'pending_review' AND receipt_version = ?`).bind(payload.order_id, payload.receipt_version).first();
        if (!order?.receipt_file_id) return respond("Not found", 404);
        try { await telegram(env, "sendPhoto", { chat_id: String(user.id), photo: order.receipt_file_id, caption: `فیش سفارش ${payload.kind === 'package' ? 'پکیج' : 'هدیه'} شماره ${payload.order_id}` }); } catch { return respond("Receipt delivery failed", 502); }
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      }
      const order = payload.action === 'followup'
        ? await env.DB.prepare(`UPDATE ${table} SET status = 'awaiting_receipt' WHERE id = ? AND status = 'pending_review' AND receipt_version = ? RETURNING id`).bind(payload.order_id, payload.receipt_version).first()
        : await env.DB.prepare(`UPDATE ${table} SET status = 'approved'${payload.kind === 'gift' ? ', approved_at = unixepoch()' : ''} WHERE id = ? AND status = 'pending_review' AND receipt_version = ? RETURNING id`).bind(payload.order_id, payload.receipt_version).first();
      if (!order) return respond("Already processed", 409);
      await deliverNotifications(env);
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/branch-staff") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const staff = await env.DB.prepare("SELECT s.chat_id, s.branch_id, b.name AS branch_name, b.active AS branch_active FROM branch_staff s JOIN branches b ON b.id = s.branch_id ORDER BY b.id, s.chat_id").all();
        return Response.json({ staff: staff.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "POST") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (payload?.confirmed !== true || !["grant", "revoke"].includes(payload.action) || typeof payload.chat_id !== "string" || !/^[1-9]\d{0,19}$/.test(payload.chat_id) || !Number.isSafeInteger(payload.branch_id) || payload.branch_id < 1) return respond("Invalid request", 400);
      let result;
      if (payload.action === "grant") {
        result = await env.DB.prepare("INSERT INTO branch_staff (chat_id, branch_id) SELECT ?, id FROM branches WHERE id = ? AND active = 1 ON CONFLICT(chat_id, branch_id) DO NOTHING RETURNING chat_id").bind(payload.chat_id, payload.branch_id).first();
      } else {
        result = await env.DB.prepare("DELETE FROM branch_staff WHERE chat_id = ? AND branch_id = ? RETURNING chat_id").bind(payload.chat_id, payload.branch_id).first();
      }
      if (!result) return respond("Access cannot be changed", 409);
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/overview") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method !== "GET") return respond("Method not allowed", 405);
      const overview = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM requests WHERE status = 'pending_review') AS receipts_to_review, (SELECT COUNT(*) FROM package_orders WHERE status = 'pending_review') + (SELECT COUNT(*) FROM gift_orders WHERE status = 'pending_review') AS purchase_receipts_to_review, (SELECT COUNT(*) FROM requests WHERE status = 'payment_approved') AS awaiting_scheduling, (SELECT COUNT(*) FROM requests WHERE status = 'scheduled') AS scheduled_requests, (SELECT COUNT(*) FROM purchased_packages WHERE status = 'active' AND expires_at > unixepoch()) AS active_packages, (SELECT COUNT(*) FROM package_redemptions WHERE voided_at IS NULL) AS used_sessions, (SELECT COUNT(*) FROM gift_cards WHERE status = 'active' AND expires_at > unixepoch()) AS active_gifts, (SELECT CAST(COALESCE(SUM(amount), 0) AS TEXT) FROM purchase_payments) AS confirmed_purchase_payments, (SELECT CAST(COALESCE(SUM(p.amount), 0) AS TEXT) FROM service_payments p WHERE NOT EXISTS (SELECT 1 FROM service_payment_corrections c WHERE c.payment_id = p.id)) AS recorded_service_payments, (SELECT CAST(COALESCE(SUM(price - COALESCE((SELECT SUM(p.amount) FROM service_payments p WHERE p.request_id = requests.id AND NOT EXISTS (SELECT 1 FROM service_payment_corrections c WHERE c.payment_id = p.id)), 0)), 0) AS TEXT) FROM requests WHERE status IN ('payment_approved', 'scheduled', 'completed')) AS recorded_service_balance, (SELECT CAST(COALESCE(SUM(price - confirmed_amount), 0) AS TEXT) FROM package_orders WHERE status = 'approved') AS package_balance, (SELECT CAST(COALESCE(SUM(price - confirmed_amount), 0) AS TEXT) FROM gift_orders WHERE status IN ('approved', 'issued')) AS gift_balance").first();
      const alerts = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM requests WHERE status = 'scheduled' AND scheduled_at > unixepoch() AND scheduled_at <= unixepoch() + 604800) AS upcoming_appointments, (SELECT COUNT(*) FROM purchased_packages WHERE status = 'active' AND expires_at > unixepoch() AND expires_at <= unixepoch() + 604800) AS packages_expiring_soon, (SELECT COUNT(*) FROM gift_cards WHERE status = 'active' AND expires_at > unixepoch() AND expires_at <= unixepoch() + 604800) AS gifts_expiring_soon").first();
      Object.assign(overview, alerts);
      return Response.json({ overview }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/customers") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method !== "GET") return respond("Method not allowed", 405);
      const customers = await env.DB.prepare("SELECT chat_id, MAX(created_at) AS last_activity, COUNT(*) AS request_count, (SELECT customer_phone FROM requests latest WHERE latest.chat_id = requests.chat_id AND latest.customer_phone IS NOT NULL AND latest.customer_phone != '' ORDER BY latest.id DESC LIMIT 1) AS customer_phone, (SELECT COUNT(*) FROM package_orders WHERE buyer_chat_id = requests.chat_id) AS package_order_count, (SELECT COUNT(*) FROM gift_orders WHERE buyer_chat_id = requests.chat_id) AS gift_order_count FROM requests GROUP BY chat_id ORDER BY last_activity DESC LIMIT 100").all();
      return Response.json({ customers: customers.results }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/notifications") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const notifications = await env.DB.prepare("SELECT id, chat_id, text, status, attempts, created_at FROM notification_outbox WHERE status IN ('pending', 'failed') ORDER BY id DESC LIMIT 50").all();
        return Response.json({ notifications: notifications.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "POST") return respond("Method not allowed", 405);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (payload?.confirmed !== true || !Number.isSafeInteger(payload.id) || payload.id < 1) return respond("Invalid request", 400);
      const notification = await env.DB.prepare("UPDATE notification_outbox SET status = 'pending', attempts = 0, next_attempt = unixepoch(), lease_token = NULL, lease_until = NULL WHERE id = ? AND status = 'failed' RETURNING id").bind(payload.id).first();
      if (!notification) return respond("Not found", 404);
      await deliverNotifications(env);
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/readiness") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method !== "GET") return respond("Method not allowed", 405);
      const settings = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('brand_name', 'support', 'payment', 'deposit_percent')").all();
      const values = Object.fromEntries(settings.results.map(({ key, value }) => [key, value]));
      const services = await env.DB.prepare("SELECT COUNT(*) AS count FROM services WHERE active = 1").first();
      const branches = await env.DB.prepare("SELECT COUNT(*) AS total, COALESCE(SUM(active), 0) AS active FROM branches").first();
      return Response.json({ checks: [
        { key: "brand", ready: Boolean(values.brand_name?.trim()) },
        { key: "support", ready: Boolean(values.support?.trim()) },
        { key: "payment", ready: Boolean(values.payment?.trim()) },
        { key: "deposit", ready: Boolean(values.deposit_percent && /^\d+$/.test(values.deposit_percent) && Number(values.deposit_percent) >= 1 && Number(values.deposit_percent) <= 100) },
        { key: "services", ready: services.count > 0 },
        { key: "branches", ready: branches.total === 0 || branches.active > 0 },
        { key: "gift_secret", ready: typeof env.GIFT_CODE_SECRET === "string" && env.GIFT_CODE_SECRET.length >= 32 },
      ] }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/service-branches" || url.pathname === "/api/admin/package-branches") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      const table = url.pathname === "/api/admin/service-branches" ? "services" : "package_products";
      if (request.method === "GET") {
        const products = await env.DB.prepare(`SELECT id, name, branch_ids FROM ${table} WHERE active = 1 ORDER BY id`).all();
        return Response.json({ services: products.results.map((product) => ({ ...product, branch_ids: product.branch_ids === null ? [] : JSON.parse(product.branch_ids) })) }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "PUT") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (!Number.isSafeInteger(payload?.id) || payload.id < 1 || !Array.isArray(payload.branch_ids) || payload.branch_ids.length > (table === "package_products" ? 20 : 50) || payload.branch_ids.some((id) => !Number.isSafeInteger(id) || id < 1) || new Set(payload.branch_ids).size !== payload.branch_ids.length) return respond("Invalid request", 400);
      const ids = JSON.stringify(payload.branch_ids);
      const existing = await env.DB.prepare("SELECT COUNT(*) AS count FROM branches WHERE id IN (SELECT value FROM json_each(?))").bind(ids).first();
      if (existing.count !== payload.branch_ids.length) return respond("Invalid request", 400);
      const service = await env.DB.prepare(`UPDATE ${table} SET branch_ids = ? WHERE id = ? AND active = 1 RETURNING id`).bind(payload.branch_ids.length ? ids : null, payload.id).first();
      if (!service) return respond("Not found", 404);
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/branches") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const branches = await env.DB.prepare("SELECT id, name, address, map_url, working_hours, payment, active FROM branches ORDER BY id").all();
        return Response.json({ branches: branches.results }, { headers: { "cache-control": "no-store" } });
      }
      if (!["POST", "PATCH"].includes(request.method)) return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 6000) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return respond("Invalid request", 400);
      if (request.method === "PATCH" && (!Number.isSafeInteger(payload.id) || payload.id < 1)) return respond("Invalid request", 400);
      if (request.method === "PATCH" && Object.hasOwn(payload, "active")) {
        if (![0, 1].includes(payload.active) || Object.keys(payload).length !== 2) return respond("Invalid request", 400);
        const branch = await env.DB.prepare("UPDATE branches SET active = ? WHERE id = ? RETURNING id").bind(payload.active, payload.id).first();
        if (!branch) return respond("Not found", 404);
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      }
      if (typeof payload.name !== "string" || !payload.name.trim() || payload.name.trim().length > 100 || ["address", "map_url", "working_hours", "payment"].some((field) => typeof payload[field] !== "string" || payload[field].length > 500)) return respond("Invalid request", 400);
      if (payload.map_url.trim()) {
        try { if (new URL(payload.map_url.trim()).protocol !== "https:") return respond("Invalid request", 400); } catch { return respond("Invalid request", 400); }
      }
      const values = [payload.name.trim(), payload.address.trim(), payload.map_url.trim(), payload.working_hours.trim(), payload.payment.trim()];
      if (request.method === "PATCH") {
        const branch = await env.DB.prepare("UPDATE branches SET name = ?, address = ?, map_url = ?, working_hours = ?, payment = ? WHERE id = ? RETURNING id").bind(...values, payload.id).first();
        if (!branch) return respond("Not found", 404);
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      }
      const branch = await env.DB.prepare("INSERT INTO branches (name, address, map_url, working_hours, payment) VALUES (?, ?, ?, ?, ?) RETURNING id").bind(...values).first();
      return Response.json({ id: branch.id }, { status: 201, headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/business-settings") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      const fields = { brand_name: 100, welcome_text: 1000, rules_fa: 2500, rules_en: 2500, support: 500, payment: 500, address: 500, map_url: 500, website_url: 500, channel_url: 500, social_url: 500, logo_url: 500, brand_color: 7, reminder_minutes: 5, customer_phone_policy: 8, therapist_selection: 8, business_timezone: 100 };
      if (request.method === "GET") {
        const values = await env.DB.prepare("SELECT key, value FROM settings WHERE key IN ('brand_name', 'welcome_text', 'rules_fa', 'rules_en', 'support', 'payment', 'address', 'map_url', 'website_url', 'channel_url', 'social_url', 'logo_url', 'brand_color', 'reminder_minutes', 'customer_phone_policy', 'therapist_selection', 'business_timezone')").all();
        return Response.json({ settings: Object.fromEntries(values.results.map(({ key, value }) => [key, value])) }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "PUT") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 12000) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) return respond("Invalid request", 400);
      const entries = Object.entries(payload);
      if (!entries.length || entries.length > Object.keys(fields).length) return respond("Invalid request", 400);
      for (const [key, value] of entries) {
        if (!Object.hasOwn(fields, key) || typeof value !== "string" || value.length > fields[key]) return respond("Invalid request", 400);
        if (key === "brand_color" && value.trim() && !brandTextColor(value.trim())) return respond("Invalid request", 400);
        if (key === "reminder_minutes" && (!/^\d{1,5}$/.test(value.trim()) || Number(value.trim()) > 10080)) return respond("Invalid request", 400);
        if (key === "customer_phone_policy" && !["off", "optional", "required"].includes(value.trim())) return respond("Invalid request", 400);
        if (key === "therapist_selection" && !["owner", "customer"].includes(value.trim())) return respond("Invalid request", 400);
        if (key === "business_timezone" && !validTimeZone(value.trim())) return respond("Invalid request", 400);
        if (key.endsWith("_url") && value.trim()) {
          try { if (new URL(value.trim()).protocol !== "https:") return respond("Invalid request", 400); } catch { return respond("Invalid request", 400); }
        }
      }
      const placeholders = entries.map(() => "(?, ?)").join(", ");
      await env.DB.prepare(`INSERT INTO settings (key, value) VALUES ${placeholders} ON CONFLICT(key) DO UPDATE SET value = excluded.value`).bind(...entries.flatMap(([key, value]) => [key, value.trim()])).run();
      return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/purchase-payments") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const packages = await env.DB.prepare("SELECT id, buyer_chat_id, product_name AS name, price, confirmed_amount FROM package_orders WHERE status = 'approved' AND confirmed_amount < price ORDER BY id DESC LIMIT 50").all();
        const gifts = await env.DB.prepare("SELECT id, buyer_chat_id, service_name AS name, price, confirmed_amount FROM gift_orders WHERE status IN ('approved', 'issued') AND confirmed_amount < price ORDER BY id DESC LIMIT 50").all();
        return Response.json({ packages: packages.results, gifts: gifts.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "POST") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (payload?.confirmed !== true || !["package", "gift"].includes(payload.kind) || !Number.isSafeInteger(payload.order_id) || payload.order_id < 1 || !Number.isSafeInteger(payload.amount) || payload.amount < 1 || payload.amount > 1000000000000 || typeof payload.request_key !== "string" || !/^[a-zA-Z0-9-]{16,100}$/.test(payload.request_key)) return respond("Invalid request", 400);
      try { await env.DB.prepare("INSERT INTO purchase_payments (kind, order_id, amount, request_key, recorded_by) VALUES (?, ?, ?, ?, ?)").bind(payload.kind, payload.order_id, payload.amount, payload.request_key, String(user.id)).run(); } catch { return respond("Payment cannot be recorded", 409); }
      return Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/gift-products") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const products = await env.DB.prepare(url.searchParams.get("include_inactive") === "1" ? "SELECT id, service_name, price, validity_days, activation_percent, validity_start, location_policy, active FROM gift_products ORDER BY id" : "SELECT id, service_name, price, validity_days, activation_percent, validity_start, location_policy, active FROM gift_products WHERE active = 1 ORDER BY id").all();
        return Response.json({ products: products.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "POST" && request.method !== "PATCH") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (request.method === "PATCH" && Object.hasOwn(payload ?? {}, "active")) {
        if (!Number.isSafeInteger(payload.id) || payload.id < 1 || ![0, 1].includes(payload.active) || Object.keys(payload).length !== 2) return respond("Invalid request", 400);
        const product = await env.DB.prepare("UPDATE gift_products SET active = ? WHERE id = ? RETURNING id").bind(payload.active, payload.id).first();
        if (!product) return respond("Not found", 404);
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      }
      const activationPercent = payload?.activation_percent === undefined ? 100 : payload.activation_percent;
      const validityStart = payload?.validity_start === undefined ? "claim" : payload.validity_start;
      if ((request.method === "PATCH" && (!Number.isSafeInteger(payload?.id) || payload.id < 1)) || !Number.isSafeInteger(payload?.service_id) || payload.service_id < 1 || !Number.isSafeInteger(payload.price) || payload.price < 0 || payload.price > 1000000000000 || !Number.isSafeInteger(payload.validity_days) || payload.validity_days < 1 || payload.validity_days > 3650 || !Number.isSafeInteger(activationPercent) || activationPercent < 1 || activationPercent > 100 || !["approval", "claim"].includes(validityStart)) return respond("Invalid request", 400);
      const service = await env.DB.prepare("SELECT name FROM services WHERE id = ? AND active = 1").bind(payload.service_id).first();
      if (!service) return respond("Not found", 404);
      if (request.method === "PATCH") {
        const product = await env.DB.prepare("UPDATE gift_products SET service_name = ?, price = ?, validity_days = ?, activation_percent = ?, validity_start = ? WHERE id = ? AND active = 1 RETURNING id").bind(service.name, payload.price, payload.validity_days, activationPercent, validityStart, payload.id).first();
        if (!product) return respond("Not found", 404);
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      }
      await env.DB.prepare("INSERT INTO gift_products (service_name, price, validity_days, activation_percent, validity_start) VALUES (?, ?, ?, ?, ?)").bind(service.name, payload.price, payload.validity_days, activationPercent, validityStart).run();
      return Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } });
    }
    if (url.pathname === "/api/admin/gift-cards") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const cards = await env.DB.prepare("SELECT id, service_name, created_at, expires_at, redeemed_at, status, location_policy, redeemed_location FROM gift_cards ORDER BY id DESC LIMIT 50").all();
        return Response.json({ cards: cards.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method !== "POST") return respond("Method not allowed", 405);
      if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
      let payload;
      try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
      if (payload?.action === "issue") {
        if (payload.confirmed !== true || !Number.isSafeInteger(payload.service_id) || payload.service_id < 1 || !Number.isSafeInteger(payload.validity_days) || payload.validity_days < 1 || payload.validity_days > 3650) return respond("Invalid request", 400);
        const service = await env.DB.prepare("SELECT name FROM services WHERE id = ? AND active = 1").bind(payload.service_id).first();
        if (!service) return respond("Not found", 404);
        if (payload.location_policy != null && !["all", "center", "home"].includes(payload.location_policy)) return respond("Invalid request", 400);
        const card = await issueGiftCard(env.DB, service.name, payload.validity_days, undefined, payload.location_policy ?? "all");
        return Response.json(card, { status: 201, headers: { "cache-control": "no-store" } });
      }
      if (payload?.action === "lookup") {
        const digest = await giftCodeHash(payload.code);
        if (!digest) return respond("Not found", 404);
        const card = await env.DB.prepare("SELECT service_name, expires_at, status, location_policy, redeemed_location FROM gift_cards WHERE code_hash = ?").bind(digest).first();
        if (!card) return respond("Not found", 404);
        return Response.json({ card }, { headers: { "cache-control": "no-store" } });
      }
      if (payload?.action === "redeem") {
        if (payload.confirmed !== true) return respond("Invalid request", 400);
        if (payload.location != null && !["center", "home"].includes(payload.location)) return respond("Invalid request", 400);
        const card = await redeemGiftCard(env.DB, payload.code, undefined, payload.location ?? null);
        if (!card) return respond("Not found", 404);
        return Response.json({ card }, { headers: { "cache-control": "no-store" } });
      }
      return respond("Invalid request", 400);
    }
    if (url.pathname === "/api/admin/packages") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const result = await env.DB.prepare(url.searchParams.get("include_inactive") === "1" ? "SELECT id, name, session_count, price, validity_days, max_members, activation_percent, active FROM package_products ORDER BY id" : "SELECT id, name, session_count, price, validity_days, max_members, activation_percent, active FROM package_products WHERE active = 1 ORDER BY id").all();
        return Response.json({ packages: result.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method === "POST" || request.method === "PATCH") {
        if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
        let payload;
        try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
        if (request.method === "PATCH" && Object.hasOwn(payload ?? {}, "active")) {
          if (!Number.isSafeInteger(payload.id) || payload.id < 1 || ![0, 1].includes(payload.active) || Object.keys(payload).length !== 2) return respond("Invalid request", 400);
          const product = await env.DB.prepare("UPDATE package_products SET active = ? WHERE id = ? RETURNING id").bind(payload.active, payload.id).first();
          if (!product) return respond("Not found", 404);
          return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
        }
        const name = typeof payload?.name === "string" ? payload.name.trim() : "";
        const activationPercent = payload?.activation_percent === undefined ? 100 : payload.activation_percent;
        if ((request.method === "PATCH" && (!Number.isSafeInteger(payload?.id) || payload.id < 1)) || !name || name.length > 100 || !Number.isSafeInteger(payload.session_count) || payload.session_count < 1 || payload.session_count > 1000 || !Number.isSafeInteger(payload.price) || payload.price < 0 || payload.price > 1000000000000 || !Number.isSafeInteger(payload.validity_days) || payload.validity_days < 1 || payload.validity_days > 3650 || !Number.isSafeInteger(payload.max_members) || payload.max_members < 1 || payload.max_members > 100 || !Number.isSafeInteger(activationPercent) || activationPercent < 1 || activationPercent > 100) return respond("Invalid request", 400);
        if (request.method === "PATCH") {
          const product = await env.DB.prepare("UPDATE package_products SET name = ?, session_count = ?, price = ?, validity_days = ?, max_members = ?, activation_percent = ? WHERE id = ? AND active = 1 RETURNING id").bind(name, payload.session_count, payload.price, payload.validity_days, payload.max_members, activationPercent, payload.id).first();
          if (!product) return respond("Not found", 404);
          return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
        }
        await env.DB.prepare("INSERT INTO package_products (name, session_count, price, validity_days, max_members, activation_percent) VALUES (?, ?, ?, ?, ?, ?)").bind(name, payload.session_count, payload.price, payload.validity_days, payload.max_members, activationPercent).run();
        return Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } });
      }
      return respond("Method not allowed", 405);
    }
    if (url.pathname === "/api/admin/services") {
      if (!env.BOT_TOKEN || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
      const user = await validateTelegramInitData(request.headers.get("x-telegram-init-data"), env.BOT_TOKEN);
      if (!user || String(user.id) !== String(env.ADMIN_CHAT_ID)) return respond("Unauthorized", 401);
      if (request.method === "GET") {
        const services = await env.DB.prepare(url.searchParams.get("include_inactive") === "1" ? "SELECT id, name, duration_minutes, price, home_price, center_enabled, active FROM services ORDER BY id" : "SELECT id, name, duration_minutes, price, home_price, center_enabled, active FROM services WHERE active = 1 ORDER BY id").all();
        return Response.json({ services: services.results }, { headers: { "cache-control": "no-store" } });
      }
      if (request.method === "POST") {
        if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
        let payload;
        try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
        const name = typeof payload?.name === "string" ? payload.name.trim() : "";
        if (!name || name.length > 100 || !Number.isSafeInteger(payload.duration_minutes) || payload.duration_minutes < 1 || payload.duration_minutes > 1440 || !Number.isSafeInteger(payload.price) || payload.price < 0 || payload.price > 1000000000000) return respond("Invalid request", 400);
        await env.DB.prepare("INSERT INTO services (name, duration_minutes, price) VALUES (?, ?, ?)").bind(name, payload.duration_minutes, payload.price).run();
        return Response.json({ ok: true }, { status: 201, headers: { "cache-control": "no-store" } });
      }
      if (request.method === "PATCH") {
        if (Number(request.headers.get("content-length") || 0) > 4096) return respond("Payload too large", 413);
        let payload;
        try { payload = await request.json(); } catch { return respond("Invalid request", 400); }
        if (!payload || typeof payload !== "object" || Array.isArray(payload) || !Number.isSafeInteger(payload.id) || payload.id < 1) return respond("Invalid request", 400);
        const updates = Object.keys(payload).filter((key) => key !== "id");
        if (!updates.length || updates.some((key) => !["name", "duration_minutes", "price", "home_price", "center_enabled", "active"].includes(key))) return respond("Invalid request", 400);
        if (Object.hasOwn(payload, "name") && (typeof payload.name !== "string" || !payload.name.trim() || payload.name.trim().length > 100)) return respond("Invalid request", 400);
        if (Object.hasOwn(payload, "duration_minutes") && (!Number.isSafeInteger(payload.duration_minutes) || payload.duration_minutes < 1 || payload.duration_minutes > 1440)) return respond("Invalid request", 400);
        if (Object.hasOwn(payload, "price") && (!Number.isSafeInteger(payload.price) || payload.price < 0 || payload.price > 1000000000000)) return respond("Invalid request", 400);
        if (Object.hasOwn(payload, "home_price") && payload.home_price !== null && (!Number.isSafeInteger(payload.home_price) || payload.home_price < 0 || payload.home_price > 1000000000000)) return respond("Invalid request", 400);
        if (Object.hasOwn(payload, "center_enabled") && ![0, 1].includes(payload.center_enabled)) return respond("Invalid request", 400);
        if (Object.hasOwn(payload, "active") && ![0, 1].includes(payload.active)) return respond("Invalid request", 400);
        const assignments = updates.map((key) => `${key} = ?`).join(", ");
        const service = await env.DB.prepare(`UPDATE services SET ${assignments} WHERE id = ? RETURNING id`).bind(...updates.map((key) => key === "name" ? payload[key].trim() : payload[key]), payload.id).first();
        if (!service) return respond("Not found", 404);
        return Response.json({ ok: true }, { headers: { "cache-control": "no-store" } });
      }
      return respond("Method not allowed", 405);
    }
    if (url.pathname !== "/webhook" || request.method !== "POST") return respond("Not found", 404);
    if (!env.BOT_TOKEN || !env.WEBHOOK_SECRET || !env.ADMIN_CHAT_ID || !env.DB) return respond("Service unavailable", 503);
    if (request.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) return respond("Unauthorized", 401);
    try {
      const update = await request.json();
      if (update.message) await receiveMessage(env, update.message);
      else if (update.callback_query) await receiveCallback(env, update.callback_query);
      return respond("ok");
    } catch {
      return respond("Processing failed", 500);
    }
  },
};
import { validateTelegramInitData } from "./telegram-auth.js";
import { dashboardHtml } from "./dashboard.js";
import { branchDashboardHtml } from "./branch-dashboard.js";
import { customerDashboardHtml } from "./customer-dashboard.js";
import { claimGiftOrder, giftCodeHash, issueGiftCard, redeemGiftCard } from "./gift-cards.js";

