import assert from "node:assert/strict";
import { test } from "node:test";

import { entries, problems, tables } from "./upstream-ledger.ts";

const doc = (body: string) =>
  `# Upstream\n\n<!-- pnpm upstream: from here -->\n<!-- pnpm upstream: to here -->\n\n${body}`;

await test("every heading after the tables is an entry with its status", () => {
  const list = entries(
    doc(
      "## To iii\n\n### A delay on delivery\n\nStatus: **issue** to iii-hq/workers (`queue`).\n\nText.\n\n### No status\n\nText.\n"
    )
  );
  assert.deepEqual(
    list.map((entry) => [entry.title, entry.status]),
    [
      ["A delay on delivery", "issue"],
      ["No status", undefined],
    ]
  );
  assert.match(problems(list)[0] ?? "", /No status.*Status: \*\*/u);
});

await test("a filed entry needs its link and the thread that looks after it", () => {
  const without = entries(
    doc("### Token by reference\n\nStatus: **filed** somewhere.\n")
  );
  assert.equal(problems(without).length, 2);
  const filed = entries(
    doc(
      "### Token by reference\n\nStatus: **filed** [iii-hq/workers#2110](https://github.com/iii-hq/workers/pull/2110), open; thread: Move GitHub to iii.\n"
    )
  );
  assert.deepEqual(problems(filed), []);
  const block = tables(filed);
  assert.match(block, /\| Filed \| 1 \|/u);
  assert.match(
    block,
    /\| \[iii-hq\/workers#2110\]\(https:\/\/github\.com\/iii-hq\/workers\/pull\/2110\) \| \[Token by reference\]\(#token-by-reference\) \| open \| Move GitHub to iii \|/u
  );
});

await test("an unknown status word is no status", () => {
  const list = entries(doc("### Something\n\nStatus: **maybe** later.\n"));
  assert.equal(list[0]?.status, undefined);
});
