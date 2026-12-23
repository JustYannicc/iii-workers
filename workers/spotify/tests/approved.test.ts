// What lets others into a playlist: nothing is sent without the person's approval of exactly that call, nothing
// is changed when the id names something else than they read, and what goes to Spotify once both
// hold. No engine, no gate, no Spotify.
import assert from "node:assert/strict";

import { test } from "vitest";

import { changes } from "./changes.ts";

for (const one of changes) {
  test(`${one.name} sends nothing the person said no to`, async () => {
    assert.deepEqual(await one.denied(), { failure: "not_allowed", sent: [] });
  });

  test(`${one.name} changes nothing when the id names something else than the person read`, async () => {
    const { failure, said, sent } = await one.elsewhere();
    assert.equal(failure, "NotWhatWasApproved");
    // A failure ends up in traces: it never holds the name the person read.
    assert.ok(!said.includes("Pitbull"), said);
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET"]
    );
  });

  test(`${one.name} runs once when the person approved it`, async () => {
    const { answer, failure, sent } = await one.approved();
    assert.deepEqual(answer, one.expected.answer);
    assert.equal(failure, "allow_used");
    assert.deepEqual(sent.at(-1)?.body, one.expected.body);
    assert.ok(sent.every(({ account }) => account === "personal"));
  });

  test(`${one.name} hands Spotify's refusal on without its words`, async () => {
    assert.deepEqual(await one.refused(), { code: "other", status: 403 });
  });

  test(`${one.name} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });
}
