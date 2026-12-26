// What one ordinary request asks iii's state worker: its own service once, its account, and no
// list, however many services are registered. The account is read a second time with its sign-in
// on purpose, so one removed meanwhile hands out nothing.
import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { onTestFinished, test } from "vitest";

import { Declared } from "../src/declared-entries.ts";
import { requestLive, setDefaultAccountLive } from "../src/functions.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const SERVICE = provider.service.id;

/** A declarations file that read cleanly, as a deployment has it: it needs no look at state. */
const DECLARED = {
  entries: [],
  file: "read",
  loopback: false,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set<string>(),
} as const;

const Asked = Schema.Struct({
  key: Schema.optional(Schema.String),
  scope: Schema.String,
});

/** The calls to state one request makes, in order, once an account is connected and proven. */
const askedBy = async (account: string | undefined) => {
  const calls: string[] = [];
  const { close, run } = open(
    makeWorld({}, ({ functionId, payload }, proceed) => {
      if (functionId.startsWith("state::")) {
        const { key, scope } = Schema.decodeUnknownSync(Asked)(payload);
        calls.push(
          `${functionId} ${scope}${key === undefined ? "" : ` ${key}`}`
        );
      }
      return proceed;
    })
  );
  onTestFinished(close);
  const input = { method: "GET", path: "/api/me", service: SERVICE } as const;
  const send = requestLive.handler(
    account === undefined ? input : { ...input, account }
  );
  const exit = await run(
    Effect.gen(function* requesting() {
      yield* connect(provider, "main");
      yield* setDefaultAccountLive.handler({
        account: "main",
        service: SERVICE,
      });
      // The first request writes down that the account works; the next has nothing to write.
      yield* send;
      calls.length = 0;
      return yield* send;
    }).pipe(Effect.provideService(Declared, DECLARED))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status, 200);
  return calls;
};

const ITS_ACCOUNT = [
  `state::get connect.accounts ${SERVICE}:main`,
  `state::get connect.accounts ${SERVICE}:main`,
];

test("a request that names its account reads its service once and lists nothing", async () => {
  assert.deepEqual(await askedBy("main"), [
    `state::get connect.services ${SERVICE}`,
    `state::get connect.service-owners ${SERVICE}`,
    ...ITS_ACCOUNT,
  ]);
});

test("a request that names no account reads the chosen default too, and lists nothing", async () => {
  assert.deepEqual(await askedBy(undefined), [
    `state::get connect.services ${SERVICE}`,
    `state::get connect.service-owners ${SERVICE}`,
    `state::get connect.defaults ${SERVICE}`,
    ...ITS_ACCOUNT,
  ]);
});
