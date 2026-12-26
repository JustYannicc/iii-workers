// The changes others on a board see: nothing is sent without the person's approval of exactly that
// call, nothing is changed when an id names something else than they read, and what goes to Trello
// once both hold. No engine, no gate, no Trello. What each may still refuse is in limits.test.ts.
import assert from "node:assert/strict";

import { test } from "vitest";

import { changes } from "./changes.ts";

for (const one of changes) {
  test(`${one.id} sends nothing the person said no to`, async () => {
    assert.deepEqual(await one.denied(), { failure: "not_allowed", sent: [] });
  });

  test(`${one.id} changes nothing when the id names something else than the person read`, async () => {
    const { failure, said, sent } = await one.elsewhere();
    assert.equal(failure, "NotWhatWasApproved");
    // A failure ends up in traces: it never holds the words the person read.
    assert.doesNotMatch(
      said,
      /Roadmap|Quarterly report|To do|Before Friday|Ask Bentley|Can never go|Overdue|Deprecation|Organization Name/u
    );
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET"]
    );
  });

  test(`${one.id} runs once when the person approved it, and keeps the contract's fields`, async () => {
    const { answer, failure, sent } = await one.approved();
    assert.deepEqual(answer, one.expected.answer);
    assert.equal(failure, "allow_used");
    assert.deepEqual(
      sent.findLast(({ method }) => method !== "GET")?.body,
      one.expected.body
    );
    assert.ok(sent.every(({ account }) => account === "work"));
  });

  test(`${one.id} hands Trello's refusal on without its words`, async () => {
    assert.deepEqual(await one.refused(), { code: "other", status: 403 });
  });

  test(`${one.id} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });
}

test("a call is said to be refused whatever the person says exactly when its function refuses it", async () => {
  // A comment is refused for whom it mentions, never for its length.
  const text = Array.from({ length: 30 }, (_, at) => `@person${at}`).join(" ");
  // And a link for its host, which no longer text has.
  const url = `https://${`${"a".repeat(60)}.`.repeat(3)}example.net/`;
  const extra = (id: string) => {
    if (id.includes("::comments::")) {
      return { text };
    }
    return id.includes("::attachments::") ? { url } : {};
  };
  const problems = await Promise.all(
    changes.map(async (one) => await one.toldOtherwise(extra(one.id)))
  );
  assert.deepEqual(problems.flat(), []);
});
