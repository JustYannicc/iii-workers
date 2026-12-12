// The README's list of defaults is the settings' own: a default that changes without it fails.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { defaultsMarkdown, END, START } from "../src/defaults-doc.ts";

await test("the README lists exactly the settings' defaults (node scripts/defaults.ts writes it)", () => {
  const readme = readFileSync(
    new URL("../README.md", import.meta.url),
    "utf-8"
  );
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  assert.ok(start !== -1 && end !== -1, "the README has the defaults section");
  assert.equal(readme.slice(start, end + END.length), defaultsMarkdown());
});
