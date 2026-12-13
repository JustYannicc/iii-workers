// What a person does in LinkedIn's app and this worker does not: each function refuses with
// NeedsAnotherRoute, naming the route that does it and why this worker does not, and opens no page
// on web-sessions, whatever the machine's egress says. What would reach another person is declared
// as the send it would be and refuses before it asks anyone, a person's allow included.
import assert from "node:assert/strict";

import { Effect } from "effect";
import { call } from "iii-effect";
import type { FunctionSpec, IIIWorker } from "iii-effect";
import { test } from "vitest";

import { WHY } from "../src/another-route.ts";
import {
  addReaction,
  applyJob,
  changeAccount,
  createComment,
  createPost,
  endorse,
  followMember,
  getPerson,
  inviteConnection,
  describeApplyJob,
  describeGetPerson,
  describeInviteConnection,
  describeSendMessage,
  NeedsAnotherRoute,
  readFeed,
  searchJobs,
  sendMessage,
  setPhoto,
} from "../src/contracts.ts";
import { fromSession, harness, SESSION } from "./harness.ts";

const PROFILE = "/in/example-person-000/";
const POST = "urn:li:activity:7000000000000000000";

/** A call of a refusing function, with input its contract accepts. */
const callOf = <I, O, E>(fn: FunctionSpec<I, O, E>, input: I) => ({
  allow: (gate: ReturnType<typeof harness>["gate"]) => {
    gate.allow(fn, input, SESSION);
  },
  call: (
    options?: typeof fromSession
  ): Effect.Effect<unknown, unknown, IIIWorker> => call(fn, input, options),
  fn,
  id: fn.id,
});

const APP = "LinkedIn's own app, by the person";
const APP_OR_SITE = "LinkedIn's own app or site, by the person";
const TERMS =
  /^This worker does not automate it because LinkedIn's User Agreement forbids bots and scripts that /u;

const TABLE = [
  {
    ...callOf(sendMessage, { text: "Hello", to: "Example Person" }),
    route: APP,
    why: TERMS,
  },
  {
    ...callOf(inviteConnection, { profile: PROFILE }),
    route: APP_OR_SITE,
    why: TERMS,
  },
  { ...callOf(createPost, { text: "Hello" }), route: APP, why: TERMS },
  {
    ...callOf(createComment, { post: POST, text: "Nice" }),
    route: APP_OR_SITE,
    why: TERMS,
  },
  { ...callOf(addReaction, { post: POST }), route: APP_OR_SITE, why: TERMS },
  {
    ...callOf(endorse, { profile: PROFILE, skill: "Effect" }),
    route: APP_OR_SITE,
    why: TERMS,
  },
  {
    ...callOf(getPerson, { profile: PROFILE }),
    route:
      "exa::web::search with category people, for what is public about the member on the web, not their LinkedIn profile",
    why: /"Who viewed your profile"$/u,
  },
  {
    ...callOf(followMember, { profile: PROFILE }),
    route: APP_OR_SITE,
    why: TERMS,
  },
  { ...callOf(readFeed, {}), route: APP_OR_SITE, why: TERMS },
  {
    ...callOf(searchJobs, { query: "Engineer" }),
    route: APP_OR_SITE,
    why: TERMS,
  },
  {
    ...callOf(applyJob, { job: "4000000000" }),
    route: "LinkedIn's own app",
    why: /web-sessions has no step that uploads a file$/u,
  },
  {
    ...callOf(setPhoto, { image: "photo.jpg", which: "photo" }),
    route: "LinkedIn's own app",
    why: /^web-sessions has no step that uploads a file$/u,
  },
  {
    ...callOf(changeAccount, { what: "delete" }),
    route: "LinkedIn's own settings, by the person",
    why: /the person's own password/u,
  },
];

test("each thing this worker does not do refuses with NeedsAnotherRoute, naming the route and why, and opens no page", async () => {
  // With nowhere to leave from: a refusal sends nothing, so the machine's egress does not matter.
  const h = harness(undefined, { engineAddress: false });
  const results = await Promise.all(
    TABLE.map(async (row) => await h.go(row.call()))
  );
  for (const [index, row] of TABLE.entries()) {
    const result = results[index];
    assert.ok(
      result !== undefined &&
        result._tag === "Failure" &&
        result.failure instanceof NeedsAnotherRoute,
      `${row.id}: ${JSON.stringify(result)}`
    );
    assert.equal(result.failure.route, row.route, row.id);
    assert.match(result.failure.reason, row.why, row.id);
    // Each wide event says why it refused.
    const own = h.events.filter((event) => event.action === row.id);
    assert.equal(own.length, 1, row.id);
    assert.equal(own[0]?.refused, result.failure.reason, row.id);
  }
  assert.equal(h.runs.length, 0, "nothing was asked of web-sessions");
});

/** What would reach another person: every refusing function but the reads and the account's own. */
const SENDS = TABLE.filter(
  (row) => ![readFeed.id, searchJobs.id, changeAccount.id].includes(row.id)
);

test("each that would reach another person is a send that refuses before it asks: marked, described, its allow left unspent", async () => {
  const h = harness(undefined, { engineAddress: false });
  for (const row of SENDS) {
    assert.equal(row.fn.onBehalf, "sends", row.id);
    assert.equal(row.fn.readOnly, undefined, row.id);
    assert.equal(row.fn.approvalDescribe, `${row.id}::describe`, row.id);
    row.allow(h.gate);
  }
  // Allowed by the person, from the harness: still refused, before the allow is spent.
  const results = await Promise.all(
    SENDS.map(async (row) => await h.go(row.call(fromSession)))
  );
  for (const [index, row] of SENDS.entries()) {
    const result = results[index];
    assert.ok(
      result?._tag === "Failure" && result.failure instanceof NeedsAnotherRoute,
      `${row.id}: ${JSON.stringify(result)}`
    );
    // The contract says why, as the refusal does.
    assert.equal(row.fn.refuses, result.failure.reason, row.id);
  }
  assert.equal(h.gate.size, SENDS.length, "no allow was spent");
  assert.equal(h.runs.length, 0);
  for (const fn of [readFeed, searchJobs]) {
    assert.equal(fn.readOnly, true, fn.id);
    assert.equal(fn.onBehalf, undefined, fn.id);
  }
  assert.equal(changeAccount.onBehalf, "nobody_else");
  assert.equal(changeAccount.readOnly, undefined);
  assert.equal(changeAccount.refuses, WHY.changeAccount.reason);
});

test("the describe lines of the sends say what would be sent, as which account, to whom", async () => {
  const h = harness();
  const lines = await h.go(
    Effect.all([
      call(describeSendMessage, {
        arguments: { text: "Hello", to: "Example Person" },
      }),
      call(describeInviteConnection, {
        arguments: { account: "work", note: "Hi", profile: PROFILE },
      }),
      call(describeGetPerson, { arguments: { profile: PROFILE } }),
      call(describeApplyJob, { arguments: { job: "4000000000" } }),
    ])
  );
  assert.ok(lines._tag === "Success", JSON.stringify(lines));
  assert.deepEqual(
    lines.success.map((l) => l.summary),
    [
      'As the default LinkedIn account: send "Example Person" the message "Hello"',
      `As LinkedIn account "work": send a connection request to ${PROFILE} with the note "Hi"`,
      `As the default LinkedIn account: view the profile ${PROFILE}, which shows in that member's "Who viewed your profile"`,
      "As the default LinkedIn account: apply to the job 4000000000, sending the person's details to the employer",
    ]
  );
});
