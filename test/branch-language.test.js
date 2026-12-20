import assert from "node:assert/strict";
import { createContext, runInContext } from "node:vm";
import { test } from "node:test";
import { branchDashboardHtml } from "../src/branch-dashboard.js";

function openBranchPage(href, storage) {
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, { value: "", textContent: "", addEventListener(name, callback) { this[name] = callback; } });
    return elements.get(selector);
  };
  const createElement = (tagName) => ({ tagName, textContent: "", children: [], append(...children) { this.children.push(...children); }, addEventListener(name, callback) { this[name] = callback; } });
  const document = { title: "", documentElement: { lang: "fa", dir: "rtl" }, querySelector: element, createElement };
  const location = { href };
  const script = branchDashboardHtml.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
  const context = createContext({ document, location, window: {}, URL, localStorage: storage, fetch: () => new Promise(() => {}) });
  runInContext(script, context);
  return { document, element, location, context };
}

test("branch dashboard restores language and translates request controls", () => {
  const values = new Map([["branch_ui_language", "en"]]);
  const page = openBranchPage("https://example.test/branch-app", { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) });
  assert.equal(page.document.documentElement.dir, "ltr");
  assert.equal(page.element("#refresh").textContent, "Show requests");
  assert.equal(runInContext("t('فیش و مبلغ را بررسی و تأیید کرده‌اید؟')", page.context), "Have you checked and approved the receipt and amount?");
  assert.equal(runInContext("locale", page.context), "en-US");
  const select = page.element("#branch-language");
  select.value = "fa";
  select.change();
  assert.equal(values.get("branch_ui_language"), "fa");
  assert.equal(new URL(page.location.href).searchParams.get("lang"), "fa");
});

test("branch language selection works when storage is unavailable", () => {
  const storage = { getItem() { throw Error("unavailable"); }, setItem() { throw Error("unavailable"); } };
  const page = openBranchPage("https://example.test/branch-app?lang=en", storage);
  assert.equal(page.document.documentElement.lang, "en");
  assert.equal(runInContext("locale", page.context), "en-US");
  page.element("#branch-language").value = "fa";
  assert.doesNotThrow(() => page.element("#branch-language").change());
  assert.equal(new URL(page.location.href).searchParams.get("lang"), "fa");
});

test("branch payment and therapist controls use the selected language", () => {
  const page = openBranchPage("https://example.test/branch-app?lang=en", { getItem: () => null, setItem() {} });
  runInContext("var parent = document.createElement('div'); appendServicePayments(parent, { location: 'home', base_price: 1000, travel_cost: null, status: 'awaiting_quote' }, '/api/branch/service-payments')", page.context);
  const parent = runInContext("parent", page.context);
  assert.match(parent.children[0].textContent, /base price: 1,000 tomans/);
  assert.equal(parent.children[1].children[0].textContent, "Travel cost in tomans");
  assert.equal(parent.children[1].children[1].textContent, "Send quote");
  assert.equal(parent.children[2].children[0].textContent, "Therapist and history");
  assert.equal(runInContext("paymentText('ثبت پرداخت','Record payment')", page.context), "Record payment");
});
