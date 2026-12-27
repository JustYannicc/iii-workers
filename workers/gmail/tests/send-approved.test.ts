// A draft goes out through one door: held to what was approved, then the step just before, then the
// one way it was given, and never a second.
import assert from "node:assert/strict";

import { ServiceUnavailable, UnexpectedAnswer } from "connect/service";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { asUnit } from "iii-effect";
import { test } from "vitest";

import { DraftNotFound, NotWhatWasApproved } from "../src/contracts.ts";
import { sendApproved, untilTaken } from "../src/send-approved.ts";
import type { SendResult } from "../src/send-approved.ts";
import { DRAFT, SENDABLE } from "./drafts-there.ts";
import { gmail, ok, refused } from "./harness.ts";

const DRAFT_ID = { account: "work", id: "r1" };
const SENT: SendResult = {
  message: { id: "m10", label_ids: [], thread_id: "t9" },
  result: "sent",
};
const isSend = ({ path }: { readonly path: string }) =>
  path.endsWith("/drafts/send");

/** Runs one send another way, and says in which order what happened. */
const anotherWay = async (
  approved: Parameters<typeof sendApproved>[0]["approved"],
  answer: SendResult = SENT,
  stops = false
) => {
  const steps: string[] = [];
  const { run, sent } = gmail(() => {
    steps.push("look");
    return DRAFT;
  });
  const result = await run(
    sendApproved({
      ...DRAFT_ID,
      approved,
      justBefore: Effect.suspend(() => {
        steps.push("just before");
        return stops ? Effect.fail("stopped" as const) : Effect.void;
      }),
      way: (draft) =>
        Effect.sync(() => {
          steps.push(`send ${draft.account ?? ""} ${draft.id}`);
          return answer;
        }),
    }).pipe(asUnit("test.send", {}))
  );
  return { result, sent, steps };
};

test("any way of sending runs behind the check, and after the step just before", async () => {
  for (const approved of [{ sendable: SENDABLE }, { message_id: "m9" }]) {
    // oxlint-disable-next-line no-await-in-loop -- one send after the other.
    const { result, sent, steps } = await anotherWay(approved);
    assert.ok(result._tag === "Success", JSON.stringify(result));
    assert.deepEqual(result.success, SENT);
    assert.deepEqual(steps, ["look", "just before", "send work r1"]);
    assert.equal(sent.some(isSend), false);
  }
});

test("a draft that is not what was approved goes out no way at all", async () => {
  for (const approved of [
    { sendable: { ...SENDABLE, to: ["cy@example.com"] } },
    { message_id: "m8" },
    { message_id: undefined },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one send after the other.
    const { result, steps } = await anotherWay(approved);
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotWhatWasApproved
    );
    assert.deepEqual(steps, ["look"]);
  }
  const { steps } = await anotherWay({ message_id: "m9" }, SENT, true);
  assert.deepEqual(steps, ["look", "just before"]);
});

test("after an answer nobody can read no other way is tried", async () => {
  const { result, sent, steps } = await anotherWay(
    { message_id: "m9" },
    {
      result: "may_have_gone_out",
      why: new UnexpectedAnswer({ reason: "unread", service: "gmail" }),
    }
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.result, "may_have_gone_out");
  assert.equal(steps.length, 3);
  assert.equal(sent.some(isSend), false);
});

test("Gmail's own way tells the four apart, and asks once", async () => {
  for (const [answer, result] of [
    [ok({ id: "m10", threadId: "t9" }), "sent"],
    [refused(404, "Not Found"), "draft_gone"],
    [refused(503, "Backend Error"), "may_have_gone_out"],
    [refused(302, "Found"), "may_have_gone_out"],
    [refused(303, "See Other"), "may_have_gone_out"],
    [refused(307, "Temporary Redirect"), "may_have_gone_out"],
    [ok({ unexpected: true }), "may_have_gone_out"],
    [refused(400, "Invalid To"), "not_sent"],
    [refused(429, "Too many"), "not_sent"],
  ] as const) {
    const { run, sent } = gmail((request) =>
      isSend(request) ? answer : DRAFT
    );
    // oxlint-disable-next-line no-await-in-loop -- one send after the other.
    const sending = await run(
      sendApproved({ ...DRAFT_ID, approved: { message_id: "m9" } }).pipe(
        asUnit("test.send", {})
      )
    );
    assert.ok(sending._tag === "Success", JSON.stringify(sending));
    assert.equal(sending.success.result, result);
    assert.equal(sent.filter(isSend).length, 1);
  }
  const { run, sent } = gmail(() => refused(404, "Not Found"));
  const gone = await run(
    sendApproved({ ...DRAFT_ID, approved: { message_id: "m9" } }).pipe(
      asUnit("test.send", {})
    )
  );
  assert.ok(gone._tag === "Failure" && gone.failure instanceof DraftNotFound);
  assert.equal(sent.some(isSend), false);
});

test("two sends of one draft never overlap", async () => {
  const steps: string[] = [];
  const { run } = gmail(() => DRAFT);
  const slow = (name: string) =>
    sendApproved({
      ...DRAFT_ID,
      approved: { message_id: "m9" },
      way: () =>
        Effect.gen(function* way() {
          steps.push(`${name} begins`);
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          steps.push(`${name} ends`);
          return SENT;
        }),
    }).pipe(asUnit("test.send", {}));
  await run(Effect.all([slow("one"), slow("two")], { concurrency: 2 }));
  assert.equal(steps.length, 4);
  assert.equal(steps[0]?.split(" ")[0], steps[1]?.split(" ")[0]);
});

const untaken = () =>
  new ServiceUnavailable({
    reason: "connect could not take the request, so nothing was sent",
    said: { args: {}, id: "kit.connect-not-asked" },
    service: "gmail",
  });

test("a look or a send connect never took is tried three times, and none begins after ten seconds", async () => {
  for (const [seconds, expected] of [
    [0, 3],
    [8, 2],
    [11, 1],
  ] as const) {
    for (const one of [
      Effect.fail(untaken()),
      Effect.succeed({ result: "not_sent", why: untaken() } as const),
    ]) {
      let tries = 0;
      const sending = untilTaken(
        Effect.suspend(() => {
          tries += 1;
          return TestClock.adjust(`${seconds} seconds`).pipe(
            Effect.andThen(one)
          );
        })
      );
      // oxlint-disable-next-line no-await-in-loop -- one after the other.
      await Effect.runPromise(
        Effect.result(sending).pipe(Effect.provide(TestClock.layer()))
      );
      assert.equal(tries, expected, `${seconds} s`);
    }
  }
});
