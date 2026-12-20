import assert from "node:assert/strict";

import { AccountNotFound, getAccount, UnknownService } from "connect/contracts";
import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import { NoPerson, thePerson } from "../src/index.ts";

// Connect standing in: two accounts of one service, owned by different people, and one whose
// record names nobody.
const owners: Record<string, { id: string; name: string }> = {
  empty: { id: " ", name: "" },
  personal: { id: "me@example.com", name: "me@example.com" },
  work: { id: "someone-else@example.com", name: "someone-else@example.com" },
};
const asked: unknown[] = [];
const connect = implement(getAccount, (ref) =>
  Effect.sync(() => {
    asked.push(ref);
    const account = ref.account ?? "personal";
    if (account === "steps") {
      return {
        account,
        display_name: "Office",
        service: ref.service,
        status: "connected" as const,
      };
    }
    return {
      account,
      connected_at: "2026-01-01T00:00:00Z",
      default: account === "personal",
      identity: owners[account] ?? { id: "", name: "" },
      labels: [],
      scopes: [],
      service: ref.service,
      services: [ref.service],
      sign_in_url:
        "http://127.0.0.1:3111/connect/start?service=mail&account=personal",
      status: "connected" as const,
    };
  })
);

// A function that sends a note to the person themselves: the account is its own argument.
const remind = defineFunction({
  description: "Sends the person a reminder.",
  error: Schema.Union([NoPerson, AccountNotFound, UnknownService]),
  id: "mail::remind",
  input: Schema.Struct({
    account: Schema.optionalKey(Schema.String),
    text: Schema.String,
  }),
  onBehalf: "sends_to_person",
  output: Schema.Struct({ to: Schema.String }),
});
const remindLive = implement(remind, () =>
  thePerson({ service: "mail" }).pipe(
    Effect.catchTag("CallFailed", (failed) => Effect.die(failed)),
    Effect.map((person) => ({ to: person.id }))
  )
);

const run = async <A, E>(effect: Effect.Effect<A, E>) =>
  await Effect.runPromise(Effect.result(effect));

const send = async (input: { account?: string; text: string }) => {
  asked.length = 0;
  return await run(
    call(remind, input).pipe(
      Effect.provide(
        serve(remindLive, connect).pipe(Layer.provideMerge(testLayer()))
      )
    )
  );
};

test("the person is the owner of the account the call itself acts for", async () => {
  const mine = await send({ text: "hi" });
  assert.ok(mine._tag === "Success", JSON.stringify(mine));
  assert.equal(mine.success.to, "me@example.com");
  assert.deepEqual(asked, [{ service: "mail" }]);

  // The call names another account: the person is that account's owner, never a third party
  // an argument names, because there is no recipient argument at all.
  const work = await send({ account: "work", text: "hi" });
  assert.ok(work._tag === "Success", JSON.stringify(work));
  assert.equal(work.success.to, "someone-else@example.com");
  assert.deepEqual(asked, [{ account: "work", service: "mail" }]);
});

test("an account whose record names nobody is refused", async () => {
  const empty = await send({ account: "empty", text: "hi" });
  assert.ok(
    empty._tag === "Failure" && empty.failure instanceof NoPerson,
    JSON.stringify(empty)
  );
});

test("a worker-driven account label cannot stand in for its owner", async () => {
  const result = await send({ account: "steps", text: "hi" });
  assert.ok(result._tag === "Failure" && result.failure instanceof NoPerson);
});
