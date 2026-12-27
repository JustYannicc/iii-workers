// What a service's own worker sees of an input it asks for ahead: through the kit, on the stand-in
// workers test with, which refuses what connect refuses.
import assert from "node:assert/strict";

import { Effect, Result, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  askInput,
  InputNotGiven,
  InputRefused,
  listAccounts,
  removeInput,
  RequestRefused,
} from "../src/contracts.ts";
import { defineService, inputFor } from "../src/kit.ts";
import {
  givenForAnother,
  notGivenFor,
  refusedWith,
  wentTo,
  withConnect,
} from "../src/testing.ts";
import {
  ADA,
  BO,
  ask,
  give,
  send,
  tasks as described,
  world,
} from "./inputs-ahead-world.ts";
import { STATUSES, UNSURE } from "./redirecting.ts";

const tasks = defineService({
  ...described,
  api: { ...described.api, base_url: "https://api.tasks.example.com" },
});
const Whom = Schema.Struct({ id: Schema.String, name: Schema.String });
const askFor = defineFunction({
  description: "Asks the person for a new password for one user.",
  error: Schema.Union([tasks.Failure, InputRefused]),
  id: "tasks::users::ask-for-password",
  input: Whom,
  onBehalf: "nobody_else",
  output: Schema.Struct({ status: Schema.String }),
});
const change = defineFunction({
  description: "Gives a user the password that was asked for.",
  error: tasks.Failure,
  id: "tasks::users::change",
  input: Schema.Struct({ given_for: Schema.String, user: Schema.String }),
  onBehalf: "nobody_else",
  output: Schema.Unknown,
});
const { run, sent } = withConnect(
  serve(
    implement(askFor, (whom) =>
      tasks.askInput({ for: whom, input: "password" })
    ),
    implement(change, ({ given_for: id, user }) =>
      tasks.send({
        body: { password: inputFor("password", id) },
        method: "POST",
        params: { user },
        path: "/api/users/{user}",
      })
    )
  ),
  { body: {}, status: 200 },
  { service: tasks.service }
);

test("an address with an apostrophe is asked for, and what cannot be taken is refused with why", async () => {
  const id = "o'brien@example.com";
  const asked = await run(call(askFor, { id, name: `Sean O'Brien (${id})` }));
  assert.ok(Result.isSuccess(asked));
  assert.equal(asked.success.status, "asked");
  const wrong = [
    { said: /needs an id of 1 to 512 characters/u, whom: { ...BO, id: "" } },
    { said: /needs a name of 1 to 320/u, whom: { ...BO, name: "Bo\nLee" } },
    // What no path can carry is refused now, not once the person has typed a password.
    ...[".", "..", "%2e%2e", "bo\u2028lee", "bo\uD800"].map((none) => ({
      said: /that a request's path can carry/u,
      whom: { ...BO, id: none },
    })),
  ];
  const refused = await Promise.all(
    wrong.map(async ({ whom }) => await run(call(askFor, whom)))
  );
  for (const [at, result] of refused.entries()) {
    assert.ok(Result.isFailure(result));
    assert.ok(result.failure instanceof InputRefused);
    assert.match(result.failure.reason, wrong[at]?.said ?? /never/u);
  }
});

test("a worker that gives one person's password to another finds out in its own tests", async () => {
  const other = await run(call(change, { given_for: BO.id, user: ADA.id }));
  assert.ok(Result.isFailure(other));
  assert.match(other.failure.message, /the request is for another/u);
  assert.ok(
    Result.isSuccess(await run(call(change, { given_for: BO.id, user: BO.id })))
  );
  assert.equal(sent.map(wentTo).at(-1), `POST /api/users/${BO.id}`);
});

const changeOrAsk = defineFunction({
  description:
    "Gives a user the password, or says that it has to be asked for.",
  error: Schema.Union([tasks.Failure, InputNotGiven]),
  id: "tasks::users::change-or-ask",
  input: Schema.Struct({ user: Schema.String }),
  onBehalf: "nobody_else",
  output: Schema.Unknown,
});

/** What connect itself answers a request for this one, while Bo is asked for. */
const refusedByConnect = async (whom: typeof BO, isGiven = false) => {
  const at = world();
  const refused = await at.run(
    ask(BO).pipe(
      Effect.andThen(isGiven ? give("the-password", BO.id) : Effect.void),
      Effect.andThen(
        Effect.flip(send({ password: inputFor("password", whom.id) }, whom.id))
      )
    )
  );
  assert.ok(refused instanceof RequestRefused);
  return refused;
};

const changesOrAsks = implement(changeOrAsk, ({ user }) =>
  tasks.sendGiven({
    body: { password: inputFor("password", user) },
    method: "POST",
    params: { user },
    path: "/api/users/{user}",
  })
);

/** What it ends with when connect answers so. */
const heardOf = async (answer: ReturnType<typeof notGivenFor>) => {
  const { run: runs } = withConnect(serve(changesOrAsks), answer, {
    service: tasks.service,
  });
  return await runs(call(changeOrAsk, { user: BO.id }));
};

test("what waits for somebody else is said by the same failure, with why asking again does not help yet", async () => {
  // As connect answers it, and as the stand-in does for a worker's own tests.
  const answers = [
    await refusedByConnect(ADA, true),
    givenForAnother(tasks.service),
  ];
  const heard = await Promise.all(answers.map(heardOf));
  for (const result of heard) {
    assert.ok(Result.isFailure(result));
    assert.ok(result.failure instanceof InputNotGiven, String(result.failure));
    assert.match(result.failure.message, /^Nothing was sent: .*somebody else/u);
    assert.doesNotMatch(result.failure.message, /ask for it first/u);
  }
});

test("any other refusal of connect's stays a fault in the worker", async () => {
  const at = world();
  const refused = await at.run(
    Effect.flip(send({ password: inputFor("password", ADA.id) }, BO.id))
  );
  assert.ok(refused instanceof RequestRefused);
  const result = await heardOf(refused);
  assert.ok(Result.isFailure(result));
  assert.ok(!(result.failure instanceof InputNotGiven));
});

test("once the hour is over the worker hears that it has to ask first, by a failure it can name", async () => {
  // As connect answers it, and as the stand-in does for a worker's own tests.
  const answers = [await refusedByConnect(BO), notGivenFor(tasks.service)];
  const heard = await Promise.all(answers.map(heardOf));
  for (const result of heard) {
    assert.ok(Result.isFailure(result));
    assert.ok(result.failure instanceof InputNotGiven);
    assert.match(result.failure.message, /ask for it first/u);
  }
});

test("a redirect says nothing of what became of a password that was given, whichever it is", async () => {
  for (const status of STATUSES) {
    const { run: runs, sent: went } = withConnect(
      serve(changesOrAsks),
      { body: {}, headers: { location: "/api/me" }, status },
      { service: tasks.service }
    );
    // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is told apart.
    const result = await runs(call(changeOrAsk, { user: BO.id }));
    assert.ok(Result.isFailure(result), String(status));
    assert.equal(refusedWith(result.failure)?.status, status);
    assert.match(result.failure.message, UNSURE);
    assert.deepEqual(went.map(wentTo), [`POST /api/users/${BO.id}`]);
  }
});

test("nobody can observe whom an input is for", () => {
  assert.equal(askInput.observable, false);
  assert.equal(listAccounts.observable, false);
  assert.equal(removeInput.observable, false);
});
