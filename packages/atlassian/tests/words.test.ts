// How a line of these workers says a name and a text it has no room for. Where such a text is cut is
// `person-approval/line`'s.
import assert from "node:assert/strict";

import { test } from "vitest";

import { cut, quoted } from "../src/words.ts";

test("a text is cut where it can be seen, and a short one stands whole", () => {
  assert.equal(quoted("The roof leaks", 60), '"The roof leaks"');
  assert.equal(quoted("The roof leaks in winter", 12), '"The roof …"');
  assert.equal(cut("The roof leaks", 60), '"The roof leaks"');
  assert.equal(
    cut("The roof leaks in winter", 12),
    '"The roof …" (24 characters)'
  );
});

const HOST = "https://login.example.com.other.example.org/x";
test("a text is never cut inside an address, and says that a link follows", () => {
  assert.equal(
    cut(`Sign in to our timesheets here (${HOST}) by Friday`, 50),
    '"Sign in to our timesheets here…" (88 characters, a link follows)'
  );
  // As Service Management's own texts have it.
  assert.equal(
    cut(`Sign in: [our timesheets|${HOST}]`, 40),
    '"Sign in: [our timesheets…" (71 characters, a link follows)'
  );
  assert.equal(
    cut(`${"The roof leaks. ".repeat(6)}${HOST} and ${HOST}`, 30),
    `"The roof leaks. The roof le…" (${96 + 2 * HOST.length + 5} characters, 2 links follow)`
  );
  assert.equal(quoted(`See ${HOST} now`, 30), '"See…"');
});

test("a name that starts with a word that may be a host is cut in it, a text is not", () => {
  const name = "quarterly.report.final.pdf";
  assert.equal(quoted(name, 14), '"quarterly.r…"');
  assert.equal(cut(name, 14), '"…" (26 characters)');
});

test("what nobody sees in a text takes the room its number does", () => {
  assert.equal(quoted("The\u200B roof", 13), '"The\\u200b …"');
});
