// The contract a worker implements to drive a sign-in step by step for connect: only connect
// calls it, nobody observes it, and its answers are bounded to what connect's page can draw.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import * as Schema from "effect/Schema";
import { CurrentInvocation } from "iii-effect";
import { test } from "vitest";

import {
  fromConnect,
  MOST_ASKED,
  shownLink,
  StepAnswer,
  workerSteps,
} from "../src/worker-steps.ts";

/** Runs `effect` as if `worker` called it. */
const as =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "bridge::sign-in::step",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

const answer = Schema.decodeUnknownExit(StepAnswer);

/** `count` answers to asked fields. */
const answers = (count: number) =>
  Object.fromEntries(
    Array.from({ length: count }, (_, at) => [`field-${at}`, "x"])
  );
const SOON = "2026-12-14T10:00:00Z";

test("only connect gets past a step function's first line", async () => {
  const connect = await Effect.runPromiseExit(fromConnect.pipe(as("connect")));
  assert.ok(Exit.isSuccess(connect));
  const other = await Effect.runPromiseExit(fromConnect.pipe(as("gateway")));
  assert.ok(Exit.isFailure(other));
  assert.match(String(other.cause), /NotConnect[\s\S]*gateway/u);
  const nobody = await Effect.runPromiseExit(fromConnect);
  assert.ok(Exit.isFailure(nobody));
});

test("a worker's step functions are its own, hidden, unobservable, and ask nobody: a sign-out for good says who calls it", () => {
  const steps = workerSteps("bridge");
  assert.deepEqual(
    [steps.step.id, steps.cancel.id, steps.forget.id],
    [
      "bridge::sign-in::step",
      "bridge::sign-in::cancel",
      "bridge::sign-in::forget",
    ]
  );
  for (const spec of [steps.step, steps.cancel, steps.forget]) {
    const { internal, observable } = spec;
    assert.equal(observable, false);
    assert.equal(internal, true);
  }
  assert.equal(steps.step.onBehalf, "nobody_else");
  assert.equal(steps.cancel.onBehalf, "nobody_else");
  assert.equal(steps.forget.onBehalf, "deletes_for_good");
  assert.match(steps.forget.calledBy ?? "", /^Connect, once the person/u);
});

test("a step shows a QR code or a code, offers another way, asks a few fields, names a tab of iii's browser, is done, or is refused", () => {
  for (const each of [
    { data: "2@abc", expires_at: SOON, show: "qr", sign_in_id: "s1" },
    {
      code: "ABCD-EFGH",
      expires_at: SOON,
      link: "https://web.example.com/link",
      show: "code",
      sign_in_id: "s1",
    },
    {
      ask: [
        { kind: "phone", label: "Phone number", name: "phone" },
        { kind: "password", label: "Two-step password", name: "password" },
      ],
      sign_in_id: "s1",
    },
    { done: { id: "@me:example", name: "Me" } },
    { refused: { why: "The code was wrong three times." } },
    { browser: { tab: "tab_1-a" }, sign_in_id: "s1" },
    {
      data: "2@abc",
      expires_at: SOON,
      instead: { input: { use: "code" }, label: "Use a code instead" },
      show: "qr",
      sign_in_id: "s1",
    },
  ]) {
    assert.ok(Exit.isSuccess(answer(each)), JSON.stringify(each));
  }
});

test("a step that asks too much, shows too much, or names a time badly is refused", () => {
  const field = { kind: "text", label: "Field", name: "field" };
  for (const each of [
    {
      ask: Array.from({ length: MOST_ASKED + 1 }, (_, at) => ({
        ...field,
        name: `field-${at}`,
      })),
      sign_in_id: "s1",
    },
    { ask: [], sign_in_id: "s1" },
    { ask: [{ ...field, kind: "file" }], sign_in_id: "s1" },
    { ask: [{ ...field, name: "Not A Slug" }], sign_in_id: "s1" },
    { data: "x".repeat(4096), expires_at: SOON, show: "qr", sign_in_id: "s1" },
    { code: "x".repeat(40), expires_at: SOON, show: "code", sign_in_id: "s1" },
    { data: "2@abc", expires_at: "in a minute", show: "qr", sign_in_id: "s1" },
    { data: "2@abc", expires_at: SOON, show: "qr", sign_in_id: "a/b" },
    { refused: { why: "" } },
    { browser: { tab: "https://example.com/" }, sign_in_id: "s1" },
    { browser: {}, sign_in_id: "s1" },
    {
      data: "2@abc",
      expires_at: SOON,
      instead: { input: {}, label: "Another way" },
      show: "qr",
      sign_in_id: "s1",
    },
  ]) {
    assert.ok(Exit.isFailure(answer(each)), JSON.stringify(each));
  }
});

test("a step takes at most as many answers as it may ask for", () => {
  const input = Schema.decodeUnknownExit(workerSteps("bridge").step.input);
  assert.ok(
    Exit.isSuccess(
      input({ account: "main", input: answers(4), service: "bridge-chat" })
    )
  );
  assert.ok(
    Exit.isFailure(
      input({ account: "main", input: answers(5), service: "bridge-chat" })
    )
  );
  assert.ok(
    Exit.isFailure(
      input({
        account: "main",
        input: { field: "x".repeat(600) },
        service: "bridge-chat",
      })
    )
  );
});

/** The listed origin with a user written into its address. */
const withUser = new URL("https://link.example.com/pair");
withUser.username = "me";

test("a code's link is drawn only as an https address at an origin the service lists", () => {
  const origins = ["https://link.example.com"];
  assert.equal(
    shownLink("https://link.example.com/pair?code=AB12", origins),
    "https://link.example.com/pair?code=AB12"
  );
  for (const link of [
    "http://link.example.com/pair",
    "https://elsewhere.example.com/pair",
    withUser.href,
    "data:text/html,hello",
    "not an address",
    undefined,
  ]) {
    assert.equal(shownLink(link, origins), undefined, String(link));
  }
  assert.equal(shownLink("https://link.example.com/pair", []), undefined);
});

test("a step names the row's service beside the account, so one worker serves a row per network", () => {
  const steps = workerSteps("bridge");
  const step = Schema.decodeUnknownExit(steps.step.input);
  const forget = Schema.decodeUnknownExit(steps.forget.input);
  assert.ok(Exit.isFailure(step({ account: "main" })));
  assert.ok(
    Exit.isSuccess(step({ account: "main", service: "bridge-whatsapp" }))
  );
  assert.ok(Exit.isFailure(forget({ account: "main" })));
  assert.ok(
    Exit.isSuccess(forget({ account: "main", service: "bridge-signal" }))
  );
});
