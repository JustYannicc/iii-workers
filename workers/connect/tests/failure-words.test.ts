// What the page says of a failure is only its own: a defect, whatever it holds, is the generic
// sentence, and an interruption stays an interruption rather than becoming words.
import assert from "node:assert/strict";

import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import { consoleWorker } from "iii-effect-ui";
import { fakeConsole } from "iii-effect-ui/testing";
import { call } from "iii-effect/client";
import { CallFailed } from "iii-effect/contract";
import { test } from "vitest";

import { linkNewKey } from "../src/contracts.ts";
import {
  causeWords,
  GENERIC,
  RAN,
  inWords,
  SaidHere,
  wordsFor,
} from "../ui/src/failure-words.ts";

const PLANTED = "k-planted-0123456789abcdef";

/** What `inWords` leaves of an effect's failure: its words, or how it ended otherwise. */
const ended = async <A, E extends { readonly _tag: string }>(
  effect: Effect.Effect<A, E>
) => {
  const exit = await Effect.runPromiseExit(inWords(effect, "Notes"));
  assert.ok(Exit.isFailure(exit));
  return exit.cause;
};

const words = (cause: Cause.Cause<SaidHere>) =>
  Option.getOrUndefined(Cause.findErrorOption(cause))?.message;

test("a defect of a string, of an object or of a thrown Error is the generic sentence and holds nothing of the value", async () => {
  const defects = [
    // A string, and an object that is no Error, as the defect.
    Effect.die(PLANTED),
    Effect.die({ key: PLANTED }),
    // What a parser throws quotes what it was given.
    Effect.sync(() => {
      JSON.parse(PLANTED);
    }),
  ];
  const causes = await Promise.all(defects.map(ended));
  for (const cause of causes) {
    assert.equal(words(cause), GENERIC);
    assert.equal(Cause.hasDies(cause), false, "the defect is not kept");
    assert.equal(Cause.pretty(cause).includes(PLANTED), false);
  }
});

test("an interruption stays one and is never turned into words", async () => {
  const cause = await ended(Effect.interrupt);
  assert.ok(Cause.hasInterruptsOnly(cause));
  assert.equal(words(cause), undefined);
});

test("a call that ran and whose answer was lost is not said to have failed, nor to be tried again at once", () => {
  for (const code of ["answer_unwritten", "invalid_output"]) {
    const failed = new CallFailed({
      code,
      functionId: "connect::accounts::remove",
      message: PLANTED,
    });
    assert.equal(wordsFor(failed, "Notes"), RAN, code);
    assert.equal(causeWords(Cause.fail(failed), "Notes"), RAN, code);
  }
  assert.doesNotMatch(RAN, /didn't go through|Try again\.$/u);
});

test("a failure that is none of connect's, or carries a planted message, is the generic sentence", () => {
  const failed = new CallFailed({
    code: "invocation_failed",
    functionId: "connect::accounts::link-new-key",
    message: PLANTED,
  });
  assert.equal(wordsFor(failed, "Notes"), GENERIC);
  assert.equal(causeWords(Cause.fail(failed), "Notes"), GENERIC);
  assert.equal(causeWords(Cause.die(PLANTED), "Notes"), GENERIC);
  assert.equal(wordsFor({ _tag: "Unheard" }, "Notes"), GENERIC);
  assert.equal(
    wordsFor(new SaidHere({ message: "Paste the key again." })),
    "Paste the key again."
  );
});

test("a rejected paste shows only the page's own input advice", async () => {
  const console = fakeConsole(() => ({}));
  const cause = await ended(
    call(linkNewKey, { key: "", service: "notes" }).pipe(
      Effect.provide(consoleWorker(console.iii))
    )
  );
  assert.equal(words(cause), "Enter a value.");
  assert.deepEqual(console.calls, []);
  const untrusted = new CallFailed({
    code: "invalid_input",
    functionId: linkNewKey.id,
    message: PLANTED,
  });
  assert.equal(wordsFor(untrusted), GENERIC);
});
