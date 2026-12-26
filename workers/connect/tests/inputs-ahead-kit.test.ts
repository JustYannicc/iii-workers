// What a service's own worker sees of an input it asks for ahead: through the kit, on the stand-in
// workers test with, which refuses what connect refuses.
import assert from "node:assert/strict";

import { Result, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import { defineService, InputRefused, inputFor } from "../src/kit.ts";
import { wentTo, withConnect } from "../src/testing.ts";
import { ADA, BO, tasks as described } from "./inputs-ahead-world.ts";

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
