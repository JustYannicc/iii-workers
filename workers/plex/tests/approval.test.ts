// What acts in the person's name: a rating is shown to others, so it runs only on the person's
// approval of exactly that call, once, and only for the item they approved by title; sharing
// libraries gives another person access and refuses with NotOffered before anything is asked of
// the person. Against a stand-in for connect, the server and approval-gate's receipts.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import { GateStandIn } from "person-approval/testing";
import type { Mode } from "person-approval/testing";
import { test } from "vitest";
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
import { plexTv } from "../src/service.ts";
import { onServer, reaching, testSettings } from "./servers.ts";

const SESSION = "s_1";
const FROM_SESSION = { metadata: { __harness_session: SESSION } };
const RATING = {
  account: "home",
  id: "101",
  rating: 8,
  title: "A Film",
  year: 1999,
};
const EPISODE = {
  account: "home",
  episode: 1,
  id: "202",
  rating: 6,
  season: 1,
  show: "A Show",
  title: "Pilot",
};
const SHARE = {
  account: "home",
  libraries: ["Films"],
  with: "a.friend@example.com",
};

/** What the server knows of items 101 (a film) and 202 (an episode). */
const items = new Map([
  [
    "/library/metadata/101",
    { ratingKey: "101", title: "A Film", type: "movie", year: 1999 },
  ],
  [
    "/library/metadata/202",
    {
      grandparentTitle: "A Show",
      index: 1,
      parentIndex: 1,
      ratingKey: "202",
      title: "Pilot",
      type: "episode",
    },
  ],
]);

const answers = (sent: Sent) => {
  const item = items.get(sent.path);
  return item === undefined
    ? { body: {}, status: 200 }
    : { body: { MediaContainer: { Metadata: [item] } }, status: 200 };
};

/** The library and playback functions with approval-gate's receipts as `gate` holds them. */
const standIn = (gate: GateStandIn) =>
  withConnect(
    serve(...libraryLive, ...playbackLive, gate.consume).pipe(
      Layer.provide(testSettings)
    ),
    reaching(answers),
    { caller: { worker: "harness" }, service: plexTv.service }
  );

/** However the gate decided short of the person's exact allow, a rating sends nothing. */
const ratingAsks = (mode: Mode) => {
  test(`a rating after ${mode} asks the person and sends nothing to Plex`, async () => {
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

ratingAsks("hold");
ratingAsks("allow_rule");
ratingAsks("full");
ratingAsks("grant");

test("a rating the person approved exactly checks the title, rates once, and is not run twice", async () => {
  const gate = new GateStandIn();
  gate.allow(rateItem, RATING, SESSION);
  const { run, sent } = standIn(gate);
  const first = await run(call(rateItem, RATING, FROM_SESSION));
  assert.ok(first._tag === "Success");
  // Only what reached the server: plex.tv was asked first which server to use.
  const atServer = () => onServer(sent);
  assert.deepEqual(
    atServer().map(({ method, path }) => `${method} ${path}`),
    ["GET /library/metadata/101", "PUT /:/rate"]
  );
  assert.equal(atServer()[1]?.query?.rating, "8");
  const second = await run(call(rateItem, RATING, FROM_SESSION));
  assert.ok(
    second._tag === "Failure" &&
      second.failure instanceof NeedsPersonApproval &&
      second.failure.reason === "allow_used"
  );
  assert.equal(atServer().length, 2);
});

test("a rating other than the one approved sends nothing", async () => {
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

/** An approved rating naming another item than its id's rates nothing. */
const notThatItem = (name: string, wrong: typeof RATING | typeof EPISODE) => {
  test(`an approved rating with ${name} rates nothing`, async () => {
    const gate = new GateStandIn();
    gate.allow(rateItem, wrong, SESSION);
    const { run, sent } = standIn(gate);
    const result = await run(call(rateItem, wrong, FROM_SESSION));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotThatItem
    );
    assert.deepEqual(
      sent.map(({ method }) => method),
      ["GET"]
    );
  });
};

notThatItem("another title", { ...RATING, title: "Another Film" });
notThatItem("another year (a remake)", { ...RATING, year: 2021 });
notThatItem("another episode of the show", { ...EPISODE, episode: 2 });
notThatItem("another show's pilot", { ...EPISODE, show: "Other Show" });

test("an approved episode named by show, season and number is rated", async () => {
  const gate = new GateStandIn();
  gate.allow(rateItem, EPISODE, SESSION);
  const { run, sent } = standIn(gate);
  const result = await run(call(rateItem, EPISODE, FROM_SESSION));
  assert.ok(result._tag === "Success");
  assert.equal(sent[1]?.query?.rating, "6");
});

test("a rating that names neither a year nor an episode is refused before anything", async () => {
  const gate = new GateStandIn();
  const { run, sent } = standIn(gate);
  const { year: _year, ...bare } = RATING;
  const result = await run(call(rateItem, bare, FROM_SESSION));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(gate.asked, []);
  assert.deepEqual(sent, []);
});

test("clearing an approved rating sends -1", async () => {
  const gate = new GateStandIn();
  const clear = { ...RATING, rating: null };
  gate.allow(rateItem, clear, SESSION);
  const { run, sent } = standIn(gate);
  const result = await run(call(rateItem, clear, FROM_SESSION));
  assert.ok(result._tag === "Success");
  assert.equal(sent[1]?.query?.rating, "-1");
});

/** However the gate decided, sharing refuses with NotOffered and spends no allow. */
const shareRefuses = (mode: Mode) => {
  test(`sharing after ${mode} refuses with NotOffered, spends no allow and sends nothing`, async () => {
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

shareRefuses("hold");
shareRefuses("allow_rule");
shareRefuses("full");
shareRefuses("grant");
shareRefuses("person_allows");

test("the person deciding reads the item by title, the stars and the account", async () => {
  const { run } = standIn(new GateStandIn());
  const rated = await run(call(describeRating, { arguments: RATING }));
  assert.ok(rated._tag === "Success");
  assert.deepEqual(rated.success, {
    summary:
      'Rate "A Film" (1999) with 4 of 5 stars on Plex, shown to others in your name, from the home account',
  });
  const cleared = await run(
    call(describeRating, { arguments: { ...RATING, rating: null } })
  );
  assert.ok(cleared._tag === "Success");
  assert.deepEqual(cleared.success, {
    summary: 'Clear your Plex rating of "A Film" (1999), from the home account',
  });
  const episode = await run(call(describeRating, { arguments: EPISODE }));
  assert.ok(episode._tag === "Success");
  assert.deepEqual(episode.success, {
    summary:
      'Rate "Pilot", A Show season 1 episode 1 with 3 of 5 stars on Plex, shown to others in your name, from the home account',
  });
  const shared = await run(call(describeShare, { arguments: SHARE }));
  assert.ok(shared._tag === "Success");
  assert.deepEqual(shared.success, {
    summary:
      'Share "Films" on your Plex server with a.friend@example.com, from the home account',
  });
});
