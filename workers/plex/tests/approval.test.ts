// What acts in the person's name: a rating is shown to others, so it runs only on the person's
// approval of exactly that call, once, and only for the item they approved by title; sharing
// libraries gives another person access and refuses with NotOffered before anything is asked of
// the person. Against a stand-in for connect, the server and approval-gate's receipts.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { call, serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import type { Mode } from "person-approval/testing";
import { NotOffered } from "watching/backend";

import {
  describeRating,
  describeShare,
  NeedsPersonApproval,
  NotThatItem,
  rateItem,
  shareLibrary,
} from "../src/contracts.ts";
import { libraryLive } from "../src/library.ts";
import { playbackLive } from "../src/playback.ts";
import { server } from "../src/service.ts";

const SESSION = "s_1";
const FROM_SESSION = { metadata: { __harness_session: SESSION } };
const RATING = { account: "home", id: "101", rating: 8, title: "A Film" };
const SHARE = {
  account: "home",
  libraries: ["Films"],
  with: "a.friend@example.com",
};

const answers = (sent: Sent) =>
  sent.path === "/library/metadata/101"
    ? {
        body: {
          MediaContainer: {
            Metadata: [{ ratingKey: "101", title: "A Film", type: "movie" }],
          },
        },
        status: 200,
      }
    : { body: {}, status: 200 };

/** The library and playback functions with approval-gate's receipts as `gate` holds them. */
const standIn = (gate: GateStandIn) =>
  withConnect(serve(...libraryLive, ...playbackLive, gate.consume), answers, {
    caller: { worker: "harness" },
    service: server.service,
  });

/** However the gate decided short of the person's exact allow, a rating sends nothing. */
const ratingAsks = async (mode: Mode) => {
  await test(`a rating after ${mode} asks the person and sends nothing to Plex`, async () => {
    const gate = new GateStandIn();
    gate.decide(mode, SESSION, rateItem.id, RATING);
    const { run, sent } = standIn(gate);
    const result = await run(call(rateItem, RATING, FROM_SESSION));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NeedsPersonApproval
    );
    assert.deepEqual(sent, []);
  });
};

await ratingAsks("hold");
await ratingAsks("allow_rule");
await ratingAsks("full");
await ratingAsks("grant");

await test("a rating the person approved exactly checks the title, rates once, and is not run twice", async () => {
  const gate = new GateStandIn();
  gate.allow(rateItem, RATING, SESSION);
  const { run, sent } = standIn(gate);
  const first = await run(call(rateItem, RATING, FROM_SESSION));
  assert.ok(first._tag === "Success");
  assert.deepEqual(
    sent.map(({ method, path }) => `${method} ${path}`),
    ["GET /library/metadata/101", "PUT /:/rate"]
  );
  assert.equal(sent[1]?.query?.rating, "8");
  const second = await run(call(rateItem, RATING, FROM_SESSION));
  assert.ok(
    second._tag === "Failure" &&
      second.failure instanceof NeedsPersonApproval &&
      second.failure.reason === "allow_used"
  );
  assert.equal(sent.length, 2);
});

await test("a rating other than the one approved sends nothing", async () => {
  const gate = new GateStandIn();
  gate.allow(rateItem, RATING, SESSION);
  const { run, sent } = standIn(gate);
  const result = await run(
    call(rateItem, { ...RATING, rating: 2 }, FROM_SESSION)
  );
  assert.ok(
    result._tag === "Failure" &&
      result.failure instanceof NeedsPersonApproval &&
      result.failure.reason === "arguments_changed"
  );
  assert.deepEqual(sent, []);
});

await test("an approved rating whose id is another item than its title rates nothing", async () => {
  const gate = new GateStandIn();
  const wrong = { ...RATING, title: "Another Film" };
  gate.allow(rateItem, wrong, SESSION);
  const { run, sent } = standIn(gate);
  const result = await run(call(rateItem, wrong, FROM_SESSION));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotThatItem);
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET"]
  );
});

await test("clearing an approved rating sends -1", async () => {
  const gate = new GateStandIn();
  const clear = { ...RATING, rating: null };
  gate.allow(rateItem, clear, SESSION);
  const { run, sent } = standIn(gate);
  const result = await run(call(rateItem, clear, FROM_SESSION));
  assert.ok(result._tag === "Success");
  assert.equal(sent[1]?.query?.rating, "-1");
});

/** However the gate decided, sharing refuses with NotOffered and spends no allow. */
const shareRefuses = async (mode: Mode) => {
  await test(`sharing after ${mode} refuses with NotOffered, spends no allow and sends nothing`, async () => {
    const gate = new GateStandIn();
    if (mode === "person_allows") {
      gate.allow(shareLibrary, SHARE, SESSION);
    } else {
      gate.decide(mode, SESSION, shareLibrary.id, SHARE);
    }
    const { run, sent } = standIn(gate);
    const result = await run(call(shareLibrary, SHARE, FROM_SESSION));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.ok(result.failure.route.length > 0);
    assert.deepEqual(gate.asked, []);
    assert.equal(gate.size, mode === "person_allows" ? 1 : 0);
    assert.deepEqual(sent, []);
  });
};

await shareRefuses("hold");
await shareRefuses("allow_rule");
await shareRefuses("full");
await shareRefuses("grant");
await shareRefuses("person_allows");

await test("the person deciding reads the item by title, the stars and the account", async () => {
  const { run } = standIn(new GateStandIn());
  const rated = await run(call(describeRating, { arguments: RATING }));
  assert.ok(rated._tag === "Success");
  assert.deepEqual(rated.success, {
    summary:
      'Rate "A Film" 4 of 5 stars on Plex, shown to others in your name, from the home account',
  });
  const cleared = await run(
    call(describeRating, { arguments: { ...RATING, rating: null } })
  );
  assert.ok(cleared._tag === "Success");
  assert.deepEqual(cleared.success, {
    summary: 'Clear your Plex rating of "A Film", from the home account',
  });
  const shared = await run(call(describeShare, { arguments: SHARE }));
  assert.ok(shared._tag === "Success");
  assert.deepEqual(shared.success, {
    summary:
      'Share "Films" on your Plex server with a.friend@example.com, from the home account',
  });
});
