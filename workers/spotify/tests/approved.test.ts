// What others can see: nothing is sent without the person's approval of exactly that call, nothing
// is changed when the id names something else than they read, and what goes to Spotify once both
// hold. No engine, no gate, no Spotify.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { updatePlaylist } from "../src/contracts.ts";
import { functions } from "../src/functions.ts";
import { changes } from "./changes.ts";

for (const one of changes) {
  test(`${one.id} sends nothing the person said no to`, async () => {
    assert.deepEqual(await one.denied(), { failure: "not_allowed", sent: [] });
  });

  test(`${one.id} changes nothing when the id names something else than the person read`, async () => {
    const { failure, said, sent } = await one.elsewhere();
    assert.equal(failure, "NotWhatWasApproved");
    // A failure ends up in traces: it never holds the name the person read.
    assert.ok(!said.includes("Pitbull"), said);
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET"]
    );
  });

  test(`${one.id} runs once when the person approved it`, async () => {
    const { answer, failure, sent } = await one.approved();
    assert.deepEqual(answer, one.expected.answer);
    assert.equal(failure, "allow_used");
    assert.deepEqual(sent.at(-1)?.body, one.expected.body);
    assert.ok(sent.every(({ account }) => account === "personal"));
  });

  test(`${one.id} hands Spotify's refusal on without its words`, async () => {
    assert.deepEqual(await one.refused(), { code: "other", status: 403 });
  });

  test(`${one.id} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });
}

test("a playlist change that names nothing, or is public and collaborative at once, is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions, { body: null, status: 200 });
  const playlist = { id: "p1", name_now: "Focus" };
  const nothing = await run(call(updatePlaylist, playlist));
  const both = await run(
    call(updatePlaylist, { ...playlist, collaborative: true, public: true })
  );
  assert.ok(nothing._tag === "Failure" && both._tag === "Failure");
  assert.deepEqual(sent, []);
});
