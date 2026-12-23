// Who can open and change a playlist: nothing is sent without the person's approval of exactly that call, nothing
// is changed when the id names something else than they read, and what goes to Spotify once both
// hold. No engine, no gate, no Spotify.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import {
  describeSetPlaylistAccess,
  OtherAccess,
  setPlaylistAccess,
} from "../src/contracts.ts";
import { fromSession, gate, SESSION, standIn } from "./change.ts";
import { changes } from "./changes.ts";
import { playlistAnswer } from "./fixtures.ts";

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
    assert.deepEqual(
      sent.find(({ method }) => method === "PUT")?.body,
      one.expected.body
    );
    assert.ok(sent.every(({ account }) => account === "personal"));
  });

  test(`${one.name} hands Spotify's refusal on without its words`, async () => {
    assert.deepEqual(await one.refused(), { code: "other", status: 403 });
  });

  test(`${one.name} tells the person approving it what it does`, async () => {
    assert.equal(await one.line(), one.expected.line);
  });
}

const input = {
  access: "private",
  access_now: "public",
  id: "p1",
  name_now: "Playlist p1",
} as const;

test("nothing is changed when it is open to others than the person read", async () => {
  gate.clear();
  gate.allow(setPlaylistAccess, input, SESSION);
  const { run, sent } = standIn({ body: playlistAnswer("p1"), status: 200 });
  const result = await run(call(setPlaylistAccess, input, fromSession));
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NotWhatWasApproved");
  assert.ok(sent.every(({ method }) => method === "GET"));
});

for (const [what, after, access] of [
  ["stays public", 200, "public"],
  ["cannot be read again", 500, "unknown"],
] as const) {
  test(`a playlist that ${what} is not reported as private`, async () => {
    gate.clear();
    gate.allow(setPlaylistAccess, input, SESSION);
    let changed = false;
    const { run, sent } = standIn(({ method }) => {
      changed ||= method === "PUT";
      return {
        body: { ...playlistAnswer("p1"), public: true },
        status: changed && method === "GET" ? after : 200,
      };
    });
    const result = await run(call(setPlaylistAccess, input, fromSession));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof OtherAccess,
      JSON.stringify(result)
    );
    assert.equal(result.failure.access, access);
    assert.equal(result.failure.made, false);
    assert.match(result.failure.message, /p1 was sent, but Spotify/u);
    assert.equal(sent.filter(({ method }) => method === "PUT").length, 1);
  });
}

/** Where the gate cuts the line. */
const SHOWN = 256;
const LONG = {
  accents: `a${"\u0301".repeat(300)}`,
  control: "\u0001".repeat(300),
  turning: "\u202E".repeat(300),
  words: "Road trip ".repeat(40),
};

for (const [kind, long] of Object.entries(LONG)) {
  for (const [access_now, access] of [
    ["collaborative", "public"],
    ["public", "collaborative"],
    ["public", "private"],
  ] as const) {
    test(`the line fits what the gate shows, from ${access_now} to ${access}: ${kind}`, async () => {
      const { run } = standIn({ body: null, status: 200 });
      const line = await run(
        call(describeSetPlaylistAccess, {
          arguments: {
            access,
            access_now,
            account: "a".repeat(24),
            id: "37i9dQZF1DXcBWIGoYBM5M",
            name_now: long,
          },
        })
      );
      assert.ok(line._tag === "Success");
      const { summary } = line.success;
      assert.ok(summary.length <= SHOWN, `${summary.length}: ${summary}`);
      assert.match(summary, /no longer .*\. Spotify playlist ".*…" \(37i9/u);
      assert.doesNotMatch(summary, /[\p{Cc}\u202E]/u);
    });
  }
}
