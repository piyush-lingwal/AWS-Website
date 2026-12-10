// Run with:  npm test
import test from "node:test";
import assert from "node:assert/strict";
import { cleanFullName, formatFullName } from "../../lib/names.ts";
import * as utils from "../../lib/utils.ts";

test("formatFullName title-cases words, hyphens, dots and apostrophes", () => {
  assert.equal(formatFullName("RAWAT"), "Rawat");
  assert.equal(formatFullName("mary-jane o'connor"), "Mary-Jane O'Connor");
  assert.equal(formatFullName("a.p.j. abdul kalam"), "A.P.J. Abdul Kalam");
  assert.equal(formatFullName(""), "");
});

test("formatFullName keeps spacing while typing", () => {
  assert.equal(formatFullName("piyush "), "Piyush ");
});

test("cleanFullName trims and collapses spaces", () => {
  assert.equal(cleanFullName("  piyush   KUMAR rawat "), "Piyush Kumar Rawat");
  assert.equal(cleanFullName(""), "");
});

test("lib/utils still re-exports the name helpers", () => {
  assert.equal(utils.formatFullName, formatFullName);
  assert.equal(utils.cleanFullName, cleanFullName);
});
