import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { register, registrationContract } from "../src/contracts.ts";
import { defineSite } from "../src/site.ts";
import { withWebSessions } from "../src/testing.ts";

const desk = {
  endpoints: [],
  id: "desk",
  name: "Desk",
  origins: ["https://desk.example.org"],
  pages: ["/"],
  signed_in: { css: ".account", path: "/" },
};
const acts = { "club::desk::check-in": ["Check-in"] };
const pinned = { owners: { desk: "club" }, worker: "club" };

test("acts requires contract 8 even with fragments, and uses the pinned owner's functions", async ({
  onTestFinished,
}) => {
  assert.equal(registrationContract(desk), 3);
  assert.equal(registrationContract({ ...desk, fragments: [] }), 7);
  assert.equal(registrationContract({ ...desk, acts, fragments: [] }), 8);
  const h = await withWebSessions(defineSite({ ...desk, acts }), {}, pinned);
  onTestFinished(h.close);
  const old = await h.run(call(register, { ...desk, acts, contract: 7 }));
  assert.ok(old._tag === "Failure" && old.failure._tag === "NotAllowed");
  assert.match(old.failure.reason, /contract 7/u);
});

for (const [why, fn, labels] of [
  ["the site id instead of its owner", "desk::enter", ["Enter"]],
  ["another worker", "clubs::enter", ["Enter"]],
  ["no function", "club::", ["Enter"]],
  ["no spellings", "club::enter", []],
  ["an empty spelling", "club::enter", ["Enter", ""]],
  ["only spaces", "club::enter", ["   "]],
  ["a control character", "club::enter", ["Enter\nnow"]],
  ["too many characters", "club::enter", ["x".repeat(121)]],
] as const) {
  test(`registration refuses ${why}`, async () => {
    const kit = defineSite({ ...desk, acts: { [fn]: labels } });
    await assert.rejects(withWebSessions(kit, {}, pinned), /acts/u);
  });
}
