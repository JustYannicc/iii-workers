// An Amazon device account's customer id and device live only in its grant in the token store:
// the record in state keeps the customer's opaque id, marked `identity_hashed`, and no `client_id`.
// A new sign-in writes it so; a record from before is rewritten the first time it is read, once
// its grant is read back and holds the facts; signing in again, renewal, removal and the device
// read work before and after; and the connect a deployment may roll back to still reads it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Deferred, Effect, Exit, Fiber, Option, Schema, Struct } from "effect";
import { call, EvlogLogger } from "iii-effect";
import { stateGet, stateSet, stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { accountDeviceLive } from "../src/account-device.ts";
import {
  AccountRecord,
  needsSignIn,
  shownIdentity,
  storedAccount,
} from "../src/accounts.ts";
import { deviceClientId } from "../src/amazon-sign-in.ts";
import { recover } from "../src/check.ts";
import {
  getAccountLive,
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { decodeGrant, encodeGrant } from "../src/grant.ts";
import type { Grant } from "../src/grant.ts";
import { say } from "../src/said.ts";
import { tokenName } from "../src/token-store.ts";
import { CUSTOMER_ID, CUSTOMER_NAME } from "./amazon-stand-in.ts";
import type { AmazonStandIn } from "./amazon-stand-in.ts";
import { as, OWNER, read, SERVICE, setUp, signIn } from "./amazon-world.ts";
import { OldAccountRecord } from "./fixtures/stored-333cef97.ts";
import { open, SCOPES } from "./harness.ts";
import type { Intercept, World } from "./harness.ts";

const DEVICE_TYPE = "A2CZJZGLK2JJVM";
const OTHER_CUSTOMER = "amzn1.account.ANOTHERCUSTOMER2";
const keyOf = (account: string) => `${SERVICE}:${account}`;
const KEY = keyOf("us");
const opaqueOf = (id: string) =>
  createHash("sha256")
    .update(`connect/account-identity/v1\u0000${id}`)
    .digest("hex");
const OPAQUE = opaqueOf(CUSTOMER_ID);

const asObject = Schema.decodeUnknownSync(
  Schema.Record(Schema.String, Schema.Unknown)
);

/** The serial of the device the stand-in registered last. */
const serialOf = (stand: AmazonStandIn) =>
  stand.codePairs.at(-1)?.code_data.device_serial ?? "";

/** What must never be in state, an event or a log: the customer id, the serial, the client id. */
const private_ = (stand: AmazonStandIn) => {
  const serial = serialOf(stand);
  assert.match(serial, /^[A-Za-z0-9]{40}$/u);
  return [CUSTOMER_ID, serial, deviceClientId(serial, DEVICE_TYPE)];
};

/** Everything connect keeps in state, as one text. */
const stateDump = (world: World) =>
  JSON.stringify(SCOPES.map((scope) => world.records(scope)));

const assertNone = (
  text: string,
  secrets: readonly string[],
  where: string
) => {
  for (const secret of secrets) {
    assert.ok(!text.includes(secret), `${where} holds a private fact`);
  }
};

/** A world that records every log line and every write to connect.accounts. */
const watched = async () => {
  const logs: string[] = [];
  const writes: string[] = [];
  const intercept: Intercept = (asked, proceed) => {
    if (
      (asked.functionId === stateSwap.id || asked.functionId === stateSet.id) &&
      JSON.stringify(asked.payload).includes('"scope":"connect.accounts"')
    ) {
      writes.push(asked.functionId);
    }
    return proceed;
  };
  const set = await setUp(
    {
      onLog: (_level, message) => {
        logs.push(message);
      },
    },
    intercept
  );
  return { ...set, logs, writes };
};

/** Writes a record as it is, under its own account's key. */
const plant = (record: AccountRecord) =>
  call(stateSet, {
    key: keyOf(record.account),
    scope: "connect.accounts",
    value: Schema.encodeSync(AccountRecord)(record),
  });

const storedOf = (account: string) =>
  Effect.gen(function* readStored() {
    const kept = yield* storedAccount({ account, service: SERVICE });
    assert.ok(Option.isSome(kept));
    return kept.value;
  });

const storedNow = storedOf("us");

/**
 * Writes the account back as a connect from before this one kept it: customer id and client id,
 * and, `withId` false, as one from before account ids too.
 */
const asBefore = (
  stand: AmazonStandIn,
  { account = "us", withId = true }: { account?: string; withId?: boolean } = {}
) =>
  Effect.gen(function* writtenBefore() {
    const kept = yield* storedOf(account);
    const before: AccountRecord = {
      ...Struct.omit(
        kept,
        withId ? ["identity_hashed"] : ["identity_hashed", "account_id"]
      ),
      client_id: deviceClientId(serialOf(stand), DEVICE_TYPE),
      identity: { id: CUSTOMER_ID, name: CUSTOMER_NAME },
    };
    yield* plant(before);
    return before;
  });

/** The account's grant in the token store, changed as `change` says. */
const editGrant = (
  world: World,
  change: (grant: Grant) => Grant,
  account = "us"
) => {
  const name = tokenName(SERVICE, account);
  const grant = decodeGrant(world.secrets.get(name) ?? "");
  assert.ok(Option.isSome(grant));
  world.secrets.set(name, encodeGrant(change(grant.value)));
};

/** A fresh connect on the same world: nothing of the grant remembered in memory. */
const restarted = (world: World) => {
  const opened = open(world);
  onTestFinished(opened.close);
  return opened;
};

test("a new sign-in keeps the opaque id, marked, and no client_id; state, events and logs hold no customer id or serial", async () => {
  const { logs, run, service, stand, world } = await watched();
  const exit = await run(
    Effect.gen(function* signingIn() {
      const { last } = yield* signIn(service);
      const device = yield* accountDeviceLive
        .handler({ service: SERVICE })
        .pipe(as(OWNER));
      const wide = JSON.stringify((yield* EvlogLogger).getContext());
      return { device, last, record: yield* storedNow, wide };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { device, last, record, wide } = exit.value;
  assert.equal(last?._tag, "Done");
  assert.deepEqual(record.identity, { id: OPAQUE, name: CUSTOMER_NAME });
  assert.equal(record.identity_hashed, true);
  assert.equal("client_id" in record, false);
  // The grant still answers the device's facts to its owner.
  assert.equal(device.customer_id, CUSTOMER_ID);
  assert.equal(device.device_serial_number, serialOf(stand));
  const secrets = private_(stand);
  assertNone(stateDump(world), secrets, "state");
  assertNone(JSON.stringify(world.events), secrets, "an event");
  assertNone(logs.join("\n"), secrets, "a log");
  assertNone(wide, secrets, "the wide event");
});

test("a record from before is rewritten on its first read, once its grant holds the facts, with its account id in the same write, and only once", async () => {
  const { logs, run, service, stand, world, writes } = await watched();
  const exit = await run(
    Effect.gen(function* migrating() {
      yield* signIn(service);
      const before = yield* asBefore(stand, { withId: false });
      const dumpBefore = stateDump(world);
      const writesBefore = writes.length;
      const first = yield* getAccountLive.handler({ service: SERVICE });
      const afterFirst = yield* storedNow;
      const writesAfterFirst = writes.length;
      const second = yield* getAccountLive.handler({ service: SERVICE });
      const listed = yield* listAccountsLive.handler({});
      return {
        afterFirst,
        afterSecond: yield* storedNow,
        before,
        dumpBefore,
        first,
        listed,
        second,
        writesAfterFirst,
        wide: JSON.stringify((yield* EvlogLogger).getContext()),
        writesAfterSecond: writes.length,
        writesBefore,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const result = exit.value;
  // The record as an older connect kept it holds the customer id.
  assert.ok(result.dumpBefore.includes(CUSTOMER_ID));
  assert.equal(result.before.account_id, undefined);
  assert.match(result.afterFirst.account_id ?? "", /^[\da-f-]{36}$/u);
  assert.deepEqual(result.afterFirst, {
    ...Struct.omit(result.before, ["client_id"]),
    account_id: result.afterFirst.account_id,
    identity: { id: OPAQUE, name: CUSTOMER_NAME },
    identity_hashed: true,
  });
  // The rewrite and the account id are one compare-and-set.
  assert.equal(result.writesAfterFirst, result.writesBefore + 1);
  assert.equal(result.first.account_id, result.afterFirst.account_id);
  // Idempotent: the second read writes nothing and changes nothing.
  assert.equal(result.writesAfterSecond, result.writesAfterFirst);
  assert.deepEqual(result.afterSecond, result.afterFirst);
  // Shown once hashed, never twice: before the rewrite and after it alike.
  for (const answer of [result.first, result.second]) {
    assert.equal(answer.identity.id, OPAQUE);
  }
  assert.ok(result.listed.accounts.every((one) => one.identity.id === OPAQUE));
  const secrets = private_(stand);
  assertNone(stateDump(world), secrets, "state");
  assertNone(JSON.stringify(world.events), secrets, "an event");
  assertNone(logs.join("\n"), secrets, "a log");
  assertNone(result.wide, secrets, "the wide event");
});

for (const [why, account, change] of [
  [
    "keeps no device",
    "nodevice",
    (grant: Grant) => Struct.omit(grant, ["device"]),
  ],
  [
    "keeps another customer",
    "othercustomer",
    (grant: Grant) => ({
      ...grant,
      device: { customer_id: OTHER_CUSTOMER, serial: "x", type: DEVICE_TYPE },
    }),
  ],
] as const) {
  test(`a record from before whose grant ${why} is kept as it is, with one warning that names no id`, async () => {
    const { logs, run, service, stand, world } = await watched();
    const signedIn = await run(
      Effect.gen(function* planting() {
        yield* signIn(service, account);
        return yield* asBefore(stand, { account });
      })
    );
    assert.ok(Exit.isSuccess(signedIn), String(signedIn));
    editGrant(world, change, account);
    const exit = await restarted(world).run(
      Effect.gen(function* reading() {
        const got = yield* getAccountLive.handler({
          account,
          service: SERVICE,
        });
        // Read again: still kept, and not warned of again in this process.
        yield* getAccountLive.handler({ account, service: SERVICE });
        return { got, kept: yield* storedOf(account) };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(exit.value.kept, signedIn.value);
    // Shown hashed all the same.
    assert.equal(exit.value.got.identity.id, OPAQUE);
    const warned = logs.filter((line) =>
      /kept with its customer id/u.test(line)
    );
    assert.equal(warned.length, 1, logs.join("\n"));
    assertNone(warned.join("\n"), private_(stand), "the warning");
  });
}

test("the same person signs in again before the rewrite and after it", async () => {
  const { run, service, stand } = await watched();
  const exit = await run(
    Effect.gen(function* again() {
      yield* signIn(service);
      yield* asBefore(stand);
      // Before the rewrite: the record holds the customer id.
      const unrewritten = yield* signIn(service);
      const afterUnrewritten = yield* storedNow;
      // After it: the record holds the opaque id, marked.
      const rewritten = yield* signIn(service);
      return {
        afterRewritten: yield* storedNow,
        afterUnrewritten,
        rewritten,
        unrewritten,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const result = exit.value;
  assert.equal(result.unrewritten.last?._tag, "Done");
  assert.equal(result.afterUnrewritten.identity.id, OPAQUE);
  assert.equal(result.afterUnrewritten.identity_hashed, true);
  assert.equal(result.rewritten.last?._tag, "Done");
  assert.equal(result.afterRewritten.identity.id, OPAQUE);
});

test("another person signing in under the name is refused, before the rewrite and after it", async () => {
  const { run, service, stand } = await watched();
  const exit = await run(
    Effect.gen(function* another() {
      yield* signIn(service);
      const before = yield* asBefore(stand);
      stand.customer = OTHER_CUSTOMER;
      const otherBefore = yield* signIn(service);
      const keptBefore = yield* storedNow;
      // Rewritten by a read, then tried again.
      yield* getAccountLive.handler({ service: SERVICE });
      const rewritten = yield* storedNow;
      const otherAfter = yield* signIn(service);
      return {
        before,
        keptAfter: yield* storedNow,
        keptBefore,
        otherAfter,
        otherBefore,
        rewritten,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const result = exit.value;
  for (const refused of [result.otherBefore.last, result.otherAfter.last]) {
    assert.ok(refused?._tag === "Failed", JSON.stringify(refused));
    assert.match(refused.reason, /entered by another account/u);
  }
  assert.deepEqual(result.keptBefore, result.before);
  assert.equal(result.rewritten.identity_hashed, true);
  assert.deepEqual(result.keptAfter, result.rewritten);
});

test("a rewritten record is read by the connect it may roll back to, and that connect's copy is marked again here", async () => {
  const { run, service, stand } = await watched();
  const exit = await run(
    Effect.gen(function* rolledBack() {
      yield* signIn(service);
      yield* asBefore(stand);
      yield* getAccountLive.handler({ service: SERVICE });
      const stored = yield* call(stateGet, {
        key: KEY,
        scope: "connect.accounts",
      });
      const old = Schema.decodeUnknownOption(OldAccountRecord)(stored);
      assert.ok(Option.isSome(old), "the older connect drops the record");
      // The older connect writes it back from what it decoded: the mark is gone, the id stays.
      yield* call(stateSet, {
        key: KEY,
        scope: "connect.accounts",
        value: Schema.encodeSync(OldAccountRecord)(old.value),
      });
      const got = yield* getAccountLive.handler({ service: SERVICE });
      return { got, old: old.value, stored, now: yield* storedNow };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { got, now, old, stored } = exit.value;
  assert.equal(asObject(stored).identity_hashed, true);
  assert.equal(old.identity.id, OPAQUE);
  assert.ok(old.identity.id.length > 0);
  assert.equal("identity_hashed" in old, false);
  // Back here, the grant shows it is the opaque id of its customer: marked again, not hashed twice.
  assert.equal(now.identity.id, OPAQUE);
  assert.equal(now.identity_hashed, true);
  assert.equal(got.identity.id, OPAQUE);
});

test("an Amazon account waiting for a person stays waiting when its sign-in moves in the store, as a rename moves it", async () => {
  const { run, service, stand, world } = await watched();
  const exit = await run(
    Effect.gen(function* waiting() {
      yield* signIn(service);
      // Marked on purpose, as a changed sign-in of the suite or a refused renewed token marks it.
      yield* needsSignIn(yield* storedNow, "Audible", say("said.generic"));
      yield* recover(tokenName(SERVICE, "us"), Effect.void);
      const afterRecover = yield* storedNow;
      // A rename moves the grant, which the store announces as a change under the new name.
      yield* renameAccountLive.handler({
        account: "us",
        service: SERVICE,
        to: "renamed",
      });
      yield* recover(tokenName(SERVICE, "renamed"), Effect.void);
      return { afterRecover, renamed: yield* storedOf("renamed") };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { afterRecover, renamed } = exit.value;
  for (const record of [afterRecover, renamed]) {
    assert.equal(record.status, "needs_sign_in");
    assert.equal("client_id" in record, false);
    assert.equal(record.identity.id, OPAQUE);
    assert.equal(record.identity_hashed, true);
  }
  assert.deepEqual(
    world.events.map((event) => event.status),
    ["connected", "needs_sign_in", "removed", "needs_sign_in"]
  );
  assertNone(stateDump(world), private_(stand), "state");
});

test("marking an account as waiting builds on the record as it is then, not on an older copy", async () => {
  // The mark's first read of the record is held until a read has rewritten the record.
  let armed = false;
  const marking = Deferred.makeUnsafe<true>();
  const rewritten = Deferred.makeUnsafe<true>();
  const intercept: Intercept = (asked, proceed) => {
    if (!armed || asked.functionId !== stateGet.id) {
      return proceed;
    }
    armed = false;
    return proceed.pipe(
      Effect.tap(() => Deferred.succeed(marking, true)),
      Effect.tap(() => Deferred.await(rewritten))
    );
  };
  const { run, service, stand } = await setUp({}, intercept);
  const exit = await run(
    Effect.gen(function* race() {
      yield* signIn(service);
      const older = yield* asBefore(stand);
      const reader = yield* Effect.forkChild(
        Deferred.await(marking).pipe(
          Effect.andThen(getAccountLive.handler({ service: SERVICE })),
          Effect.tap(() => Deferred.succeed(rewritten, true))
        )
      );
      armed = true;
      yield* needsSignIn(older, "Audible", say("said.generic"));
      yield* Fiber.join(reader);
      return yield* storedNow;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const record = exit.value;
  assert.equal(record.status, "needs_sign_in");
  assert.equal(record.identity.id, OPAQUE);
  assert.equal(record.identity_hashed, true);
  assert.equal("client_id" in record, false);
});

test("after a rollback wrote the record back unmarked, the same person signs in again and under no second name", async () => {
  const { run, service } = await watched();
  const exit = await run(
    Effect.gen(function* rolledBack() {
      yield* signIn(service);
      // As the connect a deployment may roll back to writes it back: the opaque id, no mark.
      const unmarked = Struct.omit(yield* storedNow, ["identity_hashed"]);
      yield* plant(unmarked);
      const again = yield* signIn(service);
      const afterAgain = yield* storedNow;
      yield* plant(unmarked);
      const second = yield* signIn(service, "second");
      return { afterAgain, again, second };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { afterAgain, again, second } = exit.value;
  assert.equal(again.last?._tag, "Done", JSON.stringify(again.last));
  assert.equal(afterAgain.identity.id, OPAQUE);
  assert.equal(afterAgain.identity_hashed, true);
  assert.ok(second.last?._tag === "Failed", JSON.stringify(second.last));
  assert.match(second.last.reason, /already connected under another name/u);
});

test("after a rollback wrote the record back unmarked, another person is still refused", async () => {
  const { run, service, stand } = await watched();
  const exit = await run(
    Effect.gen(function* rolledBack() {
      yield* signIn(service);
      const unmarked = Struct.omit(yield* storedNow, ["identity_hashed"]);
      yield* plant(unmarked);
      stand.customer = OTHER_CUSTOMER;
      const other = yield* signIn(service);
      return { kept: yield* storedNow, other, unmarked };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { kept, other, unmarked } = exit.value;
  assert.ok(other.last?._tag === "Failed", JSON.stringify(other.last));
  assert.match(other.last.reason, /entered by another account/u);
  assert.deepEqual(kept, unmarked);
});

test("after the rewrite, renewal, the device read and removal at Amazon work from the grant", async () => {
  const { run, service, stand, world } = await watched();
  stand.lifetime = "60";
  const planted = await run(
    Effect.gen(function* planting() {
      yield* signIn(service);
      yield* asBefore(stand);
    })
  );
  assert.ok(Exit.isSuccess(planted), String(planted));
  const exit = await restarted(world).run(
    Effect.gen(function* afterwards() {
      yield* getAccountLive.handler({ service: SERVICE });
      const rewritten = yield* storedNow;
      const renewalsBefore = stand.renewals.length;
      // Due for renewal: renewed at /auth/token with what the grant keeps.
      const answered = yield* requestLive.handler(read());
      const renewed = stand.renewals.length - renewalsBefore;
      const device = yield* accountDeviceLive
        .handler({ service: SERVICE })
        .pipe(as(OWNER));
      yield* removeAccountLive.handler({ account: "us", service: SERVICE });
      const gone = yield* storedAccount({ account: "us", service: SERVICE });
      return { answered, device, gone, renewed, rewritten };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answered, device, gone, renewed, rewritten } = exit.value;
  assert.equal(rewritten.identity_hashed, true);
  assert.equal("client_id" in rewritten, false);
  assert.equal(answered.status, 200);
  assert.equal(renewed, 1);
  assert.deepEqual(device, {
    customer_id: CUSTOMER_ID,
    device_serial_number: serialOf(stand),
    device_type: DEVICE_TYPE,
  });
  assert.ok(Option.isNone(gone));
  assert.equal(stand.deregisters.length, 1);
  assert.equal(stand.deregisters[0]?.token, stand.tokens.at(-1));
});

test("an identity stored as the opaque id is shown as it is, never hashed twice", () => {
  const hashed = { id: OPAQUE, name: OPAQUE };
  assert.deepEqual(
    shownIdentity({ identity: hashed, identity_hashed: true }, true),
    hashed
  );
  // One that still holds the customer id is hashed once, the name with it when it is the id.
  assert.deepEqual(
    shownIdentity({ identity: { id: CUSTOMER_ID, name: CUSTOMER_ID } }, true),
    hashed
  );
  assert.deepEqual(
    shownIdentity({ identity: { id: CUSTOMER_ID, name: CUSTOMER_NAME } }, true),
    { id: OPAQUE, name: CUSTOMER_NAME }
  );
});
