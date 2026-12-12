// google-health::health::pull with several Google accounts, driven as the health layer drives it
// (drainPull from health/testing): one account per answer, each named, each from its own place in
// the cursor; an account waiting for a person passed over while others can be read.
import assert from "node:assert/strict";
import { test } from "node:test";

import type { Sent } from "connect/testing";
import { Effect } from "effect";
import { PullRefused } from "health/contracts";
import { drainPull } from "health/testing";
import { call, waitFor } from "iii-effect";

import { answerHealth, notLinked } from "../live/fake-api.ts";
import type { HealthData } from "../live/fake-api.ts";
import { steps, weight } from "../live/shapes.ts";
import { pull } from "../src/contracts.ts";
import { readCursor } from "../src/cursor.ts";
import { account, at, ofKind, standIn, watched } from "./harness.ts";

const mine: HealthData = {
  points: {
    steps: [steps(at(1, "07:05:00"), 40)],
    weight: [weight(at(1, "06:30:00"), 72_500)],
  },
};
const theirs: HealthData = {
  points: { steps: [steps(at(1, "09:00:00"), 900)] },
};

/** Google Health per account: each account sees its own data. */
const byAccount =
  (data: Readonly<Record<string, HealthData>>) => (sent: Sent) =>
    answerHealth(data[sent.account ?? ""] ?? {}, sent);

const TWO = [account("partner"), account("personal")];

await test("two accounts are pulled one at a time, each answer naming its account, until both are done", async () => {
  const { run, sent } = standIn(
    {},
    { requestsPerPull: 250 },
    byAccount({ partner: theirs, personal: mine }),
    TWO
  );
  const drained = await run(drainPull("google-health"));
  assert.ok(drained._tag === "Success", JSON.stringify(drained));
  const { answers, cursor, refused } = drained.success;
  assert.deepEqual(refused, []);
  // History of an account is read in more than one answer; every answer is one account's.
  const named = answers.map((each) => each.account);
  assert.deepEqual([...new Set(named)], ["partner", "personal"]);
  for (const answer of answers) {
    const values = ofKind(answer.records, "steps").map((each) =>
      "value" in each ? each.value : 0
    );
    const expected = answer.account === "partner" ? 900 : 40;
    assert.ok(
      values.every((value) => value === expected),
      answer.account
    );
  }
  // Every request was sent as one of the two, never as the default.
  assert.ok(
    sent.every(
      (each) => each.account === "partner" || each.account === "personal"
    )
  );
  const states = readCursor(cursor);
  assert.deepEqual(Object.keys(states?.accounts ?? {}).toSorted(), [
    "partner",
    "personal",
  ]);
  assert.equal(states?.at, undefined);

  // From there, one round reads each account's recent days again and ends.
  const again = standIn(
    {},
    { requestsPerPull: 250 },
    byAccount({ partner: theirs, personal: mine }),
    TWO
  );
  const round = await again.run(
    drainPull("google-health", cursor === undefined ? {} : { cursor })
  );
  assert.ok(round._tag === "Success");
  assert.deepEqual(
    round.success.answers.map((each) => each.account),
    ["partner", "personal"]
  );
});

await test("an account waiting for a person is passed over, and the others are read", async () => {
  const { run, sent } = standIn(
    {},
    { requestsPerPull: 250 },
    byAccount({ personal: mine }),
    [
      account("partner", {
        reason: "Google ended the sign-in.",
        status: "needs_sign_in",
      }),
      account("personal"),
    ]
  );
  const drained = await run(drainPull("google-health"));
  assert.ok(drained._tag === "Success");
  assert.ok(
    drained.success.answers.every((each) => each.account === "personal")
  );
  assert.ok(sent.every((each) => each.account === "personal"));
});

await test("when every account waits for a person the pull is refused with the first one's link", async () => {
  const { run } = standIn({}, {}, undefined, [
    account("personal", { status: "needs_sign_in" }),
  ]);
  const result = await run(call(pull, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof PullRefused);
  assert.equal(
    result.failure.sign_in_url,
    "https://engine.example.com/connect/start?account=personal"
  );
});

await test("an account Google refuses is tried again next round, and the other is still read", async () => {
  const { run } = standIn(
    {},
    { requestsPerPull: 250 },
    (sent) =>
      sent.account === "partner" ? notLinked : answerHealth(mine, sent),
    TWO
  );
  const drained = await run(drainPull("google-health"));
  assert.ok(drained._tag === "Success", JSON.stringify(drained));
  const [first] = drained.success.answers;
  assert.equal(first?.account, "partner");
  assert.deepEqual(first?.records, []);
  assert.ok(
    drained.success.answers
      .slice(1)
      .every((each) => each.account === "personal")
  );
  assert.ok(ofKind(drained.success.records, "weight").length === 1);
  // The refused account kept no state: it starts from the beginning when it can be read.
  assert.equal(readCursor(drained.success.cursor)?.accounts.partner, undefined);
});

await test("an account passed over is on the wide event as its place among the ready, not its name again", async () => {
  const { events, run } = watched(mine, { requestsPerPull: 250 }, TWO, (sent) =>
    sent.account === "partner" ? notLinked : undefined
  );
  const result = await run(call(pull, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.account, "partner");
  await Effect.runPromise(
    waitFor("the pull's wide event", () =>
      events.some((each) => JSON.stringify(each).includes("passed_over"))
    )
  );
  const pulled = events.find((each) =>
    JSON.stringify(each).includes("passed_over")
  );
  const text = JSON.stringify(pulled);
  assert.match(text, /"passed_over":0/u);
  assert.doesNotMatch(text, /"passed_over":"/u);
});

await test("with one account, Google's refusal is the pull's, with the link to set Google Health up", async () => {
  const { run } = standIn({ notLinked: true });
  const result = await run(call(pull, {}));
  assert.ok(result._tag === "Failure" && result.failure instanceof PullRefused);
  assert.equal(
    result.failure.sign_in_url,
    "https://fitbit.google.com/auth/signup"
  );
});

await test("with no account listed the default is asked, and the answer names the account connect used", async () => {
  const { run, sent } = standIn(mine, { requestsPerPull: 250 }, undefined, []);
  const result = await run(call(pull, {}));
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(sent[0]?.account, undefined);
  // The stand-in answers a request that names no account as `work`.
  assert.equal(result.success.account, "work");
  assert.ok(readCursor(result.success.cursor)?.accounts.work !== undefined);
});
