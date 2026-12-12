// Rating a video and subscribing run only on the person's approval of exactly that call: under a
// hold, a standing allow rule, a permissive mode or no receipt-issuing gate they refuse and send
// nothing; the person's allow of exactly that call lets them run once, after a check that the id
// still names what the person read; and the person deciding reads which video or channel by name.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Sent } from "connect/testing";
import { call } from "iii-effect";
import type { GateStandIn } from "person-approval/testing";

import {
  describeRate,
  describeSubscribe,
  NeedsPersonApproval,
  NotWhatWasApproved,
  rate,
  subscribe,
} from "../src/contracts.ts";
import { noContent, ok, page, standIn, subscription } from "./fixtures.ts";

const fromSession = { metadata: { __harness_session: "s_1" } };
const rating = { id: "v1", rating: "like" as const, title: "Mine" };
const subscribing = { channel_id: "UCa", name: "A channel" };

/** YouTube's answers: what the video and the channel are called, and the changes taken. */
const youtube =
  (titles: { video: string; channel: string }) => (request: Sent) => {
    if (request.method !== "GET") {
      return request.path.endsWith("/subscriptions")
        ? ok(subscription("UCa"))
        : noContent;
    }
    return request.path.endsWith("/videos")
      ? ok(page([{ id: "v1", snippet: { title: titles.video } }]))
      : ok(page([{ id: "UCa", snippet: { title: titles.channel } }]));
  };
const named = youtube({ channel: "A channel", video: "Mine" });

// What approval-gate does with an agent's call, and the person allowing exactly that call.
const WHEN = [
  { mode: "hold", name: "a hold alone" },
  { mode: "allow_rule", name: "a standing allow rule" },
  { mode: "full", name: "a permissive mode" },
  { mode: undefined, name: "no approval-gate at all" },
  { mode: "person_allows", name: "the person's allow of exactly that call" },
] as const;

/** How a call ended: it ran, or the approval's reason, or the failure. */
const endedAs = (result: { _tag: string; failure?: unknown }) => {
  if (result._tag === "Success") {
    return "ran";
  }
  return result.failure instanceof NeedsPersonApproval
    ? result.failure.reason
    : String(result.failure);
};

/** Each case of `WHEN` for one call: how it ended, and what it sent. */
const underEach = async (held: {
  readonly id: string;
  readonly input: unknown;
  readonly allow: (gate: GateStandIn) => void;
  readonly call: ReturnType<typeof call>;
}) =>
  await Promise.all(
    WHEN.map(async (when) => {
      const { approvals, run, sent } = standIn(
        named,
        {},
        { gate: when.mode !== undefined }
      );
      if (when.mode === "person_allows") {
        held.allow(approvals);
      } else if (when.mode !== undefined) {
        approvals.decide(when.mode, "s_1", held.id, held.input);
      }
      const result = await run(held.call);
      return {
        ended: endedAs(result),
        sent: sent.map(({ method, path }) => `${method} ${path}`),
        when: when.name,
      };
    })
  );

await test("rating a video runs only on the person's allow of exactly that rating, after checking the video's title", async () => {
  const outcomes = await underEach({
    allow: (gate) => {
      gate.allow(rate, rating, "s_1");
    },
    call: call(rate, rating, fromSession),
    id: rate.id,
    input: rating,
  });
  const refused = { ended: "not_allowed", sent: [] };
  assert.deepEqual(
    outcomes.map(({ ended, sent }) => ({ ended, sent })),
    [
      refused,
      refused,
      refused,
      { ended: "no_gate", sent: [] },
      {
        ended: "ran",
        sent: ["GET /youtube/v3/videos", "POST /youtube/v3/videos/rate"],
      },
    ]
  );
});

await test("subscribing runs only on the person's allow of exactly that subscription, after checking the channel's name", async () => {
  const outcomes = await underEach({
    allow: (gate) => {
      gate.allow(subscribe, subscribing, "s_1");
    },
    call: call(subscribe, subscribing, fromSession),
    id: subscribe.id,
    input: subscribing,
  });
  const refused = { ended: "not_allowed", sent: [] };
  assert.deepEqual(
    outcomes.map(({ ended, sent }) => ({ ended, sent })),
    [
      refused,
      refused,
      refused,
      { ended: "no_gate", sent: [] },
      {
        ended: "ran",
        sent: ["GET /youtube/v3/channels", "POST /youtube/v3/subscriptions"],
      },
    ]
  );
});

await test("an allow is for exactly one call: another rating is refused, and the allow is used once", async () => {
  const { approvals, run, sent } = standIn(named);
  approvals.allow(rate, rating, "s_1");
  const other = await run(
    call(rate, { ...rating, rating: "dislike" }, fromSession)
  );
  const first = await run(call(rate, rating, fromSession));
  const again = await run(call(rate, rating, fromSession));
  assert.ok(
    other._tag === "Failure" &&
      other.failure instanceof NeedsPersonApproval &&
      other.failure.reason === "arguments_changed"
  );
  assert.equal(first._tag, "Success");
  assert.ok(
    again._tag === "Failure" &&
      again.failure instanceof NeedsPersonApproval &&
      again.failure.reason === "allow_used"
  );
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "POST"]
  );
});

await test("an approved id that names another video or channel than the person read changes nothing", async () => {
  const { approvals, run, sent } = standIn(
    youtube({ channel: "Someone else", video: "Not mine" })
  );
  approvals.allow(rate, rating, "s_1");
  approvals.allow(subscribe, subscribing, "s_1");
  const rated = await run(call(rate, rating, fromSession));
  const subscribed = await run(call(subscribe, subscribing, fromSession));
  assert.ok(
    rated._tag === "Failure" &&
      rated.failure instanceof NotWhatWasApproved &&
      rated.failure.found === "Not mine"
  );
  assert.ok(
    subscribed._tag === "Failure" &&
      subscribed.failure instanceof NotWhatWasApproved &&
      subscribed.failure.found === "Someone else"
  );
  assert.deepEqual(
    sent.map(({ method }) => method),
    ["GET", "GET"]
  );
});

await test("the person deciding reads which video or channel, by name, from which account", async () => {
  const { run } = standIn(ok({}));
  const lines = await Promise.all([
    run(call(describeRate, { arguments: { ...rating, account: "personal" } })),
    run(call(describeSubscribe, { arguments: subscribing })),
  ]);
  assert.deepEqual(
    lines.map((line) =>
      line._tag === "Success" ? line.success.summary : line
    ),
    [
      'Like the YouTube video "Mine" (v1) from account personal, as others are shown',
      "Subscribe the default account to the YouTube channel A channel (UCa); its owner sees a new subscriber",
    ]
  );
});
