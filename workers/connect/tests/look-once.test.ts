// A failure says once that the change may have been made: in its reason, for a request, or beside it
// where `may_have_run` says so, for a tool call. Never in both, whoever built it.
import assert from "node:assert/strict";

import { Exit } from "effect";
import { test } from "vitest";

import {
  maybeMade,
  noClearAnswer,
  notSent,
  toolFailed,
  toolRefused,
} from "../src/failures.ts";
import {
  ServiceRefused,
  ServiceUnavailable,
  wasNotAsked,
  wasNotSent,
  withoutAdvice,
} from "../src/kit.ts";
import { say } from "../src/said.ts";
import { signedIn } from "./redirecting.ts";

/** How often a failure's message asks to look first. */
const looks = (failure: { readonly message: string }) =>
  failure.message.match(/look before/giu)?.length ?? 0;

test("a request that may have arrived says it in its reason, and leaves may_have_run out", () => {
  const failure = maybeMade("tasks", say("said.kind.timeout"));
  assert.equal(looks(failure), 1, failure.message);
  assert.equal(failure.may_have_run, undefined);
  assert.match(failure.message, /^No usable answer from tasks/u);
});

test("a tool call says it beside its reason", () => {
  const unclear = say("tools.unclear", { kind: say("said.kind.timeout") });
  const redirected = { code: "other", mayHaveRun: true, status: 302 };
  for (const failure of [
    noClearAnswer("tasks", unclear),
    toolFailed("Tasks", redirected, say("tools.redirected")),
    toolRefused("Tasks", "limit", true),
  ]) {
    assert.equal(looks(failure), 1, failure.message);
    assert.equal(failure.may_have_run, true);
  }
});

test("one of which nothing went out says nowhere that it may have been made", () => {
  const failure = notSent("tasks", say("said.kind.transport"));
  assert.equal(looks(failure), 0, failure.message);
  assert.equal(failure.may_have_run, undefined);
  assert.ok(wasNotSent(failure) && !wasNotAsked(failure));
});

/** The failures a change sent to these paths of a service on this machine ends in. */
const changing = async (paths: readonly string[]) => {
  const { kit, leadsTo, run } = await signedIn();
  leadsTo("https://login.example.com/sign-in");
  return await Promise.all(
    paths.map(async (path) => {
      const exit = await run(kit.send({ method: "POST", path }));
      assert.ok(Exit.isFailure(exit), path);
      const [reason] = exit.cause.reasons;
      assert.ok(reason?._tag === "Fail", String(exit));
      return reason.error;
    })
  );
};

test("so it is through the kit: the connection broke off, the answer did, or it was redirected or failed", async () => {
  const failures = await changing(["/gone", "/half", "/to/302", "/no/502"]);
  for (const failure of failures) {
    assert.equal(looks(failure), 1, failure.message);
    assert.ok(!("may_have_run" in failure));
    assert.ok(!wasNotAsked(failure) && !wasNotSent(failure), failure.message);
  }
  assert.ok(failures[0] instanceof ServiceUnavailable);
});

test("a worker that knows where to look takes connect's advice off, by its phrase alone", async () => {
  const failures = await changing(["/gone", "/half", "/to/302", "/no/502"]);
  for (const failure of failures) {
    assert.ok(
      failure instanceof ServiceRefused || failure instanceof ServiceUnavailable
    );
    const { reason } = failure;
    const first = withoutAdvice(failure);
    assert.ok(first !== "" && reason.startsWith(first), reason);
    assert.doesNotMatch(first, /change was made|look before/u);
    // The same words without the phrase are somebody else's.
    assert.equal(withoutAdvice({ reason }), reason);
  }
  const [refused] = await changing(["/no/400"]);
  assert.ok(refused instanceof ServiceRefused);
  assert.equal(withoutAdvice(refused), refused.reason);
});
