// A key only its service's own worker can use (a 1Password service account's): plain fields asked
// beside it and kept on the account, read through auth::get_token by that worker alone and only
// for a service whoever runs the engine listed, and checked by that worker, whose report is the
// account's state.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Option } from "effect";
import type { WideEvent } from "evlog";
import { call, CurrentInvocation, eventText, serve } from "iii-effect";
import type { Recognition } from "iii-effect";
import { stateSet, stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { services, storedAccount } from "../src/accounts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import { checksFinished, reportAccount } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import { link, linkNewKeyLive } from "../src/keys.ts";
import { reportAccountLive } from "../src/report.ts";
import { claim, PinnedOwners } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { accountsFrom } from "../ui/src/one-flow/from-rows.ts";
import { suitesOf } from "../ui/src/suites.ts";
import { asAccount, inScope, makeWorld, open } from "./harness.ts";

const KEY = "ops_the-service-account-token-0123456789";

/** A key service whose key only its own worker can use, asking for a vault beside it. */
const vault: Service = {
  api: { base_url: "https://vault.example.com" },
  auth: {
    checked_by: "worker",
    fields: [{ default: "iii secrets", label: "Vault", name: "vault" }],
    in: "header",
    name: "authorization",
    read_by: "owner",
    type: "api_key",
  },
  id: "vaultkeeper",
  name: "Vault keeper",
};

/** Runs `effect` as if `worker` called it. */
const as =
  (worker: string, recognised: Recognition = "recognised") =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "test",
      invocationId: "test",
      recognised: Effect.succeed(recognised),
      within: undefined,
    });

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

/** A world that lists `owners` in CONNECT_OWNER_READS, with the key given to connect alone. */
const world = (
  owners: readonly string[],
  intercept?: Parameters<typeof makeWorld>[1]
) => {
  const made = makeWorld({ owner_reads: owners }, intercept);
  made.secrets.set("VAULTKEEPER_MAIN_KEY", KEY);
  const opened = open(made);
  onTestFinished(opened.close);
  return { made, run: opened.run };
};

const revisionOfKey = Effect.gen(function* revisionOfKey() {
  const issued = yield* authGetTokenLive
    .handler({ provider: vault.id })
    .pipe(as(vault.id));
  assert.ok(issued?.key_revision !== undefined);
  return issued.key_revision;
});

test("a service may ask that its own worker read its key only when whoever runs the engine listed it", async () => {
  const { run } = world([]);
  const exit = await run(
    registerServiceLive.handler(vault).pipe(as("vaultkeeper"), Effect.exit)
  );
  assert.ok(Exit.isSuccess(exit));
  const refusal = failure(exit.value);
  assert.equal(refusal._tag, "ServiceRejected");
  assert.match(refusal.message, /CONNECT_OWNER_READS/u);
});

