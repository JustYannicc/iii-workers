// A service's name follows no article connect writes for it: "a Exa key" is wrong and "an Uber
// account" would be too, and which one fits depends on how the name is said, which connect does not
// know. So no sentence of connect's, in its phrases or on its page, puts "a" or "an" right before a
// service's or a suite's name; it says "your Exa key" or names it without one.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");

/** Every source file under `dir`, recursively. */
const sourcesIn = (dir: string): string[] =>
  readdirSync(path.join(ROOT, dir), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.tsx?$/u.test(entry.name))
    .map((entry) => path.join(entry.parentPath, entry.name));

/** "a {{service}}", "An {{suite2}}" in a phrase; "a ${suite.name}", "an ${name}" on the page. */
const ARTICLE_BEFORE_NAME =
  /\b[Aa]n? (?:\{\{(?:service|suite)\d*\}\}|\$\{(?:[\w.]*\.)?name\})/u;

test("no phrase or page sentence of connect's puts an article before a service's name", () => {
  const found = [...sourcesIn("src/phrases"), ...sourcesIn("ui/src")].flatMap(
    (file) =>
      readFileSync(file, "utf-8")
        .split("\n")
        .flatMap((line, at) =>
          ARTICLE_BEFORE_NAME.test(line)
            ? [`${path.relative(ROOT, file)}:${at + 1}: ${line.trim()}`]
            : []
        )
  );
  assert.deepEqual(found, []);
});

/** A page template's placeholder, as its source spells it: `$` and the braces around `name`. */
const placeholder = (name: string): string => ["$", "{", name, "}"].join("");

test("the check finds an article before a name, in a phrase and on the page", () => {
  for (const line of [
    '"steps.removed": "A {{service}} account was removed.",',
    `return You saved a ${placeholder("suite.name")} key here before.`,
    `(name) => That is not an ${placeholder("name")} site.`,
  ]) {
    assert.equal(ARTICLE_BEFORE_NAME.test(line), true, line);
  }
  for (const line of [
    '"steps.removed": "One of your {{service}} accounts was removed.",',
    `return You saved your ${placeholder("suite.name")} key here before.`,
    `a ${placeholder("count")} more`,
  ]) {
    assert.equal(ARTICLE_BEFORE_NAME.test(line), false, line);
  }
});
