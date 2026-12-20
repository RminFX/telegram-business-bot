import assert from "node:assert/strict";
import { brandTextColor } from "../src/branding.js";

assert.equal(brandTextColor("#000000"), "#ffffff");
assert.equal(brandTextColor("#ffffff"), "#000000");
assert.equal(brandTextColor("#ff0000"), "#000000");
assert.equal(brandTextColor("url(javascript:alert(1))"), null);
assert.equal(brandTextColor("#fff"), null);
