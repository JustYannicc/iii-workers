// An Amazon device account's customer id and device live only in its grant in the token store:
// the record in state keeps the customer's opaque id, marked `identity_hashed`, and no `client_id`.
// A new sign-in writes it so; a record from before is rewritten the first time it is read, once
// its grant is read back and holds the facts; signing in again, renewal, removal and the device
// read work before and after; and the connect a deployment may roll back to still reads it.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Deferred, Effect, Exit, Fiber, Option, Schema, Struct } from "effect";
import { call, EvlogLogger, serve } from "iii-effect";
import { stateGet, stateSet, stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { accountDeviceLive } from "../src/account-device.ts";
import {
  AccountRecord,
  findAccount,
  needsSignIn,
  personConflict,
  publicAccount,
  services,
  shownIdentity,
  storedAccount,
} from "../src/accounts.ts";
import { deviceClientId } from "../src/amazon-identity.ts";
import { AmazonSignIns } from "../src/amazon-sign-in.ts";
import { recover } from "../src/check.ts";
import type { Service } from "../src/contracts.ts";
import {
  getAccountLive,
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { decodeGrant, encodeGrant } from "../src/grant.ts";
import type { Grant } from "../src/grant.ts";
import { defineService } from "../src/kit.ts";
import { say } from "../src/said.ts";
import { registerServiceLive } from "../src/services.ts";
import { tokenName } from "../src/token-store.ts";
import { CUSTOMER_ID, CUSTOMER_NAME } from "./amazon-stand-in.ts";
import type { AmazonStandIn } from "./amazon-stand-in.ts";
import {
  as,
  OWNER,
  read,
  SERVICE,
  settled,
  setUp,
  signIn,
} from "./amazon-world.ts";
import { OldAccountRecord } from "./fixtures/stored-333cef97.ts";
import { open, SCOPES } from "./harness.ts";
import type { Intercept, World } from "./harness.ts";

const DEVICE_TYPE = "A2CZJZGLK2JJVM";
const AMAZON_ACCOUNT = "Amazon account";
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

/**
 * What must never be in an account's record, an event or a log: the customer id, the serial, the
 * device type and the client id.
 */
const private_ = (stand: AmazonStandIn) => {
  const serial = serialOf(stand);
  assert.match(serial, /^[A-Za-z0-9]{40}$/u);
  return [
    CUSTOMER_ID,
    serial,
    DEVICE_TYPE,
    deviceClientId(serial, DEVICE_TYPE),
  ];
};

/**
 * Everything connect keeps in state, as one text, but the registered descriptions: the audible
 * worker's names the app's device type, which every one of its devices shares.
 */
const stateDump = (world: World) =>
  JSON.stringify(
    SCOPES.filter((scope) => scope !== "connect.services").map((scope) =>
      world.records(scope)
    )
  );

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
    key: `${record.service}:${record.account}`,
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
  {
    account = "us",
    marked = false,
    name = CUSTOMER_NAME,
    withId = true,
  }: {
    account?: string;
    /** Marked `identity_hashed` all the same, as a bug or a hand might leave it. */
    marked?: boolean;
    name?: string;
    withId?: boolean;
  } = {}
) =>
  Effect.gen(function* writtenBefore() {
    const kept = yield* storedOf(account);
    const unmarked: AccountRecord = {
      ...Struct.omit(
        kept,
        withId ? ["identity_hashed"] : ["identity_hashed", "account_id"]
      ),
      client_id: deviceClientId(serialOf(stand), DEVICE_TYPE),
      identity: { id: CUSTOMER_ID, name },
    };
    const before: AccountRecord = marked
      ? { ...unmarked, identity_hashed: true }
      : unmarked;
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
  // Amazon's name for the customer is never kept: the account was given none, so it is "Amazon
  // account".
  assert.deepEqual(record.identity, { id: OPAQUE, name: AMAZON_ACCOUNT });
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
    identity: { id: OPAQUE, name: AMAZON_ACCOUNT },
    identity_hashed: true,
  });
  assert.ok(!stateDump(world).includes(CUSTOMER_NAME), "state holds the name");
  // The rewrite and the account id are one compare-and-set.
  assert.equal(result.writesAfterFirst, result.writesBefore + 1);
  assert.equal(result.first.account_id, result.afterFirst.account_id);
  // Idempotent: the second read writes nothing and changes nothing.
  assert.equal(result.writesAfterSecond, result.writesAfterFirst);
  assert.deepEqual(result.afterSecond, result.afterFirst);
  // Shown once hashed, never twice: before the rewrite and after it alike.
  for (const answer of [result.first, result.second]) {
    assert.equal(answer.identity?.id, OPAQUE);
  }
  assert.ok(result.listed.accounts.every((one) => one.identity?.id === OPAQUE));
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
    // The customer id stays without a grant to move it to; Amazon's name goes all the same.
    assert.deepEqual(exit.value.kept, {
      ...signedIn.value,
      identity: { id: CUSTOMER_ID, name: AMAZON_ACCOUNT },
    });
    // Shown hashed all the same.
    assert.equal(exit.value.got.identity?.id, OPAQUE);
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
  assert.equal(got.identity?.id, OPAQUE);
});

