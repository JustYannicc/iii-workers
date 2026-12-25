// A long text is searched for names and issues up to a length, quickly whatever is in it, and the line
// says that the rest was not.
import assert from "node:assert/strict";

import { test } from "vitest";

import {
  describeCommentIssueAny,
  describeCreateMrAny,
} from "../src/contracts.ts";
import { lineOf } from "./change.ts";

const LONG = 200_000;
/** A line is written in a few milliseconds; this is far above that, and far below what a scan of all took. */
const SOON = 1000;
const openWith = async (description: string) =>
  await lineOf(describeCreateMrAny, {
    description,
    project: "team/engine",
    source_branch: "fix",
    title: "Fix",
  });

const REPEATED = {
  blanks: `fixes #1${" ".repeat(LONG)}x`,
  dots: `@a${".".repeat(LONG)}b`,
  "dots in the part that is searched": `@a${".".repeat(9000)}b ${"x ".repeat(LONG / 2)}`,
  issues: `fixes ${"#1 ".repeat(LONG / 3)}`,
  mentions: "@ada-123 ".repeat(LONG / 9),
  "numbered characters": "&#46;".repeat(LONG / 5),
  prose: "It starts in half the time now, see the notes. ".repeat(LONG / 47),
} as const;
for (const [what, text] of Object.entries(REPEATED)) {
  test(`a text of 200,000 characters of ${what} is said soon`, async () => {
    const start = performance.now();
    const line = await openWith(text);
    assert.ok(performance.now() - start < SOON);
    // So many dots are no name anybody could read: refused, and as soon.
    assert.match(line, /maybe others|may tell people|will be refused/iu);
  });
}

test("names and issues within the length are found, and a line says there may be more", async () => {
  const text = `cc @ada, closes #4. ${"More words. ".repeat(2000)} cc @grace, closes #5`;
  const line = await openWith(text);
  assert.match(line, /may close #4, maybe more[.,] /iu);
  assert.match(
    line,
    /Tells @ada(?:, watchers)?, maybe others(?: its long text names)?\. /iu
  );
});

test("a name is never cut in the middle where the search ends", async () => {
  const line = await lineOf(describeCommentIssueAny, {
    body: `${"x ".repeat(4997)}@grace-hopper and more`,
    iid: 3,
    project: "team/engine",
    title_now: "Broken",
  });
  assert.doesNotMatch(line, /@gr/u);
  assert.match(line, /maybe others its long text names/u);
});

test("a text within the length is searched whole, and nothing more is said", async () => {
  const line = await openWith(`${"More words. ".repeat(800)}cc @grace`);
  assert.match(line, /Tells @grace/u);
  assert.doesNotMatch(line, /maybe/u);
});

test("a name with many dashes in a row is shown with all of them", async () => {
  const line = await openWith("cc @ada---------x");
  assert.match(line, /Tells @ada-{9}x/u);
});
