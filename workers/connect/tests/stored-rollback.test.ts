// What connect stores must still be read by the connect a deployment may roll back to (333cef97,
// frozen in fixtures/stored-333cef97.ts), which drops a record it cannot decode, from listings too;
// and this connect must read what that one, and the connect before this format, stored.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema, Struct } from "effect";
import { call } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";
import { test } from "vitest";

import { AccountRecord, needsSignIn, services } from "../src/accounts.ts";
import { Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import {
  EARLIER,
  fromSaying,
  knowService,
  nameOf,
  say,
  sayingOf,
  statusSaid,
} from "../src/said.ts";
import { OldAccountRecord, OldService } from "./fixtures/stored-333cef97.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();

const TASKS = { id: "tasks", name: "Tasks" };
knowService(TASKS);

/** As records.ts decodes a stored value, at 333cef97 and now. */
const oldRead = Schema.decodeUnknownOption(OldAccountRecord);
const newRead = Schema.decodeUnknownOption(AccountRecord);

/** A record's reasons as they may be stored, by any connect or anything else. */
interface StoredReasons {
  readonly reason?: unknown;
  readonly reason_said?: unknown;
}

const asObject = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown)
);

test("an account this connect marked as needing a person is kept by the connect it may roll back to", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const reason = say("service-owners.named", { service: nameOf(TASKS) });
  const detail = say("check.answered", {
    answer: statusSaid(401),
    service: nameOf(TASKS),
  });
  const exit = await run(
    Effect.gen(function* marked() {
      const { record } = yield* connect(provider, "main");
      yield* services.set("tasks", provider.service);
      yield* needsSignIn(record, "Tasks", reason, detail);
      return yield* call(stateGet, {
        key: "tasks:main",
        scope: "connect.accounts",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const stored = asObject(exit.value);
  // Each reason is connect's sentence, with its phrase beside it.
  assert.equal(stored.reason, reason.text);
  assert.deepEqual(stored.reason_said, sayingOf(reason));
  assert.equal(stored.last_error, detail.text);
  assert.deepEqual(stored.last_error_said, sayingOf(detail));
  const old = oldRead(exit.value);
  assert.ok(Option.isSome(old), "the older connect drops the record");
  assert.equal(old.value.status, "needs_sign_in");
  assert.equal(old.value.reason, reason.text);
  assert.equal(old.value.last_error, detail.text);
  // Read back here, it is the phrase again.
  const now = newRead(exit.value);
  assert.ok(Option.isSome(now));
  assert.deepEqual(now.value.reason, sayingOf(reason));
  assert.deepEqual(now.value.last_error, sayingOf(detail));
});

test("records the older connects wrote are read here, and none is dropped", async () => {
  const fitting = sayingOf(
    say("service-owners.named", { service: nameOf(TASKS) })
  );
  const kinds = {
    // As connect wrote it before phrases: free text, which is never shown.
    legacy: {
      last_error: "invalid_grant: token sk_live_0123456789 expired",
      reason: "Your key approval code 739201 was refused",
    },
    // As connect wrote it between phrases and this format: the phrase in the reason's own place.
    phrased: { last_error: fitting, reason: fitting },
    // A phrase in the reason's place that is not one of connect's, and a reason of no known shape.
    planted: {
      last_error: 739_201,
      reason: { args: { service: "approval code 739201" }, id: "nothing.here" },
    },
    // This format, where the text beside a phrase is never what is shown.
    paired: {
      last_error: "approval code 739201",
      last_error_said: fitting,
      reason: "approval code 739201",
      reason_said: fitting,
    },
  } as const;
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* plant() {
      const { record } = yield* connect(provider, "main");
      yield* services.set("tasks", provider.service);
      yield* needsSignIn(record, "Tasks", say("said.generic"));
      const base = Struct.omit(
        asObject(
          yield* call(stateGet, {
            key: "tasks:main",
            scope: "connect.accounts",
          })
        ),
        ["last_error", "last_error_said", "reason", "reason_said"]
      );
      for (const [account, reasons] of Object.entries(kinds)) {
        yield* call(stateSet, {
          key: `tasks:${account}`,
          scope: "connect.accounts",
          value: { ...base, account, ...reasons },
        });
      }
      return yield* listAccountsLive.handler({});
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const shown = new Map(
    exit.value.accounts.map((account) => [account.account, account])
  );
  assert.deepEqual(
    [...shown.keys()].toSorted(),
    ["legacy", "main", "paired", "phrased", "planted"],
    "a stored record was dropped"
  );
  const named = fromSaying(fitting).text;
  const expected = {
    // A reason connect cannot say is left out of the answer, not shown as a placeholder.
    legacy: [undefined, undefined],
    paired: [named, named],
    phrased: [named, named],
    planted: [undefined, undefined],
  };
  for (const [account, [reason, lastError]] of Object.entries(expected)) {
    assert.equal(shown.get(account)?.reason, reason, account);
    assert.equal(shown.get(account)?.last_error, lastError, account);
  }
  const listed = JSON.stringify(exit.value);
  assert.equal(listed.includes("739201"), false, listed);
  assert.equal(listed.includes("sk_live"), false, listed);
});

test("a stored reason reads as the phrase beside it, as a phrase in its place, or as an earlier one", () => {
  const fitting = sayingOf(say("said.generic"));
  const base = {
    account: "main",
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "u-1", name: "ada@example.com" },
    scopes: [],
    service: "tasks",
    status: "needs_sign_in",
  };
  const reasonOf = (stored: StoredReasons) => {
    const read = newRead({ ...base, ...stored });
    assert.ok(Option.isSome(read), JSON.stringify(stored));
    return read.value.reason;
  };
  assert.deepEqual(reasonOf({ reason: "text", reason_said: fitting }), fitting);
  assert.deepEqual(reasonOf({ reason: fitting }), fitting);
  assert.deepEqual(reasonOf({ reason: "text" }), EARLIER);
  assert.deepEqual(reasonOf({ reason_said: fitting }), fitting);
  // A phrase beside the text that is not one of connect's does not let the text through.
  assert.deepEqual(
    reasonOf({ reason: "text", reason_said: { args: {}, id: "nothing.here" } }),
    EARLIER
  );
  assert.deepEqual(reasonOf({ reason: null }), EARLIER);
  assert.equal(reasonOf({}), undefined);
});

test("a service description with declared error codes is kept by the connect it may roll back to, and read back", async () => {
  const declared: Service = {
    ...provider.service,
    errors: { at: "/error/code", codes: ["bad_verification_code"] },
  };
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* registered() {
      yield* services.set("tasks", declared);
      return yield* call(stateGet, {
        key: "tasks",
        scope: "connect.services",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(asObject(exit.value).errors, declared.errors);
  const old = Schema.decodeUnknownOption(OldService)(exit.value);
  assert.ok(Option.isSome(old), "the older connect drops the service");
  assert.equal(old.value.id, declared.id);
  assert.equal("errors" in old.value, false);
  // What the older connect writes back, without the codes, this one reads.
  const back = Schema.decodeUnknownOption(Service)(
    Schema.encodeSync(OldService)(old.value)
  );
  assert.ok(Option.isSome(back));
  assert.equal(back.value.errors, undefined);
});

test("an account the older connect writes back is read here, its reasons as earlier ones", () => {
  const marked = Schema.encodeSync(AccountRecord)({
    account: "main",
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "u-1", name: "ada@example.com" },
    last_error: sayingOf(say("said.generic")),
    reason: sayingOf(say("said.generic")),
    scopes: [],
    service: "tasks",
    status: "needs_sign_in",
  });
  const old = oldRead(marked);
  assert.ok(Option.isSome(old));
  // The older connect rewrites a record from what it decoded, so the phrases beside are gone.
  const rewritten = Schema.encodeSync(OldAccountRecord)(old.value);
  assert.equal("reason_said" in rewritten, false);
  const now = newRead(rewritten);
  assert.ok(Option.isSome(now));
  assert.deepEqual(now.value.reason, EARLIER);
  assert.deepEqual(now.value.last_error, EARLIER);
});
