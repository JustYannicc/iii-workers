import assert from "node:assert/strict";
import { test } from "node:test";

import { entries, problems, tables } from "./upstream-ledger.ts";

// Samples that check:public would refuse are assembled at run time, as in check-public.test.ts.
const j = (...parts: string[]) => parts.join("");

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

await test("a filed entry needs its link, and gives its state", () => {
  const without = entries(
    doc("### Token by reference\n\nStatus: **filed** somewhere.\n")
  );
  assert.equal(problems(without).length, 1);
  const filed = entries(
    doc(
      "### Token by reference\n\nStatus: **filed** [iii-hq/workers#2110](https://github.com/iii-hq/workers/pull/2110), open.\n"
    )
  );
  assert.deepEqual(problems(filed), []);
  const block = tables(filed);
  assert.match(block, /\| Filed \| 1 \|/u);
  assert.match(
    block,
    /\| \[iii-hq\/workers#2110\]\(https:\/\/github\.com\/iii-hq\/workers\/pull\/2110\) \| \[Token by reference\]\(#token-by-reference\) \| open \|/u
  );
  assert.doesNotMatch(block, /Looked after/u);
});

await test("a status line that says who looks after it, or when it goes out, is refused", () => {
  for (const line of [
    j(
      "Status: **filed** [iii-hq/workers#2110](https://github.com/iii-hq/workers/pull/2110), open; thr",
      "ead: Move GitHub to iii."
    ),
    j("Status: **pr** to iii-hq/iii, looked", " after by someone."),
    j(
      "Status: **pr** to iii-hq/iii; filing waits for the ledger dis",
      "patcher."
    ),
  ]) {
    assert.equal(
      problems(entries(doc(`### A thing\n\n${line}\n`))).length,
      1,
      line
    );
  }
});

await test("an unknown status word is no status", () => {
  const list = entries(doc("### Something\n\nStatus: **maybe** later.\n"));
  assert.equal(list[0]?.status, undefined);
});
