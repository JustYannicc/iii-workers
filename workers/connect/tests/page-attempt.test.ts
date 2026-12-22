import assert from "node:assert/strict";

import * as Schema from "effect/Schema";
import { fakeConsole } from "iii-effect-ui/testing";
import { onTestFinished, test } from "vitest";

import { accountAttempt } from "../src/contracts.ts";
import { attemptWords, GENERIC } from "../ui/src/failure-words.ts";
import {
  announcement,
  problems,
  snapshot,
  waitState,
} from "../ui/src/state.ts";
import { answers } from "./service-answers.ts";

type Outcome = typeof accountAttempt.output.Type;
const read = accountAttempt.id;
const failed = {
  state: "failed",
  service: "aws",
  reason: { key: "device-sign-in.declined", text: "never show this" },
} as const;
const waiting = { state: "waiting", service: "aws" } as const;
const first = { account: "work", attempt: "first", suite: "aws", name: "AWS" };

const page = (
  answer: (
    input: typeof accountAttempt.input.Type
  ) => Outcome | Promise<Outcome>
) => {
  const lists = answers([]);
  const host = fakeConsole((id, input) =>
    id === read
      ? answer(Schema.decodeUnknownSync(accountAttempt.input)(input))
      : lists(id, input)
  );
  const registry = host.registry();
  onTestFinished(() => {
    registry.dispose();
  });
  registry.mount(waitState);
  registry.mount(snapshot);
  const start = (attempt: string) => {
    registry.set(waitState, { type: "start", entry: { ...first, attempt } });
  };
  const settled = async () => {
    const done = Promise.withResolvers<true>();
    onTestFinished(
      registry.subscribe(
        waitState,
        (state) => {
          if (state.waiting.length === 0) {
            done.resolve(true);
          }
        },
        { immediate: true }
      )
    );
    await done.promise;
  };
  return { registry, start, settled, calls: host.calls, fire: host.fire };
};

test("a tab can fail without an account event, and a read failure leaves the fallback in place", async () => {
  let count = 0;
  const { registry, start, settled, calls } = page(() => {
    count += 1;
    if (count === 1) {
      throw new Error("Not available");
    }
    return count === 2 ? waiting : failed;
  });
  start("first");
  await settled();
  assert.deepEqual(
    calls
      .filter((each) => each.functionId === read)
      .map((each) => each.payload),
    Array.from({ length: 3 }, () => ({ attempt: "first" }))
  );
  assert.deepEqual(registry.get(problems), {
    aws: "AWS was not connected, because access was declined at AWS.",
  });
  assert.equal(registry.get(announcement)?.text, registry.get(problems).aws);
  assert.equal(attemptWords("unknown.failure", "AWS"), GENERIC);
});

test("a sign-in that would have turned a service off, or met another, says what became of the account", () => {
  assert.match(
    attemptWords("sign-in.would-turn-off", "Google"),
    /^Google did not allow everything the services already on need, so nothing was changed\./u
  );
  assert.equal(
    attemptWords("sign-in.account-changed", "Google"),
    "This account changed while you were signing in. Start again."
  );
});

test("the mismatch on the row names the attempted callback without repeating provider text", async () => {
  const sent = "https://before.example.com:8443/connect/callback";
  const { registry, start, settled } = page(() => ({
    ...failed,
    reason: { key: "sign-in.redirect-mismatch", text: "never show this" },
    redirect_uri: sent,
  }));
  start("first");
  await settled();
  const message = registry.get(problems).aws ?? "";
  assert.ok(message.includes(sent));
  assert.ok(!message.includes("never show this"));
});

test("a blocked sign-in points to the tab without repeating the attempt's text", async () => {
  const { registry, start, settled } = page(() => ({
    ...failed,
    reason: { key: "connecting.not-yet", text: "never show this" },
  }));
  start("first");
  await settled();
  const message =
    "This service cannot be connected yet. Check the sign-in tab to see why.";
  assert.deepEqual(registry.get(problems), { aws: message });
  assert.equal(registry.get(announcement)?.text, message);
});

