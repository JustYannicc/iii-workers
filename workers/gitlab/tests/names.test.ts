// Names and texts as a line shows them: nothing in one is unseen, or reads as a word of the line.
import assert from "node:assert/strict";

import { quotedText } from "person-approval/line";
import { test } from "vitest";

import {
  describeCommitFilesAny,
  describeCreateIssueAny,
  describeMergeMrAny,
} from "../src/contracts.ts";
import { quoted, whole } from "../src/words.ts";
import { lineOf } from "./change.ts";

const UNSEEN = [
  "\u034F",
  "\u00A0",
  "\u00AD",
  "\u115F",
  "\u200B",
  "\u200D",
  "\u202E",
  "\u202F",
  "\u2800",
  "\u3000",
  "\u3164",
  "\uFE00",
  "\uFE0F",
  "\uFEFF",
  "\u{E0041}",
] as const;
for (const character of UNSEEN) {
  const code = (character.codePointAt(0) ?? 0).toString(16);
  test(`U+${code} in a name is shown by its number`, async () => {
    assert.equal(
      whole(`a${character}b.ts`),
      `"a\\u${code.length > 4 ? `{${code}}` : code.padStart(4, "0")}b.ts"`
    );
    const line = await lineOf(describeCommitFilesAny, {
      actions: [{ action: "delete", file_path: `src/a${character}b.ts` }],
      branch: "main",
      message: "Drop it",
      project: "team/engine",
    });
    assert.ok(!line.includes(character));
  });
}

test("a plain blank in a name stays one", () => {
  assert.equal(whole("Q3 plan.md"), '"Q3 plan.md"');
});

test("emoji in a text stay whole, and what they are made of is shown in a title and anywhere else", async () => {
  const family = "👩‍👩‍👧 and ❤️";
  assert.equal(quoted(family, 60, quotedText), `"${family}"`);
  assert.equal(quoted("a\u200Db\uFE0F", 60, quotedText), '"a\\u200db\\ufe0f"');
  assert.match(
    await lineOf(describeCreateIssueAny, {
      description: family,
      project: "team/engine",
      title: "\u2764\uFE0F",
    }),
    /"❤\\ufe0f".*👩‍👩‍👧 and ❤️/u
  );
});

test("a name that ends like a sentence keeps its quotes", async () => {
  const line = await lineOf(describeMergeMrAny, {
    checks: "passed",
    iid: 12,
    into: "now.",
    project: "team/engine",
    remove_source_branch: true,
    title_now: "Fix",
  });
  assert.match(line, / into "now\." now, /u);
});

test("a name of one word keeps its quotes, so it is no word of the line", async () => {
  const files = ["a.ts", "b.ts", "everything", "nothing"].map((name) => ({
    action: "delete" as const,
    file_path: `infrastructure/production/eu-central-1/network/${name}`,
  }));
  const commit = await lineOf(describeCommitFilesAny, {
    actions: files,
    branch: "now",
    message: "Drop what nobody uses any more since the network moved",
    project: "team/engine",
  });
  assert.match(commit, /delete a\.ts, b\.ts, "everything", "nothing"\. /u);
  assert.match(commit, /@"now" in |to "now" of /u);
  const merge = await lineOf(describeMergeMrAny, {
    checks: "passed",
    iid: 12,
    into: "now",
    project: "team/engine",
    remove_source_branch: true,
    title_now: "Fix",
  });
  assert.match(merge, / into "now" now, /u);
});