test("an Amazon account waiting for a person stays waiting when its sign-in changes in the store, renamed or not", async () => {
  const { run, service, stand, world } = await watched();
  const exit = await run(
    Effect.gen(function* waiting() {
      yield* signIn(service);
      // Marked on purpose, as a changed sign-in of the suite or a refused renewed token marks it.
      yield* needsSignIn(yield* storedNow, "Audible", say("said.generic"));
      yield* recover(tokenName(SERVICE, "us"), Effect.void);
      const afterRecover = yield* storedNow;
      yield* renameAccountLive.handler({
        account: "us",
        service: SERVICE,
        to: "renamed",
      });
      yield* recover(tokenName(SERVICE, "us"), Effect.void);
      return { afterRecover, renamed: yield* storedNow };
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
    ["connected", "needs_sign_in"]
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

test("an identity stored as the opaque id is shown as it is, never hashed twice, and never with the name stored", () => {
  const unnamed = { account: "us" };
  assert.deepEqual(
    shownIdentity(
      {
        ...unnamed,
        identity: { id: OPAQUE, name: OPAQUE },
        identity_hashed: true,
      },
      true
    ),
    { id: OPAQUE, name: AMAZON_ACCOUNT }
  );
  // One that still holds the customer id is hashed once; the name is never the one stored.
  assert.deepEqual(
    shownIdentity(
      { ...unnamed, identity: { id: CUSTOMER_ID, name: CUSTOMER_ID } },
      true
    ),
    { id: OPAQUE, name: AMAZON_ACCOUNT }
  );
  assert.deepEqual(
    shownIdentity(
      {
        account: "books",
        identity: { id: CUSTOMER_ID, name: CUSTOMER_NAME },
        named: true,
      },
      true
    ),
    { id: OPAQUE, name: "books" }
  );
});

/**
 * Names Amazon might give that hold a private fact in a shape a filter on whole values misses,
 * from the device's serial: the name, and the pieces no record, answer, event or log may hold.
 */
const NAMES: readonly (readonly [
  string,
  (serial: string) => {
    readonly name: string;
    readonly pieces: readonly string[];
  },
])[] = [
  [
    "the customer id split by a space",
    () => ({
      name: `Ada ${CUSTOMER_ID.slice(0, 18)} ${CUSTOMER_ID.slice(18)}`,
      pieces: [CUSTOMER_ID.slice(0, 18), CUSTOMER_ID.slice(18)],
    }),
  ],
  [
    "the serial split by a dash",
    (serial) => ({
      name: `${serial.slice(0, 20)}-${serial.slice(20)}`,
      pieces: [serial.slice(0, 20), serial.slice(20)],
    }),
  ],
  [
    "the customer id with a prefix",
    () => ({ name: `id:${CUSTOMER_ID}`, pieces: [CUSTOMER_ID] }),
  ],
  [
    "the customer id with a suffix",
    () => ({ name: `${CUSTOMER_ID}x`, pieces: [CUSTOMER_ID] }),
  ],
];

/** Whether a text holds `value`, case aside. */
const holds = (text: string, value: string) =>
  text.toLowerCase().includes(value.toLowerCase());

/**
 * Every answer that carries the account: the listing, which is also what the Accounts page reads
 * (a row's `who` is an account's identity name there), the account's own answer, and the kit's find.
 */
const everyAnswer = (service: Service) =>
  Effect.gen(function* answers() {
    const listed = yield* listAccountsLive.handler({});
    return {
      got: yield* getAccountLive.handler({ service: SERVICE }),
      kit: yield* defineService(service)
        .find()
        .pipe(Effect.provide(serve(getAccountLive))),
      listed: listed.accounts,
    };
  });

type Answers = Effect.Success<ReturnType<typeof everyAnswer>>;

/** Every answer shows `name` beside the opaque id, and the page's row says `name`, never `vendor`. */
const showsOnly = (answers: Answers, name: string, vendor: string) => {
  for (const one of [...answers.listed, answers.got, answers.kit]) {
    assert.deepEqual(one.identity, { id: OPAQUE, name });
  }
  const who = answers.listed
    .filter((one) => one.service === SERVICE)
    .map((one) => one.identity?.name);
  assert.deepEqual(who, [name]);
  assert.ok(
    !who.includes(vendor),
    "the page's row names the account as Amazon does"
  );
};

/** None of `pieces`, case aside, is in `text`. */
const holdsNone = (text: string, pieces: readonly string[], where: string) => {
  for (const piece of pieces) {
    assert.ok(!holds(text, piece), `${where} holds a piece of Amazon's name`);
  }
};

for (const [what, nameOf] of NAMES) {
  test(`a sign-in whose Amazon name holds ${what} stores and shows none of it`, async () => {
    const { logs, run, service, stand, world } = await watched();
    stand.customerName = ({ serial }) => nameOf(serial).name;
    const exit = await run(
      Effect.gen(function* signingIn() {
        const { last } = yield* signIn(service);
        const answers = yield* everyAnswer(service);
        const wide = JSON.stringify((yield* EvlogLogger).getContext());
        return { answers, last, record: yield* storedNow, wide };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const { answers, last, record, wide } = exit.value;
    assert.equal(last?._tag, "Done", JSON.stringify(last));
    const { name, pieces } = nameOf(serialOf(stand));
    assert.deepEqual(record.identity, { id: OPAQUE, name: AMAZON_ACCOUNT });
    showsOnly(answers, AMAZON_ACCOUNT, name);
    for (const [text, where] of [
      [stateDump(world), "state"],
      [JSON.stringify(answers), "an answer"],
      [JSON.stringify(world.events), "an event"],
      [logs.join("\n"), "a log"],
      [wide, "the wide event"],
    ] as const) {
      holdsNone(text, [name, ...pieces], where);
      assertNone(text, private_(stand), where);
    }
  });

  test(`a record from before whose name holds ${what} is never shown with it, and rewritten without it`, async () => {
    const { logs, run, service, stand, world } = await watched();
    const exit = await run(
      Effect.gen(function* migrating() {
        yield* signIn(service);
        const { name } = nameOf(serialOf(stand));
        yield* asBefore(stand, { name });
        // Listed before any read rewrites it: shown without the name already.
        const before = yield* listAccountsLive.handler({});
        const answers = yield* everyAnswer(service);
        return { answers, before, record: yield* storedNow };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const { answers, before, record } = exit.value;
    const { name, pieces } = nameOf(serialOf(stand));
    assert.deepEqual(
      before.accounts.map((one) => one.identity),
      [{ id: OPAQUE, name: AMAZON_ACCOUNT }]
    );
    showsOnly(answers, AMAZON_ACCOUNT, name);
    assert.deepEqual(record.identity, { id: OPAQUE, name: AMAZON_ACCOUNT });
    assert.equal(record.identity_hashed, true);
    holdsNone(stateDump(world), [name, ...pieces], "state");
    assertNone(stateDump(world), private_(stand), "state");
    holdsNone(
      JSON.stringify([before, answers]),
      [name, ...pieces],
      "an answer"
    );
    holdsNone(JSON.stringify(world.events), [name, ...pieces], "an event");
    holdsNone(logs.join("\n"), [name, ...pieces], "a log");
  });

  test(`a record marked by an earlier connect, with a name holding ${what}, is shown by its label and holds it in state after one use`, async () => {
    const { logs, run, service, stand, world, writes } = await watched();
    const exit = await run(
      Effect.gen(function* marked() {
        yield* signIn(service);
        const { name } = nameOf(serialOf(stand));
        // As 8d8d509af kept it: the opaque id, marked, and the name Amazon gave.
        const planted: AccountRecord = {
          ...(yield* storedNow),
          identity: { id: OPAQUE, name },
        };
        yield* plant(planted);
        // Listed first, which writes nothing: shown by its label all the same.
        const listed = yield* listAccountsLive.handler({});
        const writesBefore = writes.length;
        const answers = yield* everyAnswer(service);
        const written = writes.length - writesBefore;
        const kept = yield* storedNow;
        const dump = stateDump(world);
        // Used again: nothing more to write.
        yield* getAccountLive.handler({ service: SERVICE });
        return {
          again: writes.length - writesBefore - written,
          answers,
          dump,
          kept,
          listed,
          planted,
          written,
        };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const { again, answers, dump, kept, listed, planted, written } = exit.value;
    const { name, pieces } = nameOf(serialOf(stand));
    assert.deepEqual(
      listed.accounts.map((one) => one.identity),
      [{ id: OPAQUE, name: AMAZON_ACCOUNT }]
    );
    showsOnly(answers, AMAZON_ACCOUNT, name);
    holdsNone(
      JSON.stringify([listed, answers]),
      [name, ...pieces],
      "an answer"
    );
    holdsNone(JSON.stringify(world.events), [name, ...pieces], "an event");
    holdsNone(logs.join("\n"), [name, ...pieces], "a log");
    // One use sets the stored name to the label, by name alone, in one write; nothing of Amazon's
    // name is left in state.
    assert.equal(written, 1);
    assert.equal(again, 0);
    assert.deepEqual(kept, {
      ...planted,
      identity: { id: OPAQUE, name: AMAZON_ACCOUNT },
    });
    holdsNone(dump, [name, ...pieces], "state after one use");
  });
}

test("a named Amazon account shows its label, an unnamed one Amazon account, and a renamed one its new name before and after its stored name follows", async () => {
  const { run, service, stand } = await watched();
  const exit = await run(
    Effect.gen(function* labels() {
      yield* signIn(service);
      const unnamed = yield* getAccountLive.handler({ service: SERVICE });
      // Another customer, under a name the person gave.
      stand.customer = OTHER_CUSTOMER;
      const signIns = yield* AmazonSignIns;
      const last = yield* settled(yield* signIns.begin(service, "books", true));
      const books = yield* storedOf("books");
      // As a connect from before might write it back: Amazon's name in the stored record.
      yield* plant({
        ...books,
        identity: { ...books.identity, name: CUSTOMER_NAME },
      });
      const named = yield* getAccountLive.handler({
        account: "books",
        service: SERVICE,
      });
      yield* renameAccountLive.handler({
        account: "us",
        service: SERVICE,
        to: "kids",
      });
      const titledStored = yield* storedOf("us");
      const listed = yield* listAccountsLive.handler({});
      const renamed = yield* getAccountLive.handler({
        account: "kids",
        service: SERVICE,
      });
      return {
        books,
        booksStored: yield* storedOf("books"),
        last,
        listed,
        titledStored,
        named,
        renamed,
        renamedStored: yield* storedOf("us"),
        unnamed,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const result = exit.value;
  assert.equal(result.last?._tag, "Done", JSON.stringify(result.last));
  assert.equal(result.unnamed.identity?.name, AMAZON_ACCOUNT);
  assert.equal(result.books.identity.name, "books");
  assert.equal(result.named.identity?.name, "books");
  assert.equal(result.renamed.identity?.name, "kids");
  // The rename left the identity as it was: shown by its new name at once, and stored with it once
  // it is used. Amazon's name written back is gone from state after one use.
  assert.equal(result.titledStored.identity.name, AMAZON_ACCOUNT);
  assert.equal(result.renamedStored.identity.name, "kids");
  assert.equal(result.booksStored.identity.name, "books");
  assert.deepEqual(
    result.listed.accounts.map((one) => [one.account, one.identity?.name]),
    [
      ["books", "books"],
      ["us", "kids"],
    ]
  );
  assert.ok(!JSON.stringify(result.listed).includes(CUSTOMER_NAME));
});

test("a record marked hashed over a raw id, with no stores, no client id and no description, is listed by its opaque id", async () => {
  const { run, service, stand, writes } = await watched();
  const exit = await run(
    Effect.gen(function* bare() {
      yield* signIn(service);
      const before = yield* asBefore(stand, { marked: true });
      const planted = Struct.omit(before, ["client_id", "sites"]);
      yield* plant(planted);
      yield* services.remove(SERVICE);
      const listed = yield* listAccountsLive.handler({});
      const writesBefore = writes.length;
      const found = yield* publicAccount(yield* findAccount(SERVICE, "us"));
      return {
        found,
        listed,
        planted,
        stored: yield* storedNow,
        written: writes.length - writesBefore,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { found, listed, planted, stored, written } = exit.value;
  for (const one of [...listed.accounts, found]) {
    assert.deepEqual(one.identity, { id: OPAQUE, name: AMAZON_ACCOUNT });
  }
  // Nothing on the record but the mark says it is an Amazon one, so nothing rewrites it.
  assert.equal(written, 0);
  assert.deepEqual(stored, planted);
});

test("a marked record whose description is gone but which keeps its stores has its name set on use", async () => {
  const { run, service } = await watched();
  const exit = await run(
    Effect.gen(function* storesKept() {
      yield* signIn(service);
      const planted: AccountRecord = {
        ...(yield* storedNow),
        identity: { id: OPAQUE, name: CUSTOMER_NAME },
      };
      yield* plant(planted);
      yield* services.remove(SERVICE);
      yield* findAccount(SERVICE, "us");
      return { planted, stored: yield* storedNow };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { planted, stored } = exit.value;
  assert.ok(planted.sites !== undefined);
  assert.deepEqual(stored, {
    ...planted,
    identity: { id: OPAQUE, name: AMAZON_ACCOUNT },
  });
});

test("a record from before is not rewritten while its device is only remembered here, not in the store", async () => {
  const { run, service, stand, world, writes } = await watched();
  const exit = await run(
    Effect.gen(function* remembered() {
      // The sign-in leaves its grant, device and all, remembered in this process.
      yield* signIn(service);
      // Under the account's own name, so only the id could be written.
      const before = yield* asBefore(stand, { name: AMAZON_ACCOUNT });
      // The store's copy has lost the device; this process still remembers it.
      editGrant(world, (grant) => Struct.omit(grant, ["device"]));
      const writesBefore = writes.length;
      yield* getAccountLive.handler({ service: SERVICE });
      return {
        before,
        kept: yield* storedNow,
        written: writes.length - writesBefore,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { before, kept, written } = exit.value;
  assert.equal(written, 0);
  assert.deepEqual(kept, before);
});

test("a record from before whose grant keeps the device but no client id is kept as it is, and still renews", async () => {
  const { logs, run, service, stand, world } = await watched();
  // An account of its own: a warning is said once per account in this process.
  const account = "noclient";
  stand.lifetime = "60";
  const planted = await run(
    Effect.gen(function* planting() {
      yield* signIn(service, account);
      // Under the account's own name, so only the id could be written.
      return yield* asBefore(stand, { account, name: AMAZON_ACCOUNT });
    })
  );
  assert.ok(Exit.isSuccess(planted), String(planted));
  editGrant(world, (grant) => Struct.omit(grant, ["client_id"]), account);
  const exit = await restarted(world).run(
    Effect.gen(function* reading() {
      yield* getAccountLive.handler({ account, service: SERVICE });
      const kept = yield* storedOf(account);
      const renewalsBefore = stand.renewals.length;
      const answered = yield* requestLive.handler({ ...read(), account });
      return {
        answered,
        kept,
        renewed: stand.renewals.length - renewalsBefore,
        status: (yield* storedOf(account)).status,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { answered, kept, renewed, status } = exit.value;
  assert.deepEqual(kept, planted.value);
  assert.equal(answered.status, 200);
  assert.equal(renewed, 1);
  assert.equal(status, "connected");
  assert.equal(
    logs.filter((line) => /holds no client id of its device/u.test(line))
      .length,
    1,
    logs.join("\n")
  );
});

test("a request moves the customer id out of an Amazon record, and any other name, as every read does", async () => {
  const { run, service, stand, writes } = await watched();
  const exit = await run(
    Effect.gen(function* requested() {
      yield* signIn(service);
      const send = requestLive.handler({ ...read(), account: "us" });
      // The first request writes down that the account works, too.
      yield* send;
      const ready = yield* storedNow;
      yield* asBefore(stand);
      const before = writes.length;
      yield* send;
      const hashed = yield* storedNow;
      const wrote = writes.length - before;
      yield* plant({
        ...hashed,
        identity: { ...hashed.identity, name: CUSTOMER_NAME },
      });
      yield* send;
      return { hashed, named: yield* storedNow, ready, wrote };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { hashed, named, ready, wrote } = exit.value;
  assert.deepEqual(hashed.identity, { id: OPAQUE, name: AMAZON_ACCOUNT });
  assert.equal(hashed.identity_hashed, true);
  assert.equal("client_id" in hashed, false);
  assert.equal(hashed.account_id, ready.account_id);
  assert.equal(wrote, 1);
  assert.deepEqual(named, hashed);
});

test("a record marked hashed but holding the customer id is shown hashed, rewritten, and matched as unmarked", async () => {
  const { run, service, stand, world } = await watched();
  const exit = await run(
    Effect.gen(function* markedRaw() {
      yield* signIn(service);
      yield* asBefore(stand, { marked: true });
      const listed = yield* listAccountsLive.handler({});
      const got = yield* getAccountLive.handler({ service: SERVICE });
      const rewritten = yield* storedNow;
      // Marked again over the customer id, then signed in again by the same person.
      yield* asBefore(stand, { marked: true });
      const again = yield* signIn(service);
      return { again, got, listed, rewritten };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { again, got, listed, rewritten } = exit.value;
  assert.deepEqual(
    listed.accounts.map((one) => one.identity?.id),
    [OPAQUE]
  );
  assert.equal(got.identity?.id, OPAQUE);
  assert.equal(rewritten.identity.id, OPAQUE);
  assert.equal(rewritten.identity_hashed, true);
  assert.equal("client_id" in rewritten, false);
  assert.equal(again.last?._tag, "Done", JSON.stringify(again.last));
  assertNone(stateDump(world), private_(stand), "state");
  assert.deepEqual(
    shownIdentity(
      {
        account: "us",
        identity: { id: CUSTOMER_ID, name: CUSTOMER_NAME },
        identity_hashed: true,
      },
      true
    ),
    { id: OPAQUE, name: AMAZON_ACCOUNT }
  );
});

test("an Amazon record is rewritten from its grant's device once its description is gone", async () => {
  const { run, service, stand } = await watched();
  const exit = await run(
    Effect.gen(function* gone() {
      yield* signIn(service);
      yield* asBefore(stand);
      yield* services.remove(SERVICE);
      return yield* findAccount(SERVICE, "us");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.identity.id, OPAQUE);
  assert.equal(exit.value.identity_hashed, true);
});

/** A service that signs in with a key, and a record of it that names stores as an Amazon one does. */
const NOTES: Service = {
  api: { base_url: "https://api.notes.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "notes",
  name: "Notes",
};
const notesRecord = (id: string): AccountRecord => ({
  account: "main",
  account_id: "00000000-0000-4000-8000-000000000000",
  client_id: deviceClientId("SERIAL", DEVICE_TYPE),
  connected_at: "2026-12-01T00:00:00.000Z",
  identity: { id, name: id },
  scopes: [],
  service: "notes",
  sites: ["api.notes.example.com"],
  status: "connected",
});

test("a record of another service is never rewritten, whatever it names and whatever its grant keeps", async () => {
  const { run, world } = await watched();
  const record = notesRecord(CUSTOMER_ID);
  world.secrets.set(
    tokenName("notes", "main"),
    encodeGrant({
      access_token: "notes-token",
      client_id: deviceClientId("SERIAL", DEVICE_TYPE),
      device: { customer_id: CUSTOMER_ID, serial: "SERIAL", type: DEVICE_TYPE },
    })
  );
  const exit = await run(
    Effect.gen(function* another() {
      yield* registerServiceLive.handler(NOTES).pipe(as("notes"));
      yield* plant(record);
      yield* findAccount("notes", "main");
      yield* findAccount("notes", "main", "notes", NOTES);
      return yield* storedAccount({ account: "main", service: "notes" });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, Option.some(record));
});

test("for every other service, a stored id that is the opaque id of the person's is someone else", () => {
  const person = "someone-42";
  const hashed = notesRecord(opaqueOf(person));
  assert.equal(personConflict([hashed], "main", person)?.kind, "wrong_person");
  assert.equal(
    personConflict([hashed], "second", person)?.kind,
    undefined,
    "taken for the same person under another name"
  );
  // Only an Amazon device sign-in's records may hold it.
  assert.equal(
    personConflict([hashed], "main", person, undefined, true),
    undefined
  );
  assert.equal(
    personConflict([hashed], "second", person, undefined, true)?.kind,
    "already_connected"
  );
});

/** A record of a suite with nothing registered, naming no stores and no device of its own. */
const bareRecord = Struct.omit(notesRecord(CUSTOMER_ID), [
  "client_id",
  "sites",
]);

for (const [what, record] of [
  ["no client id", bareRecord],
  [
    "a client id of another device",
    { ...bareRecord, client_id: deviceClientId("OTHER", DEVICE_TYPE) },
  ],
] as const) {
  test(`with no description registered, a record with ${what} beside a grant keeping a device is never rewritten`, async () => {
    const { run, world, writes } = await watched();
    world.secrets.set(
      tokenName("notes", "main"),
      encodeGrant({
        access_token: "notes-token",
        client_id: deviceClientId("SERIAL", DEVICE_TYPE),
        device: {
          customer_id: CUSTOMER_ID,
          serial: "SERIAL",
          type: DEVICE_TYPE,
        },
      })
    );
    const exit = await run(
      Effect.gen(function* unregistered() {
        yield* plant(record);
        const writesBefore = writes.length;
        yield* findAccount("notes", "main");
        return {
          stored: yield* storedAccount({ account: "main", service: "notes" }),
          written: writes.length - writesBefore,
        };
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.equal(exit.value.written, 0);
    assert.deepEqual(exit.value.stored, Option.some(record));
  });
}
