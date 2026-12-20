import assert from "node:assert/strict";
import { createContext, runInContext } from "node:vm";
import { test } from "node:test";
import { customerDashboardHtml } from "../src/customer-dashboard.js";

function openCustomerPage(storage) {
  const elements = new Map();
  const translated = [{ dataset: { i18n: "title" }, textContent: "" }, { dataset: { i18n: "therapist" }, textContent: "" }];
  const policies = [{ hidden: true, text: { textContent: "" }, querySelector() { return this.text; } }];
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, { value: "", removeAttribute(name) { delete this[name]; }, addEventListener(name, callback) { ((this.listeners ??= {})[name] ??= []).push(callback); }, dispatch(name) { for (const callback of this.listeners[name] ?? []) callback({ target: this }); } });
    return elements.get(selector);
  };
  const document = { title: "", documentElement: { lang: "fa", dir: "rtl" }, querySelector: element, querySelectorAll(selector) { return selector === "[data-i18n]" ? translated : selector === "[data-rules]" ? policies : []; } };
  const script = customerDashboardHtml.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
  const context = createContext({ document, window: {}, URL, localStorage: storage, fetch: () => new Promise(() => {}) });
  runInContext(script, context);
  return { document, element, translated, policies, context };
}

test("customer language is restored and changing it persists", () => {
  const values = new Map([["massage-assistant-language", "en"]]);
  const storage = { getItem: (key) => values.get(key), setItem: (key, value) => values.set(key, value) };
  const page = openCustomerPage(storage);
  assert.equal(page.document.documentElement.lang, "en");
  assert.equal(page.document.documentElement.dir, "ltr");
  assert.equal(page.translated[1].textContent, "Preferred therapist");
  const selector = page.element("#language");
  selector.value = "fa";
  selector.dispatch("change");
  assert.equal(values.get("massage-assistant-language"), "fa");
  assert.equal(page.document.documentElement.dir, "rtl");
});

test("policies display the selected translation and identify a fallback", () => {
  const page = openCustomerPage({ getItem: () => null, setItem() {} });
  runInContext("catalog = { rules: { fa: 'قوانین', en: '' } }; language = 'en'; updateRules()", page.context);
  assert.equal(page.policies[0].hidden, false);
  assert.equal(page.policies[0].text.textContent, "Available in Persian:\nقوانین");
  runInContext("catalog.rules.en = 'Policies'; updateRules()", page.context);
  assert.equal(page.policies[0].text.textContent, "Policies");
});

test("branch information shows text safely and links only to HTTPS maps", () => {
  const page = openCustomerPage({ getItem: () => null, setItem() {} });
  page.element("#branch").value = "1";
  runInContext("catalog = { branches: [{ id: 1, name: 'Branch', address: '<script>bad</script>', working_hours: '9–5', map_url: 'https://example.test/map' }] }; language = 'en'; branchDetails()", page.context);
  assert.ok(page.element("#branch-details-text").textContent.includes("<script>bad</script>"));
  assert.equal(page.element("#branch-map").href, "https://example.test/map");
  assert.equal(page.element("#branch-map").hidden, false);
  runInContext("catalog.branches[0].map_url = 'javascript:alert(1)'; branchDetails()", page.context);
  assert.equal(page.element("#branch-map").hidden, true);
  assert.equal(page.element("#branch-map").href, undefined);
});

test("home service is offered only when a base price is configured", () => {
  const page = openCustomerPage({ getItem: () => null, setItem() {} });
  page.element("#service").value = "1";
  runInContext("catalog = { services: [{ id: 1, home_price: null }] }; updateLocation()", page.context);
  assert.equal(page.element("#location-field").hidden, true);
  runInContext("catalog.services[0].home_price = 0; updateLocation()", page.context);
  assert.equal(page.element("#location-field").hidden, false);
  assert.equal(page.element("#location").value, "center");
  runInContext("catalog.services[0].center_enabled = 0; updateLocation()", page.context);
  assert.equal(page.element("#location-field").hidden, true);
  assert.equal(page.element("#location").value, "home");
  assert.equal(page.element("#location-center").disabled, true);
});

test("customer page works when storage is unavailable", () => {
  const page = openCustomerPage({ getItem() { throw Error("storage unavailable"); }, setItem() { throw Error("storage unavailable"); } });
  const selector = page.element("#language");
  selector.value = "en";
  assert.doesNotThrow(() => selector.dispatch("change"));
  assert.equal(page.document.documentElement.lang, "en");
});
