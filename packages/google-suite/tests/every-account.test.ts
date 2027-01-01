// everyAccount inside a real function on a test worker, with connect's account list standing in.
import assert from "node:assert/strict";

import {
  AccountNotFound,
  listAccounts,
  ServiceUnavailable,
} from "connect/contracts";
import type { Account } from "connect/contracts";
import { QuestionOpen } from "connect/tool-contract";
import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import { test } from "vitest";

import { everyAccount, Missed, reads, writes } from "../src/index.ts";

const search = defineFunction({
  description: "Finds things in every account, for the test.",
  error: Schema.Union([ServiceUnavailable, AccountNotFound, QuestionOpen]),
  id: "test::things::search",
  input: Schema.Struct({ account: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({
    found: Schema.Array(
      Schema.Struct({ account: Schema.String, hit: Schema.String })
    ),
    missed: Schema.Array(Missed),
  }),
  ...reads,
});

const account = (
  name: string,
  services: string[],
  status: Account["status"] = "connected"
): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: `https://engine.example.com/connect/start?service=gmail&account=${name}`,
  status,
  ...(status === "connected" ? {} : { reason: "Google ended the sign-in." }),
});

const run = async (
  accounts: Account[],
  answer: (
    name: string | undefined
  ) => Effect.Effect<
    string,
    ServiceUnavailable | AccountNotFound | QuestionOpen
  >,
  input: { account?: string } = {},
  options: { connectAway?: boolean } = {}
) => {
  const asked: (string | undefined)[] = [];
  const events: WideEvent[] = [];
  // As connect answers: accounts are kept under their suite, and a filter matches that id.
  const connect = implement(listAccounts, (given) =>
    Effect.succeed({
      accounts: accounts.filter(
        (each) => given.service === undefined || each.service === given.service
      ),
    })
  );
  const functions = serve(
    ...(options.connectAway === true ? [] : [connect]),
    implement(search, (given) =>
      everyAccount("gmail", given.account, (name) => {
        asked.push(name);
        return answer(name);
      }).pipe(
        Effect.map(({ missed, results }) => ({
          found: results.map((each) => ({
            account: each.account,
            hit: each.value,
          })),
          missed,
        }))
      )
    )
  );
  const layer = functions.pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(search, input)).pipe(Effect.provide(layer))
  );
  // The fan-out's own fields on the search's wide event, once it has been written.
  const fanned = async () => {
    await Effect.runPromise(
      waitFor("the search's wide event", () =>
        events.some((each) => "accounts" in each)
      )
    );
    return events.find((each) => "accounts" in each)?.accounts;
  };
  return { asked, fanned, result };
};

test("asks every connected account that has the service on, and lists the ones waiting for a person", async () => {
  const { asked, fanned, result } = await run(
    [
      account("personal", ["gmail", "drive"]),
      account("work", ["gmail"]),
      account("photos-only", ["photos"]),
      account("old", ["gmail"], "needs_sign_in"),
    ],
    (name) => Effect.succeed(`hit in ${name}`)
  );
  assert.deepEqual(
    asked.toSorted((a, b) => String(a).localeCompare(String(b))),
    ["personal", "work"]
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.found.toSorted((a, b) => a.account.localeCompare(b.account)),
    [
      { account: "personal", hit: "hit in personal" },
      { account: "work", hit: "hit in work" },
    ]
  );
  assert.deepEqual(result.success.missed, [
    {
      account: "old",
      reason: "Google ended the sign-in.",
      sign_in_url:
        "https://engine.example.com/connect/start?service=gmail&account=old",
    },
  ]);
  const Names = Schema.Array(Schema.String);
  const event = Schema.decodeUnknownSync(
    Schema.Struct({ answered: Names, failed: Names, waiting: Names })
  )(await fanned());
  assert.deepEqual(
    {
      ...event,
      answered: event.answered.toSorted((a, b) => a.localeCompare(b)),
    },
    { answered: ["personal", "work"], failed: [], waiting: ["old"] }
  );
});

test("one account failing does not sink the others", async () => {
  const { result } = await run(
    [account("personal", ["gmail"]), account("work", ["gmail"])],
    (name) =>
      name === "work"
        ? Effect.fail(
            new ServiceUnavailable({ reason: "timed out", service: "gmail" })
          )
        : Effect.succeed("ok")
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.found, [{ account: "personal", hit: "ok" }]);
  assert.equal(result.success.missed.length, 1);
  assert.equal(result.success.missed[0]?.account, "work");
  assert.match(result.success.missed[0]?.reason ?? "", /timed out/u);
});

