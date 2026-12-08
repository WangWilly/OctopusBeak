import assert from "node:assert/strict";
import test from "node:test";
import { normalizeCaptchaText } from "./captcha-text.ts";

test("normalizeCaptchaText keeps only alphanumeric characters, uppercased", () => {
  assert.equal(normalizeCaptchaText("aB1-2 c\n"), "AB12C");
  assert.equal(normalizeCaptchaText(""), "");
  assert.equal(normalizeCaptchaText("!@#$"), "");
});

test("normalizeCaptchaText enforces a digits-only answer for digit challenges", () => {
  assert.equal(normalizeCaptchaText("2O-3 eight", "digits"), "23");
});
