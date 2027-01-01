// connect::accounts::on-changed names the change of status it tells of: the same event_id however
// often it is told, a new one once the status changed, so whoever acts on it acts once.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema, Struct } from "effect";
import { call, CallFailed } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  announceConnected,
  keyOf,
  needsSignIn,
  storedAccount,
  updateAccount,
} from "../src/accounts.ts";
import type { AccountEvent } from "../src/contracts.ts";
import { stepsForget, stepsStep } from "../src/contracts.ts";
import {
  getAccountLive,
  listAccountsLive,
  removeAccountLive,
} from "../src/functions.ts";
import { say } from "../src/said.ts";
import { SignIns } from "../src/sign-in.ts";
import { findStepService } from "../src/steps-records.ts";
import { keepStepAnswer } from "../src/steps-report.ts";
import { connect, makeWorld, open } from "./harness.ts";
import type { Intercept } from "./harness.ts";
import { startProvider } from "./provider.ts";
import { SERVICE } from "./steps-stand-in.ts";
import { PAGE, stepsWorld } from "./steps-world.ts";

const provider = await startProvider();
const { service } = provider;
const asRecord = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Json)
);
const MAIN = { account: "main", service: service.id };

const ordinary = (intercept?: Intercept) => {
  const world = makeWorld({}, intercept);
  const { close, run } = open(world);
  onTestFinished(close);
  return { run, world };
};

/** Each event as its status, and which of the ids it carries, counted from 0 as they came up. */
const told = (events: readonly AccountEvent[]) => {
  const ids = [...new Set(events.map(({ event_id: id }) => id))];
  assert.ok(ids.every((id) => id !== undefined && id !== ""));
  return events.map(({ event_id: id, status }) => [status, ids.indexOf(id)]);
};

const stored = storedAccount(MAIN).pipe(
  Effect.map(Option.getOrThrowWith(() => new Error("no account is stored")))
);
const saysConnected = Effect.gen(function* again() {
  const record = yield* stored;
  yield* announceConnected("Tasks", record, "2026-12-31T12:00:00.000Z");
});
const signedOut = Effect.gen(function* out() {
  yield* needsSignIn(yield* stored, "Tasks", say("credentials.removed"));
});

test("a status told again has the same event_id, and each change of it a new one", async () => {
  const { run, world } = ordinary();
  const exit = await run(
    Effect.gen(function* life() {
      yield* connect(provider, "main");
      yield* saysConnected;
      // Signed in again while it works: connected still, though its record is made anew.
      yield* connect(provider, "main");
      yield* signedOut;
      yield* connect(provider, "main");
      yield* removeAccountLive.handler(MAIN);
      // Another account under the name of the one that was removed.
      yield* connect(provider, "main");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(told(world.events), [
    ["connected", 0],
    ["connected", 0],
    ["connected", 0],
    ["needs_sign_in", 1],
    ["connected", 2],
    ["removed", 3],
    ["connected", 4],
  ]);
});

test("signing in again from the account's row is a change of its own, and the id is in no answer", async () => {
  const { run, world } = ordinary();
  const exit = await run(
    Effect.gen(function* again() {
      yield* connect(provider, "main");
      yield* signedOut;
      // As the page's Sign in again does: a renewal, written into the account as it is stored.
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        service,
        "main",
        [],
        undefined,
        false,
        true
      );
      yield* signIns.finish(provider.consent(url));
      yield* signedOut;
      assert.notEqual((yield* stored).status_id, undefined);
      return [
        yield* getAccountLive.handler(MAIN),
        yield* listAccountsLive.handler({}),
      ];
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(told(world.events), [
    ["connected", 0],
    ["needs_sign_in", 1],
    ["connected", 2],
    ["needs_sign_in", 3],
  ]);
  assert.match(JSON.stringify(exit.value), /"needs_sign_in"/u);
  assert.doesNotMatch(JSON.stringify(exit.value), /status_id/u);
});

test("an account from before these ids gets one with its next write, and keeps it", async () => {
  const { run, world } = ordinary();
  const exit = await run(
    Effect.gen(function* older() {
      yield* connect(provider, "main");
      const at = { key: keyOf(service.id, "main"), scope: "connect.accounts" };
      const before = Struct.omit(asRecord(yield* call(stateGet, at)), [
        "status_id",
      ]);
      yield* call(stateSet, { ...at, value: before });
      assert.equal((yield* stored).status_id, undefined);
      yield* updateAccount(yield* stored, (record) => ({
        ...record,
        labels: ["home"],
      }));
      world.events.length = 0;
      yield* saysConnected;
      yield* saysConnected;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(told(world.events), [
    ["connected", 0],
    ["connected", 0],
  ]);
});

test("when the record cannot be read the account is still told of, under an id of its own", async () => {
  let away = false;
  const { run, world } = ordinary(({ functionId }, proceed) =>
    away && functionId === stateGet.id
      ? Effect.fail(
          new CallFailed({
            code: "TIMEOUT",
            functionId,
            message: "The state worker did not answer.",
          })
        )
      : proceed
  );
  const exit = await run(
    Effect.gen(function* unread() {
      yield* connect(provider, "main");
      const record = yield* stored;
      away = true;
      yield* announceConnected("Tasks", record, "2026-12-31T12:00:00.000Z");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(told(world.events), [
    ["connected", 0],
    ["connected", 1],
  ]);
});

test("an account its worker signs in keeps the event_id when only the reason is another", async () => {
  const steps = stepsWorld();
  onTestFinished(steps.close);
  steps.worker.confirmed = true;
  const exit = await steps.run(
    Effect.gen(function* life() {
      yield* call(stepsStep, { page: PAGE, service: SERVICE });
      const chat = Option.getOrThrow(yield* findStepService(SERVICE));
      yield* keepStepAnswer(chat, "main", { kind: "sign_in_again", ok: false });
      yield* keepStepAnswer(chat, "main", {
        kind: "permission_missing",
        ok: false,
      });
      yield* keepStepAnswer(chat, "main", { ok: true });
      yield* call(stepsForget, { account: "main", service: SERVICE });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(told(steps.world.events), [
    ["connected", 0],
    ["needs_sign_in", 1],
    ["needs_sign_in", 1],
    ["connected", 2],
    ["removed", 3],
  ]);
});