test("gone stops waiting quietly, including an MCP handoff", async () => {
  const { registry, start, settled } = page(() => ({
    service: "",
    state: "gone",
  }));
  start("first");
  await settled();
  assert.deepEqual(registry.get(problems), {});
  assert.equal(registry.get(announcement), null);
});

test("an attempt connect forgets ends its wait, though Continue marked it as being checked", async () => {
  const answer = Promise.withResolvers<Outcome>();
  const { registry, start, settled } = page(async () => await answer.promise);
  start("first");
  const [wait] = registry.get(waitState).waiting;
  assert.ok(wait !== undefined);
  registry.set(waitState, { type: "checking", wait });
  answer.resolve({ service: "", state: "gone" });
  await settled();
  assert.deepEqual(registry.get(problems), {});
});

test("a retry ignores the previous attempt and refreshes accounts on success", async () => {
  const old = Promise.withResolvers<typeof failed>();
  const requests: (typeof accountAttempt.input.Type)[] = [];
  const { registry, start, settled, calls } = page(
    async (input): Promise<Outcome> => {
      requests.push(input);
      return requests.length === 1
        ? await old.promise
        : { state: "done", service: "aws", account: "work" };
    }
  );
  start("first");
  assert.deepEqual(requests, [{ attempt: "first" }]);
  start("second");
  old.resolve(failed);
  await settled();
  assert.deepEqual(requests, [{ attempt: "first" }, { attempt: "second" }]);
  assert.deepEqual(registry.get(problems), {});
  assert.equal(registry.get(announcement)?.text, "AWS is connected.");
  assert.equal(
    calls.filter((each) => each.functionId === "connect::accounts::list")
      .length,
    2
  );
});

test("stopping another suite leaves the original read in flight and ignores the late failure", async () => {
  const earlier = Promise.withResolvers<typeof failed>();
  const other = Promise.withResolvers<Outcome>();
  const { registry, start, settled, calls } = page(
    async ({ attempt }) =>
      await (attempt === "first" ? earlier.promise : other.promise)
  );
  start("first");
  registry.set(waitState, {
    type: "start",
    entry: { suite: "music", name: "Music", attempt: "second" },
  });
  registry.set(waitState, { type: "stop", suite: "music" });
  other.resolve({ ...failed, service: "music" });
  earlier.resolve(failed);
  await settled();
  assert.deepEqual(
    calls
      .filter((each) => each.functionId === read)
      .map((each) => each.payload),
    [{ attempt: "first" }, { attempt: "second" }]
  );
  assert.deepEqual(Object.keys(registry.get(problems)), ["aws"]);
});

test("an event about an earlier login cannot end the current account's attempt", async () => {
  let reads = 0;
  const { registry, start, fire, settled } = page(() => {
    reads += 1;
    return reads < 3 ? waiting : failed;
  });
  start("first");
  const event = {
    account: "work",
    at: "2026-03-01T09:00:00Z",
    message: "Connected.",
    service: "aws",
    status: "connected",
  };
  await fire("connect::accounts::on-changed", event);
  assert.equal(registry.get(waitState).waiting[0]?.attempt, "first");
  await fire("connect::accounts::on-changed", {
    ...event,
    status: "needs_sign_in",
  });
  await settled();
  assert.match(registry.get(problems).aws ?? "", /access was declined/u);
});

test("a web attempt finishing after Continue clears Reopen even without an account event", async () => {
  const answer = Promise.withResolvers<Outcome>();
  const { registry, settled } = page(async () => await answer.promise);
  const entry = {
    ...first,
    suite: "asvz",
    name: "ASVZ",
    inBrowser: { service: "asvz" },
  };
  registry.set(waitState, { type: "start", entry });
  registry.set(waitState, { type: "continued", wait: entry });
  assert.equal(registry.get(waitState).undo.length, 1);
  answer.resolve({ state: "done", account: "work", service: "asvz" });
  await settled();
  assert.deepEqual(registry.get(waitState).undo, []);
});

test("a refused web check without status arguments uses the plain retry message", () => {
  assert.equal(
    attemptWords("web-accounts.reason.check-status", "LinkedIn"),
    "The site refused the sign-in check. Try signing in again later."
  );
});
