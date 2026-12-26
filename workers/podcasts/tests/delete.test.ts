// What an agent may do only as the person says: a feed is deleted for good on their approval of
// exactly that call, and an address is followed only when somebody said that it is public.
import assert from "node:assert/strict";

import { Effect, Result } from "effect";
import { call, eventText } from "iii-effect";
import { GateStandIn, unshownFields } from "person-approval/testing";
import { test } from "vitest";

import {
  deleteFeed,
  describeDeleteFeed,
  FeedsAlike,
  follow,
  listEpisodes,
  listFeeds,
  NotThatFeed,
} from "../src/contracts.ts";
import { readAlike } from "../src/told-apart.ts";
import { podcastHost, podcasts, rss } from "./harness.ts";

/** The call as the agent harness makes it for a session, once the gate released it. */
const fromSession = { metadata: { __harness_session: "s_1" } };

test("an agent deletes a feed only on the person's yes to exactly that one", async () => {
  const host = await podcastHost();
  const gate = new GateStandIn();
  const { events, run, vault } = podcasts({}, { caller: "harness", gate });
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  vault.set("MY_SHOW", host.at("/feed.xml"));
  const seen = Result.getOrThrow(
    await run(
      Effect.gen(function* asking() {
        const { id, title } = yield* call(follow, { secret: "MY_SHOW" });
        const input = { id, private_now: true, title_now: title };
        const unasked = yield* Effect.flip(
          call(deleteFeed, input, fromSession)
        );
        const others = [];
        for (const other of [
          { ...input, title_now: "Day Trains" },
          { ...input, private_now: false },
        ]) {
          gate.allow(deleteFeed, other, "s_1");
          others.push(yield* Effect.flip(call(deleteFeed, other, fromSession)));
        }
        const still = yield* call(listFeeds, {});
        gate.allow(deleteFeed, input, "s_1");
        const gone = yield* call(deleteFeed, input, fromSession);
        const left = yield* call(listFeeds, { unfollowed: true });
        const { episodes } = yield* call(listEpisodes, {});
        return { episodes, gone, id, left, others, still, unasked };
      })
    )
  );
  assert.equal(seen.unasked._tag, "NeedsPersonApproval");
  assert.ok(seen.others.every((failure) => failure instanceof NotThatFeed));
  assert.equal(seen.still.feeds.length, 1);
  assert.deepEqual(seen.gone, { id: seen.id });
  assert.deepEqual([seen.left.feeds, seen.episodes], [[], []]);
  // The page reads its list again on this one.
  assert.equal(
    events.filter((event) => eventText([event]).includes('"deleted"')).length,
    1
  );
});

/** Deletes a private feed once the person approved exactly that. */
const deletingWith = (gate: GateStandIn) => (id: string, title_now: string) => {
  const input = { id, private_now: true, title_now };
  gate.allow(deleteFeed, input, "s_1");
  return call(deleteFeed, input, fromSession);
};

const LONG = `The long history of night trains, told by those who drove them, ${"and slept in them, ".repeat(3)}in full`;

