import assert from "node:assert/strict";
import test from "node:test";
import { normalizeAdminTheme, resolveAdminTheme } from "./admin-theme.ts";

test("normalizeAdminTheme falls back to system for unknown values", () => {
  assert.equal(normalizeAdminTheme("light"), "light");
  assert.equal(normalizeAdminTheme("dark"), "dark");
  assert.equal(normalizeAdminTheme("system"), "system");
  assert.equal(normalizeAdminTheme("neon"), "system");
  assert.equal(normalizeAdminTheme(null), "system");
  assert.equal(normalizeAdminTheme(undefined), "system");
});

test("resolveAdminTheme resolves explicit modes deterministically", () => {
  assert.equal(resolveAdminTheme("light"), "light");
  assert.equal(resolveAdminTheme("dark"), "dark");
  assert.equal(resolveAdminTheme("system"), "light");
});
