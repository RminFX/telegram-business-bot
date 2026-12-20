import assert from "node:assert/strict";
import { createContext, runInContext } from "node:vm";
import { test } from "node:test";
import { adminLanguageScript } from "../src/admin-language-client.js";
import { dashboardHtml } from "../src/dashboard.js";
import { packageTherapistsScript } from "../src/package-therapists-client.js";

function openAdminPage(href, storage) {
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, { value: "", textContent: "", children: [], append(...items) { this.children.push(...items); }, replaceChildren() { this.children = []; }, removeAttribute(name) { delete this[name]; }, addEventListener(name, callback) { this[name] = callback; } });
    return elements.get(selector);
  };
  const translatable = [{ childNodes: [{ nodeType: 3, nodeValue: "درخواست‌ها" }] }, { childNodes: [{ nodeType: 3, nodeValue: "متن اختصاصی مشتری" }] }];
  const createElement = (tagName) => ({ tagName, textContent: "", children: [], append(...items) { this.children.push(...items); }, replaceChildren() { this.children = []; }, addEventListener(name, callback) { this[name] = callback; } });
  const document = { title: "", documentElement: { lang: "fa", dir: "rtl" }, querySelector: element, querySelectorAll: () => translatable, createElement, createTextNode: (text) => ({ textContent: text }) };
  const location = { href };
  const context = createContext({ document, location, localStorage: storage, URL });
  runInContext(adminLanguageScript, context);
  return { document, element, location, translatable, context };
}

test("admin navigation language is restored without translating user content", () => {
  const values = new Map([["admin_ui_language", "en"]]);
  const page = openAdminPage("https://example.test/app", { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) });
  assert.equal(page.document.documentElement.dir, "ltr");
  assert.equal(page.translatable[0].childNodes[0].nodeValue, "Requests");
  assert.equal(page.translatable[1].childNodes[0].nodeValue, "متن اختصاصی مشتری");
  assert.match(page.element("#admin-language-note").textContent, /still in Persian/);
  page.element("#admin-language").value = "fa";
  page.element("#admin-language").change();
  assert.equal(values.get("admin_ui_language"), "fa");
  assert.equal(new URL(page.location.href).searchParams.get("lang"), "fa");
});

test("admin language remains usable without local storage", () => {
  const storage = { getItem() { throw Error("unavailable"); }, setItem() { throw Error("unavailable"); } };
  const page = openAdminPage("https://example.test/app?lang=en", storage);
  assert.equal(page.document.documentElement.lang, "en");
  page.element("#admin-language").value = "fa";
  assert.doesNotThrow(() => page.element("#admin-language").change());
  assert.equal(new URL(page.location.href).searchParams.get("lang"), "fa");
});

test("English request list includes translated receipt controls and amounts", async () => {
  const page = openAdminPage("https://example.test/app?lang=en", { getItem: () => null, setItem() {} });
  page.context.api = async () => ({ requests: [{ id: 3, service_name: "Massage", status: "pending_review", branch_name: "Main", chat_id: "55", preferred_time: "Friday", price: 1000, deposit_amount: 500, receipt_version: 1, schedule_version: 0 }] });
  page.context.status = page.element("#status");
  page.context.appendServicePayments = () => {};
  const source = dashboardHtml.match(/^async function refreshRequests\(\).*$/m)?.[0];
  assert.ok(source);
  runInContext(source, page.context);
  await runInContext("refreshRequests()", page.context);
  const details = page.element("#requests").children[0].children[0];
  assert.match(details.children[0].textContent, /Request 3 — Massage — Receipt under review/);
  assert.match(details.children[1].textContent, /Price: 1,000 tomans/);
  assert.equal(details.children[3].textContent, "Send receipt to chat");
  assert.equal(details.children[4].textContent, "Approve payment");
});

test("English package wizard preserves the values submitted to the API", async () => {
  const page = openAdminPage("https://example.test/app?lang=en", { getItem: () => null, setItem() {} });
  let submitted;
  page.context.api = async (path, options) => { submitted = { path, body: JSON.parse(options.body) }; };
  page.context.refreshPackages = async () => {};
  page.context.status = page.element("#status");
  for (const pattern of [/^const packageFields=.*$/m, /^packageFields\.push\(.*$/m]) {
    const source = dashboardHtml.match(pattern)?.[0];
    assert.ok(source);
    runInContext(source, page.context);
  }
  assert.equal(page.element("#package-label").textContent, "Step 1 of 6 — Package name");
  const form = page.element("#package-form");
  for (const value of ["Relax", "4", "1000", "60", "2", "50"]) {
    page.element("#package-value").value = value;
    await form.submit({ preventDefault() {} });
  }
  assert.equal(page.element("#package-label").textContent, "Review package");
  await form.submit({ preventDefault() {} });
  assert.equal(submitted.path, "/api/admin/packages");
  assert.deepEqual(submitted.body, { name: "Relax", session_count: 4, price: 1000, validity_days: 60, max_members: 2, activation_percent: 50 });
});

test("English package restrictions retain the selected therapist IDs", async () => {
  const page = openAdminPage("https://example.test/app?lang=en", { getItem: () => null, setItem() {} });
  let saved;
  page.context.status = page.element("#status");
  page.context.api = async (path, options) => {
    if (options) { saved = { path, payload: JSON.parse(options.body) }; return {}; }
    return { therapists: [{ id: 4, name: "Alex", active: 1 }], products: [{ id: 8, name: "Package", therapist_ids: [4] }] };
  };
  runInContext(packageTherapistsScript, page.context);
  await page.element("#package-therapists-load").click();
  const form = page.element("#package-therapists-list").children[0].children[1];
  assert.equal(form.children[1].textContent, "Save");
  await form.submit({ preventDefault() {} });
  assert.equal(saved.path, "/api/admin/package-therapists");
  assert.deepEqual(saved.payload, { id: 8, therapist_ids: [4] });
  assert.equal(page.element("#status").textContent, "Package restrictions saved.");
});

test("English branch form saves branch data without translating its values", async () => {
  const page = openAdminPage("https://example.test/app?lang=en", { getItem: () => null, setItem() {} });
  let saved;
  const form = page.element("#branch-create");
  form.reset = () => {};
  page.context.status = page.element("#status");
  page.context.api = async (path, options) => {
    if (options) { saved = { path, payload: JSON.parse(options.body) }; return {}; }
    return { branches: [] };
  };
  const source = dashboardHtml.match(/^function branchForm\(.*$/m)?.[0];
  assert.ok(source);
  runInContext(source, page.context);
  assert.equal(form.children[0].textContent, "Branch name");
  form.children[0].children[0].value = "شعبه شرق";
  form.children[1].children[0].value = "آدرس مشتری";
  await form.submit({ preventDefault() {} });
  assert.equal(saved.path, "/api/admin/branches");
  assert.equal(saved.payload.name, "شعبه شرق");
  assert.equal(saved.payload.address, "آدرس مشتری");
  assert.equal(page.element("#status").textContent, "Branch saved.");
});