test("a feed the person could not tell from another is not deleted, whatever they approved", async () => {
  const host = await podcastHost();
  const gate = new GateStandIn();
  const approved = deletingWith(gate);
  const { run, vault } = podcasts({}, { caller: "harness", gate });
  const titles = {
    CUT: `${LONG} (paid edition)`,
    CUT_TOO: `${LONG} (free edition, again)`,
    DAY: "Day Trains",
    NIGHT: "Night Trains",
    NIGHT_TOO: "Night  trains",
  };
  for (const [name, title] of Object.entries(titles)) {
    host.pages.set(`/${name}`, { body: rss([{ guid: name }], { title }) });
    vault.set(name, host.at(`/${name}`));
  }
  const seen = Result.getOrThrow(
    await run(
      Effect.gen(function* asking() {
        const day = yield* call(follow, { secret: "DAY" });
        const night = yield* call(follow, { secret: "NIGHT" });
        const cut = yield* call(follow, { secret: "CUT" });
        // Those that are only kept count too.
        const nightToo = yield* call(follow, {
          once: true,
          secret: "NIGHT_TOO",
        });
        const cutToo = yield* call(follow, { once: true, secret: "CUT_TOO" });
        const twins = [
          yield* Effect.flip(approved(night.id, night.title)),
          yield* Effect.flip(approved(cut.id, cut.title)),
        ];
        // Ids mixed up or made up are what is wrong there, not the two that read the same.
        const mixed = yield* Effect.flip(approved(day.id, night.title));
        const unknown = yield* Effect.flip(approved("gone", night.title));
        const kept = yield* call(listFeeds, { unfollowed: true });
        yield* approved(day.id, day.title);
        return { cutToo, kept, mixed, nightToo, twins, unknown };
      })
    )
  );
  assert.deepEqual(
    seen.twins.map((each) => each instanceof FeedsAlike && each.other_id),
    [seen.nightToo.id, seen.cutToo.id]
  );
  assert.deepEqual(
    [seen.mixed._tag, seen.unknown._tag],
    ["NotThatFeed", "NoSuchFeed"]
  );
  assert.equal(seen.kept.feeds.length, 5);
});

test("which titles read the same to the person", () => {
  for (const [one, other] of [
    ["Don't Panic", "Don’t panic"],
    ["Don´t Panic", "Don't Panic"],
    ['The "Real" Show', "The “Real” Show"],
    ["Night\nTrains", "Night Trains"],
    ["News – Daily", "News - Daily"],
    ["Night Trains", "Night\u2800Trains"],
    [
      `${LONG} one`,
      `${LONG} another, much longer than it ${"on ".repeat(200)}`,
    ],
  ] as const) {
    assert.ok(readAlike(one, other), one);
  }
  for (const [one, other] of [
    ["News", "News Daily"],
    ["The long history of night trains", LONG],
    [LONG, `Not ${LONG}`],
    [`https://${"a".repeat(300)}.example.com/ on air`, LONG],
  ] as const) {
    assert.equal(readAlike(one, other), false, one);
  }
});

test("the person reads which show goes, and whether it is the private one", async () => {
  const { run } = podcasts();
  const lineOf = async (input: typeof deleteFeed.input.Type) =>
    Result.getOrThrow(await run(call(describeDeleteFeed, { arguments: input })))
      .summary;
  const plain = { id: "feed-1", private_now: true, title_now: "Night Trains" };
  assert.equal(
    await lineOf(plain),
    'Delete the private podcast "Night Trains" for good, with its episodes, where you are in them and any address podcasts keeps for it'
  );
  assert.equal(
    await lineOf({ ...plain, private_now: false }),
    'Delete the podcast "Night Trains" for good, with its episodes and where you are in them'
  );
  assert.deepEqual(
    await unshownFields({
      contract: deleteFeed,
      crowd: { title_now: "A long title ".repeat(40) },
      held: {
        id: "title_now and private_now, which have to be that feed's and no other's; an id says nothing to a person",
      },
      lineOf,
      plain,
      samples: [{ private_now: false }, { title_now: "Day Trains" }],
    }),
    []
  );
});

test("an address nobody said is public is not followed, not asked, and not kept", async () => {
  const host = await podcastHost();
  const { run, vault } = podcasts();
  const address = host.at("/feed.xml");
  host.pages.set("/feed.xml", { body: rss([{ guid: "one" }]) });
  const refusals = Result.getOrThrow(
    await run(
      Effect.forEach([{}, { public: false }, { once: true }], (said) =>
        Effect.flip(call(follow, { address, ...said }))
      )
    )
  );
  assert.equal(refusals.length, 3);
  for (const refused of refusals) {
    assert.equal(
      refused._tag === "PrivateAddress" && refused.reason,
      "not_said_public"
    );
    assert.match(refused.message, /public: true/u);
    assert.doesNotMatch(refused.message, /feed\.xml/u);
  }
  assert.deepEqual([host.asked.length, vault.size], [0, 0]);
});