test("when every account fails, the caller gets the failure, not an empty result", async () => {
  const { result } = await run([account("personal", ["gmail"])], () =>
    Effect.fail(new ServiceUnavailable({ reason: "down", service: "gmail" }))
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable
  );
});

test("a named account is the only one asked, and its failure is the caller's", async () => {
  const { asked, result } = await run(
    [account("personal", ["gmail"]), account("work", ["gmail"])],
    () =>
      Effect.fail(new ServiceUnavailable({ reason: "down", service: "gmail" })),
    { account: "work" }
  );
  assert.deepEqual(asked, ["work"]);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable
  );
});

test("with no account for the service, connect's own failure and its sign-in link reach the caller", async () => {
  const { asked, result } = await run([account("personal", ["drive"])], () =>
    Effect.fail(
      new AccountNotFound({
        available: [],
        service: "gmail",
        sign_in_url: "https://engine.example.com/connect/start?service=gmail",
      })
    )
  );
  // The default account is asked by name; connect refuses it with its own failure.
  assert.deepEqual(asked, ["personal"]);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AccountNotFound
  );
});

test("marks say read or write, with the account when one is named", () => {
  assert.equal(reads.readOnly, true);
  assert.deepEqual(reads.guard.facts({}), { effect: "read" });
  assert.deepEqual(writes.guard.facts({ account: "work" }), {
    account: "work",
    effect: "write",
  });
  assert.equal("readOnly" in writes, false);
});

test("an account whose sign-in ends between the listing and the ask comes with its link", async () => {
  const { result } = await run(
    [account("personal", ["gmail"]), account("work", ["gmail"])],
    (name) =>
      name === "work"
        ? Effect.fail(
            new AccountNotFound({
              available: [],
              service: "gmail",
              sign_in_url:
                "https://engine.example.com/connect/start?service=gmail&account=work",
            })
          )
        : Effect.succeed("ok")
  );
  assert.ok(result._tag === "Success");
  assert.equal(
    result.success.missed[0]?.sign_in_url,
    "https://engine.example.com/connect/start?service=gmail&account=work"
  );
});

test("when every account waits for a person, nothing is asked and each is listed", async () => {
  const { asked, result } = await run(
    [account("old", ["gmail"], "needs_sign_in")],
    () => Effect.succeed("never")
  );
  assert.deepEqual(asked, []);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.found, []);
  assert.deepEqual(
    result.success.missed.map((each) => each.account),
    ["old"]
  );
});

test("connect not answering is ServiceUnavailable, and no account is asked", async () => {
  const { asked, result } = await run(
    [account("personal", ["gmail"])],
    () => Effect.succeed("never"),
    {},
    { connectAway: true }
  );
  assert.deepEqual(asked, []);
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceUnavailable
  );
});

test("a contract input without an account states the effect alone", () => {
  assert.deepEqual(reads.guard.facts({ query: "x" }), { effect: "read" });
  assert.deepEqual(writes.guard.facts({ account: 3 }), { effect: "write" });
});

test("with no account for the service, the default account is asked by name, and names the result if it answers", async () => {
  // Connect would refuse this unless the service was turned on between the listing and the call.
  const { asked, result } = await run(
    [account("personal", ["google-drive"]), account("work", ["google-drive"])],
    () => Effect.succeed("answered")
  );
  assert.deepEqual(asked, ["personal"]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.found, [
    { account: "personal", hit: "answered" },
  ]);
});

const notDefault = (name: string): Account => ({
  ...account(name, ["google-drive"]),
  default: false,
});

test("with no account for the service and none listed as default, it asks without a name", async () => {
  const { asked, result } = await run(
    [notDefault("home"), notDefault("work")],
    () => Effect.succeed("answered")
  );
  assert.deepEqual(asked, [undefined]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.found, [
    { account: "(default)", hit: "answered" },
  ]);
});

test("a question for the person is the caller's failure, whatever the other accounts answered", async () => {
  const number = `q_${"7".repeat(32)}`;
  const question = new QuestionOpen({ number, service: "Gmail" });
  const { result } = await run(
    [account("personal", ["gmail"]), account("work", ["gmail"])],
    (name) =>
      name === "work" ? Effect.fail(question) : Effect.succeed("a hit")
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof QuestionOpen);
  assert.equal(result.failure.number, number);
});