test("the fields beside a key take their default, refuse a name not asked for, and stay on the account", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.gen(function* fields() {
      yield* registerServiceLive.handler(vault).pipe(as("vaultkeeper"));
      const unknown = yield* link({
        fields: { colour: "blue" },
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      }).pipe(as("vaultkeeper"), Effect.exit);
      const linked = yield* link({
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      }).pipe(as("vaultkeeper"));
      return { linked, unknown };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(failure(exit.value.unknown).message, /no field of that name/u);
  assert.deepEqual(exit.value.linked.fields, { vault: "iii secrets" });
  assert.equal(exit.value.linked.account, "main");
});

test("a caller is its service's worker by its connection: another gets nothing, and an engine that does not answer fails the call", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.gen(function* recognition() {
      const register = registerServiceLive.handler(vault);
      const read = authGetTokenLive.handler({ provider: "vaultkeeper" });
      const early = yield* register.pipe(
        as("vaultkeeper", "unanswered"),
        Effect.exit
      );
      const other = yield* register.pipe(
        as("vaultkeeper", "elsewhere"),
        Effect.exit
      );
      yield* register.pipe(as("vaultkeeper"));
      yield* link({
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      }).pipe(as("vaultkeeper"));
      return {
        early,
        elsewhere: yield* read.pipe(as("vaultkeeper", "elsewhere")),
        other,
        own: yield* read.pipe(as("vaultkeeper")),
        unanswered: yield* read.pipe(
          as("vaultkeeper", "unanswered"),
          Effect.exit
        ),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { early, elsewhere, other, own, unanswered } = exit.value;
  // A defect, which reaches the caller as a CallFailed that its kit tries again.
  assert.ok(Exit.hasDies(early));
  assert.equal(failure(other)._tag, "ServiceRejected");
  assert.ok(own !== null);
  assert.equal(elsewhere, null);
  // Not "nothing is there": the worker asks again.
  assert.equal(failure(unanswered)._tag, "ServiceUnavailable");
});

test("auth::get_token hands the key and its fields to the service's own worker, and to no other", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.gen(function* read() {
      yield* registerServiceLive.handler(vault).pipe(as("vaultkeeper"));
      yield* link({
        fields: { vault: "work secrets" },
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      }).pipe(as("vaultkeeper"));
      const own = yield* authGetTokenLive
        .handler({ provider: "vaultkeeper" })
        .pipe(as("vaultkeeper"));
      const named = yield* authGetTokenLive
        .handler({ provider: "vaultkeeper::main" })
        .pipe(as("vaultkeeper"));
      const other = yield* authGetTokenLive
        .handler({ provider: "vaultkeeper" })
        .pipe(as("gateway"));
      return { named, other, own };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(exit.value.own?.key_revision !== undefined);
  assert.deepEqual(exit.value.own, {
    key_revision: exit.value.own.key_revision,
    api_key: KEY,
    fields: { vault: "work secrets" },
    origin: "https://vault.example.com",
    password: KEY,
    type: "api_key",
    username: "main",
  });
  assert.deepEqual(exit.value.named, exit.value.own);
  assert.equal(exit.value.other, null);
});

test("a report that only says again that the key works tells an open page, and nobody else", async () => {
  let told = 0;
  const { made, run } = world(["vaultkeeper"], ({ functionId }, proceed) => {
    if (functionId !== checksFinished.id) {
      return proceed;
    }
    told += 1;
    return Effect.succeed({});
  });
  const exit = await run(
    Effect.gen(function* again() {
      yield* registerServiceLive.handler(vault).pipe(as("vaultkeeper"));
      yield* link({
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      }).pipe(as("vaultkeeper"));
      const key_revision = yield* revisionOfKey;
      const works = reportAccountLive
        .handler({
          account: "main",
          key_revision,
          ok: true,
          service: "vaultkeeper",
        })
        .pipe(as("vaultkeeper"));
      yield* works;
      const announced = made.events.length;
      assert.equal(told, 0, "the announcement tells the page already");
      yield* works;
      return { announced };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(told, 1);
  assert.equal(made.events.length, exit.value.announced);
});

test("the worker's report is the account's state, it still reads the key after a refusal, and nobody else may report", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.gen(function* report() {
      yield* registerServiceLive.handler(vault).pipe(as("vaultkeeper"));
      yield* link({
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      }).pipe(as("vaultkeeper"));
      const key_revision = yield* revisionOfKey;
      const stranger = yield* reportAccountLive
        .handler({ account: "main", ok: false, service: "vaultkeeper" })
        .pipe(as("gateway"), Effect.exit);
      const refused = yield* reportAccountLive
        .handler({
          account: "main",
          ok: false,
          key_revision,
          reason: "The vault iii secrets was not found.",
          service: "vaultkeeper",
        })
        .pipe(as("vaultkeeper"));
      const stillRead = yield* authGetTokenLive
        .handler({ provider: "vaultkeeper" })
        .pipe(as("vaultkeeper"));
      const working = yield* reportAccountLive
        .handler({
          account: "main",
          key_revision,
          ok: true,
          service: "vaultkeeper",
        })
        .pipe(as("vaultkeeper"));
      const stored = yield* storedAccount({
        account: "main",
        service: "vaultkeeper",
      });
      const permission = yield* reportAccountLive
        .handler({
          account: "main",
          key_revision,
          kind: "permission_missing",
          ok: false,
          reason: "token lacks vault:read on iii secrets",
          service: "vaultkeeper",
        })
        .pipe(as("vaultkeeper"));
      return { permission, refused, stillRead, stored, stranger, working };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.stranger)._tag, "NotOwner");
  assert.equal(exit.value.refused.status, "needs_sign_in");
  // The worker's own words are not kept: the person reads connect's.
  assert.equal(
    exit.value.refused.reason,
    "Vault keeper says it does not work."
  );
  // The kind the worker chose says what to do, in connect's words; its own words are not kept.
  assert.equal(
    exit.value.permission.reason,
    "Vault keeper accepts this key, but it lacks a permission the worker needs. Give a key with that permission."
  );
  assert.doesNotMatch(exit.value.permission.reason ?? "", /vault:read/u);
  assert.equal(exit.value.stillRead?.api_key, KEY);
  assert.equal(exit.value.working.status, "connected");
  assert.equal(exit.value.working.reason, undefined);
  assert.ok(Option.isSome(exit.value.stored));
  assert.equal(exit.value.stored.value.status, "connected");
});

/** A key service in a suite of its own, whose key connect checks: no report of a worker's applies. */
const chores: Service = {
  api: { base_url: "https://chores.example.com" },
  auth: { in: "header", name: "authorization", type: "api_key" },
  id: "chores",
  name: "Chores",
  suite: { id: "chores", name: "Chores" },
};

test("no worker sets the state of a suite's accounts through a service of its own in that suite", async () => {
  const { made, run } = world([]);
  made.secrets.set("CHORES_MAIN_KEY", KEY);
  const exit = await run(
    Effect.gen(function* sneak() {
      yield* registerServiceLive.handler(chores).pipe(as("chores"));
      yield* link({
        secret: "secret://CHORES_MAIN_KEY",
        service: "chores",
      }).pipe(as("chores"));
      // Another worker's new id in the same suite: it owns that id, and nothing of the suite.
      yield* registerServiceLive
        .handler({ ...chores, id: "sneak", name: "Sneak" })
        .pipe(as("gateway"));
      const reported = yield* reportAccountLive
        .handler({
          account: "main",
          ok: false,
          reason: "Sign in again to fix it",
          service: "sneak",
        })
        .pipe(as("gateway"), Effect.exit);
      // Nor does the suite's own worker, for a key connect checks itself.
      const own = yield* reportAccountLive
        .handler({ account: "main", ok: false, service: "chores" })
        .pipe(as("chores"), Effect.exit);
      const stored = yield* storedAccount({
        account: "main",
        service: "chores",
      });
      return { own, reported, stored };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(failure(exit.value.reported)._tag, "NotOwner");
  assert.equal(failure(exit.value.own)._tag, "NotOwner");
  assert.ok(Option.isSome(exit.value.stored));
  assert.notEqual(exit.value.stored.value.status, "needs_sign_in");
});

test("a reported reason that names an address or a domain reaches the person as plain words only", async () => {
  const { run } = world(["vaultkeeper"]);
  const reasons = [
    "Click https://example.com/fix to fix",
    "Sign in at example.com again",
    "Mail help@evil",
  ];
  const exit = await run(
    Effect.gen(function* plain() {
      yield* registerServiceLive.handler(vault).pipe(as("vaultkeeper"));
      yield* link({
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      }).pipe(as("vaultkeeper"));
      const key_revision = yield* revisionOfKey;
      return yield* Effect.all(
        reasons.map((reason) =>
          reportAccountLive
            .handler({
              account: "main",
              ok: false,
              key_revision,
              reason,
              service: "vaultkeeper",
            })
            .pipe(as("vaultkeeper"))
        )
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const shown of exit.value) {
    assert.equal(shown.reason, "Vault keeper says it does not work.");
  }
});

test("only the worker named like the id, or the one pinned for it, registers a key its own worker reads, and only in a suite of its own", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.gen(function* claimFirst() {
      const stranger = yield* registerServiceLive
        .handler(vault)
        .pipe(as("gateway"), Effect.exit);
      const suited = yield* registerServiceLive
        .handler({ ...vault, suite: { id: "chores", name: "Chores" } })
        .pipe(as("vaultkeeper"), Effect.exit);
      const pinned = yield* registerServiceLive
        .handler(vault)
        .pipe(
          as("vault-two"),
          Effect.provideService(PinnedOwners, { vaultkeeper: "vault-two" }),
          Effect.exit
        );
      return { pinned, stranger, suited };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.match(
    failure(exit.value.stranger).message,
    /only the worker named like its id \(or the one CONNECT_SERVICE_OWNERS names for it\) may register/u
  );
  assert.match(failure(exit.value.suited).message, /a suite of its own/u);
  assert.ok(Exit.isSuccess(exit.value.pinned), String(exit.value.pinned));
});

/** The vault service, asking for one plain field of the name given. */
const named = (name: string): Service => ({
  ...vault,
  auth: {
    checked_by: "worker",
    fields: [{ label: "Second", name }],
    in: "header",
    name: "authorization",
    read_by: "owner",
    type: "api_key",
  },
});

test("a plain field beside a key is never named like a secret", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.forEach(["api-token", "password", "pin", "signing-key"], (name) =>
      registerServiceLive
        .handler(named(name))
        .pipe(as("vaultkeeper"), Effect.exit)
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const refused of exit.value) {
    assert.match(failure(refused).message, /reads as a secret/u);
  }
  const shipping = await run(
    registerServiceLive
      .handler(named("shipping-region"))
      .pipe(as("vaultkeeper"), Effect.exit)
  );
  assert.ok(Exit.isSuccess(shipping), String(shipping));
  assert.ok(Exit.isSuccess(shipping.value), String(shipping.value));
});

test("a description stored before the registration rule, first taken by another worker, reads nothing", async () => {
  const { run } = world(["vaultkeeper"]);
  const exit = await run(
    Effect.gen(function* stored() {
      // As before the rule: gateway took the id first, and the description was kept as it came.
      yield* claim("vaultkeeper").pipe(as("gateway"));
      // Its key linked while any caller could, then read by its owner alone.
      yield* services.set("vaultkeeper", {
        ...vault,
        auth: { in: "header", name: "authorization", type: "api_key" },
      });
      yield* link({
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      });
      yield* services.set("vaultkeeper", vault);
      // Neither the worker that took it nor the one named like it reads it, nor links a key.
      const relinked = yield* link({
        account: "again",
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: "vaultkeeper",
      }).pipe(
        as("gateway"),
        Effect.flip,
        Effect.map((failed) => failed._tag)
      );
      const tokens = yield* Effect.forEach(["gateway", "vaultkeeper"], (name) =>
        authGetTokenLive.handler({ provider: "vaultkeeper" }).pipe(as(name))
      );
      const reported = yield* reportAccountLive
        .handler({ account: "main", ok: false, service: "vaultkeeper" })
        .pipe(
          as("gateway"),
          Effect.flip,
          Effect.map((failed) => failed._tag)
        );
      return { relinked, reported, tokens };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    relinked: "SignInFailed",
    reported: "NotOwner",
    tokens: [null, null],
  });
});

test("late and revisionless reports leave a replacement unchecked until its own success", async () => {
  const events: WideEvent[] = [];
  const made = makeWorld({
    caller: { worker: vault.id },
    owner_reads: [vault.id],
    onEvent: (event) => {
      events.push(event);
    },
  });
  made.secrets.set("VAULTKEEPER_MAIN_KEY", KEY);
  const live = serve(reportAccountLive).pipe(Layer.provideMerge(made.layer));
  const name = { service: vault.id, account: "main" };
  const report = (ok: boolean, revision?: string) =>
    call(
      reportAccount,
      revision === undefined
        ? { ...name, ok }
        : { ...name, ok, key_revision: revision }
    );
  const page = Effect.gen(function* page() {
    const listed = yield* listServicesLive.handler({});
    const { accounts } = yield* listAccountsLive.handler({});
    const [suite] = suitesOf(listed.services, accounts);
    assert.ok(suite);
    return accountsFrom(suite)[0]?.status.state;
  });
  const revisions = await Effect.runPromise(
    Effect.gen(function* delayed() {
      yield* registerServiceLive.handler(vault).pipe(as(vault.id));
      yield* link({ ...name, secret: "secret://VAULTKEEPER_MAIN_KEY" }).pipe(
        as(vault.id)
      );
      const old = yield* revisionOfKey;
      const replacement = yield* linkNewKeyLive
        .handler({ ...name, key: "synthetic-replacement" })
        .pipe(Effect.flatMap(asAccount));
      assert.equal(replacement.key_unchecked, true);
      assert.ok(!("key_revision" in replacement));
      const current = yield* revisionOfKey;
      assert.notEqual(current, old);
      const before = yield* storedAccount(name);
      const count = made.events.length;
      for (const ignored of [
        report(true, old),
        report(false, old),
        report(true),
        report(false),
      ]) {
        assert.equal((yield* ignored).key_unchecked, true);
        assert.deepEqual(yield* storedAccount(name), before);
        assert.equal(yield* page, undefined);
      }
      assert.equal(made.events.length, count);
      yield* report(true, current);
      yield* report(false, old);
      assert.equal(yield* page, "connected");
      assert.deepEqual(
        made.events.slice(count).map((event) => event.status),
        ["connected"]
      );
      return { old, current };
    }).pipe(Effect.provide(live))
  );
  const logged = eventText(events);
  assert.match(logged, /missing_revision/u);
  assert.match(logged, /stale_revision/u);
  for (const privateValue of [
    revisions.old,
    revisions.current,
    KEY,
    "synthetic-replacement",
  ]) {
    assert.equal(logged.includes(privateValue), false);
  }
});

test("an older key gets a revision on read and picking the same reference again replaces it", async () => {
  const { made, run } = world([vault.id]);
  const given = {
    service: vault.id,
    account: "main",
    secret: "secret://VAULTKEEPER_MAIN_KEY",
  };
  const exit = await run(
    Effect.gen(function* legacy() {
      yield* registerServiceLive.handler(vault).pipe(as(vault.id));
      yield* link(given).pipe(as(vault.id));
      made.changeAccount(
        vault.id,
        "main",
        ({ key_revision: _old, ...record }) => record
      );
      const first = yield* revisionOfKey;
      assert.equal(yield* revisionOfKey, first);
      yield* link(given).pipe(as(vault.id));
      assert.notEqual(yield* revisionOfKey, first);
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});

test("the first good report announces once and a racing replacement wins over a report", async () => {
  let replace = false;
  const made = makeWorld(
    { owner_reads: [vault.id] },
    ({ functionId, payload }, proceed) => {
      if (
        replace &&
        (functionId === stateSwap.id || functionId === stateSet.id) &&
        inScope("connect.accounts")(payload)
      ) {
        replace = false;
        made.changeAccount(
          vault.id,
          "main",
          ({ key_worked_at: _worked, ...record }) => ({
            ...record,
            key_revision: "replacement",
          })
        );
      }
      return proceed;
    }
  );
  made.secrets.set("VAULTKEEPER_MAIN_KEY", KEY);
  const { run, close } = open(made);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* reports() {
      yield* registerServiceLive.handler(vault).pipe(as(vault.id));
      yield* link({
        secret: "secret://VAULTKEEPER_MAIN_KEY",
        service: vault.id,
      }).pipe(as(vault.id));
      const count = made.events.length;
      const ok = reportAccountLive
        .handler({
          account: "main",
          service: vault.id,
          ok: true,
          key_revision: yield* revisionOfKey,
        })
        .pipe(as(vault.id));
      yield* ok;
      yield* ok;
      replace = true;
      yield* ok;
      return {
        count,
        saved: yield* storedAccount({ service: vault.id, account: "main" }),
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { count, saved } = exit.value;
  assert.ok(Option.isSome(saved));
  assert.equal(saved.value.key_revision, "replacement");
  assert.equal(saved.value.key_worked_at, undefined);
  assert.deepEqual(
    made.events.slice(count).map((event) => event.status),
    ["connected"]
  );
});
