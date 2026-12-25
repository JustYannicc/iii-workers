// A sign-in's grant is pending until its account is saved, and its account's alone: a renewal
// that lost takes back its own write and nothing after it, a take-back that fails is said and
// settled later, and nothing makes or revives an account from a grant that is pending or another
// account's.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Redacted, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { stateGet, stateList, stateSwap } from "iii-effect/state";
import { test } from "vitest";

import {
  accountIdOf,
  accountsOf,
  needsSignIn,
  services,
  storedAccount,
} from "../src/accounts.ts";
import { checkAll, recover, settlePending } from "../src/check.ts";
import type { OAuthService } from "../src/contracts.ts";
import { Credentials } from "../src/credentials.ts";
import {
  removeAccountLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { DISCARDED, extrasOf, Grant } from "../src/grant.ts";
import { say } from "../src/said.ts";
import { registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, inScope, makeWorld, open } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
provider.person = { email: "ada@example.com", id: "u-1" };

// Two services of one suite, as Gmail and Drive are of Google.
const member = (id: string, name: string, scope: string): OAuthService => ({
  ...provider.service,
  auth: { ...provider.service.auth, scopes: [scope] },
  id,
  name,
  suite: { id: "office", name: "Office" },
});
const mail = member("mail", "Mail", "mail.read");
const files = member("files", "Files", "files.read");
const NAME = tokenName("office", "main");
const GrantJson = Schema.fromJsonString(Grant);

/** The grant stored under the account's name, decoded. */
const storedGrant = (world: World) => {
  const value = world.secrets.get(NAME);
  return value === undefined || value === DISCARDED
    ? undefined
    : Schema.decodeUnknownSync(GrantJson)(value);
};

/** Change the stored grant as another writer (or a test of time) would; connect reads it from the store. */
const changeGrant = (world: World, change: (grant: Grant) => Grant) => {
  const grant = storedGrant(world);
  assert.ok(grant !== undefined, "a grant is stored");
  world.secrets.set(NAME, Schema.encodeSync(GrantJson)(change(grant)));
};

/** What `World.changeAccount` answers to remove the account. */
const removed = (): undefined => undefined;

/** Once the renewal's token is written, run `then`, once. */
const atTokenWrite = (world: World, then: () => void) => {
  world.afterWrite = (written) => {
    if (written === NAME) {
      world.afterWrite = undefined;
      then();
    }
  };
};

/** Connect `main` with Files on, and begin signing it in again (a renewal of Files). */
const renewalBegun = Effect.gen(function* begun() {
  yield* services.set(mail.id, mail);
  yield* services.set(files.id, files);
  yield* connect(provider, "main", files);
  const signIns = yield* SignIns;
  const url = yield* signIns.begin(files, "main", [], undefined, false, true);
  return { signIns, url };
});

/** The world a stand-in engine belongs to, set once the world is made around it. */
interface WorldBox {
  world?: World;
}

/** The worker that registers the suite's services, as the engine names it calling connect. */
const asOwner = {
  caller: { function: undefined, invocation: undefined, worker: "office" },
  functionId: "connect::services::register",
  invocationId: "test",
  recognised: Effect.succeed("recognised" as const),
  within: undefined,
};

/** Another sign-in's grant under the name: another account's, another write. */
const theirGrant = Schema.encodeSync(GrantJson)({
  access_token: "another-sign-in",
  account_id: "made-again",
  generation: "theirs",
});

/** The account removed and made again under its name by another sign-in, with its own grant. */
const madeAgainByAnother = (world: World) => {
  world.secrets.set(NAME, theirGrant);
  world.changeAccount("office", "main", (record) => ({
    ...record,
    account_id: "made-again",
    connected_at: "2026-01-01T00:00:00.000Z",
    grant_generation: "theirs",
    status: "connected",
  }));
};

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

test("a renewal that loses to another sign-in under the name leaves that sign-in's grant and account alone", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const theirs = Schema.encodeSync(GrantJson)({
    access_token: "another-sign-in",
    account_id: "made-again",
    generation: "theirs",
  });
  const exit = await run(
    Effect.gen(function* competing() {
      const { signIns, url } = yield* renewalBegun;
      // Another sign-in under the name writes its own grant after the renewal's, and its account.
      atTokenWrite(world, () => {
        world.secrets.set(NAME, theirs);
        world.changeAccount("office", "main", (record) => ({
          ...record,
          account_id: "made-again",
          connected_at: "2026-01-01T00:00:00.000Z",
          grant_generation: "theirs",
        }));
      });
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, finished };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.renewal-lost");
  assert.equal(world.secrets.get(NAME), theirs, "their grant is not taken");
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.account_id, "made-again");
  assert.equal(exit.value.after.value.status, "connected");
});

test("a renewal whose take-back fails says so, never brings its account back, and the sweep takes it back", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* takeBackFails() {
      const { signIns, url } = yield* renewalBegun;
      // The account is removed, and the token store goes away before the take-back.
      atTokenWrite(world, () => {
        world.changeAccount("office", "main", removed);
        world.storeDown = true;
        world.readsDown = true;
      });
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      world.storeDown = false;
      world.readsDown = false;
      const left = storedGrant(world);
      // Its notice reaches recovery, which makes nothing from a pending grant.
      yield* recover(NAME, Effect.void);
      const recovered = yield* accountsOf("office");
      // Later, once a sign-in has had its time to finish, the sweep takes it back.
      yield* settlePending(0);
      return { finished, left, recovered };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.kind, "store");
  assert.equal(failed.said?.id, "sign-in.renewal-lost-kept");
  assert.equal(exit.value.left?.pending, true);
  assert.deepEqual(exit.value.recovered, [], "no account is made again");
  assert.equal(world.secrets.get(NAME), DISCARDED);
});

test("a state call that fails before the account is saved fails the sign-in, and the sweep takes its grant back", async () => {
  let armed = false;
  const world = makeWorld({}, (asked, proceed) => {
    if (!armed || asked.functionId !== stateSwap.id) {
      return proceed;
    }
    armed = false;
    return Effect.die("the state worker did not answer");
  });
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* stateFails() {
      const { signIns, url } = yield* renewalBegun;
      atTokenWrite(world, () => {
        armed = true;
      });
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const left = storedGrant(world);
      // The record was not written: the sweep takes the grant back, and the account, whose own
      // sign-in it had replaced, needs the person.
      yield* settlePending(0);
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, finished, left };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.not-saved");
  assert.equal(exit.value.left?.pending, true);
  assert.equal(world.secrets.get(NAME), DISCARDED);
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.status, "needs_sign_in");
});

test("recovery never connects an account again with a grant written for another account under its name", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* anotherAccounts() {
      const { record } = yield* Effect.gen(function* connected() {
        yield* services.set(files.id, files);
        return yield* connect(provider, "main", files);
      });
      yield* needsSignIn(record, "Office", say("sign-in.expired"));
      changeGrant(world, (grant) => ({ ...grant, account_id: "someone-else" }));
      yield* recover(NAME, Effect.void);
      return yield* storedAccount(record);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.equal(exit.value.value.status, "needs_sign_in");
});

test("a sign-in's grant is accepted once its account is saved, and the sweep accepts one left pending", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* accepted() {
      yield* services.set(files.id, files);
      const { record } = yield* connect(provider, "main", files);
      const signedIn = storedGrant(world);
      // A sign-in whose acceptance did not reach the store: pending, though its account is saved.
      changeGrant(world, (grant) => ({ ...grant, pending: true }));
      yield* settlePending(0);
      return { record, settled: storedGrant(world), signedIn };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { record, settled, signedIn } = exit.value;
  assert.equal(signedIn?.pending, undefined);
  assert.equal(signedIn?.account_id, record.account_id);
  assert.ok(settled !== undefined, "the grant is kept");
  assert.equal(settled.pending, undefined);
  assert.equal(settled.generation, signedIn?.generation);
});

test("a rename waits while a sign-in of the account is finishing", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* renameWaits() {
      yield* services.set(files.id, files);
      const { record } = yield* connect(provider, "main", files);
      // A sign-in of the account has stored its grant and not yet saved the account.
      yield* (yield* Credentials).save(
        "office",
        "main",
        record.client_id ?? "",
        {
          accessToken: Redacted.make("a-newer-sign-in"),
          expiresIn: Option.none(),
          refreshToken: Option.none(),
          scopes: Option.none(),
        },
        true,
        { accountId: record.account_id ?? "" }
      );
      const renamed = yield* Effect.exit(
        renameAccountLive.handler({
          account: "main",
          service: "office",
          to: "work",
        })
      );
      const kept = yield* storedAccount({ account: "main", service: "office" });
      return { kept, renamed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const refused = failure(exit.value.renamed);
  assert.equal(refused._tag, "ServiceUnavailable");
  assert.ok(Option.isSome(exit.value.kept), "the account keeps its name");
  assert.ok(storedGrant(world)?.pending, "the grant stays where it was");
});

test("an account made again from its grant keeps the account id the grant was written for", async () => {
  const world = makeWorld();
  const first = open(world);
  const made = await first.run(
    Effect.gen(function* signedIn() {
      yield* services.set(files.id, files);
      return yield* connect(provider, "main", files);
    })
  );
  await first.close();
  assert.ok(Exit.isSuccess(made), String(made));
  // The engine's records are lost; the token store still holds the accepted grant.
  world.lose("connect.accounts", "connect.defaults", "connect.clients");
  const second = open(world);
  const exit = await second.run(
    Effect.gen(function* rebuilt() {
      yield* services.set(files.id, files);
      yield* recover(NAME, Effect.void);
      return yield* storedAccount({ account: "main", service: "office" });
    })
  );
  await second.close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.equal(exit.value.value.account_id, made.value.record.account_id);
  assert.equal(exit.value.value.status, "connected");
});

test("a renewal of a grant's tokens keeps whose it is, which write made it, and its pending mark", () => {
  const marks = {
    account_id: "acc-1",
    generation: "gen-1",
    pending: true as const,
    written_at: 1,
  };
  assert.deepEqual(extrasOf({ access_token: "old", ...marks }), marks);
});

test("a renewal whose account is made again by another sign-in before it saves writes nothing over that sign-in's grant", async () => {
  let armed = false;
  // The world the stand-in engine below belongs to, once it is made.
  const box: WorldBox = {};
  // Between the renewal's read of the accounts and its save, another sign-in finishes under the name.
  const made = makeWorld({}, (asked, proceed) => {
    if (
      !armed ||
      asked.functionId !== stateList.id ||
      !inScope("connect.accounts")(asked.payload)
    ) {
      return proceed;
    }
    armed = false;
    return proceed.pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          if (box.world !== undefined) {
            madeAgainByAnother(box.world);
          }
        })
      )
    );
  });
  box.world = made;
  const { close, run } = open(made);
  const exit = await run(
    Effect.gen(function* madeBefore() {
      const { signIns, url } = yield* renewalBegun;
      armed = true;
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, finished };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.renewal-lost");
  assert.equal(made.secrets.get(NAME), theirGrant);
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.account_id, "made-again");
  assert.equal(exit.value.after.value.status, "connected");
});

test("an account another sign-in makes again between a renewal's take-back and its mark is left working", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  let writes = 0;
  const exit = await run(
    Effect.gen(function* afterTakeBack() {
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      // Mail and Files on; Files is renewed, and loses when Mail is turned off meanwhile.
      yield* connect(provider, "main", mail, ["files"]);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        files,
        "main",
        [],
        undefined,
        false,
        true
      );
      world.afterWrite = (written) => {
        if (written !== NAME) {
          return;
        }
        writes += 1;
        if (writes === 1) {
          world.changeAccount("office", "main", (record) => {
            const { mail: _mail, ...on } = record.on ?? {};
            return { ...record, on };
          });
        } else {
          // The take-back landed; another sign-in makes the account again before the mark.
          world.afterWrite = undefined;
          madeAgainByAnother(world);
        }
      };
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, finished };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.renewal-lost");
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.account_id, "made-again");
  assert.equal(exit.value.after.value.status, "connected");
});

test("the sweep takes back a pending grant the account was not saved with, however recently it was renewed", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* notItsOwn() {
      yield* services.set(files.id, files);
      yield* connect(provider, "main", files);
      // A refused sign-in's grant of the same account, older than the account's last renewal.
      changeGrant(world, (grant) => ({
        ...grant,
        generation: "refused",
        pending: true,
        written_at: 1,
      }));
      yield* settlePending(0);
      return yield* storedAccount({ account: "main", service: "office" });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(world.secrets.get(NAME), DISCARDED);
  assert.ok(Option.isSome(exit.value));
  assert.equal(exit.value.value.status, "needs_sign_in");
});

test("a request never uses a grant written for another account under its name", async () => {
  const world = makeWorld();
  const first = open(world);
  const made = await first.run(
    Effect.gen(function* signedIn() {
      yield* services.set(files.id, files);
      return yield* connect(provider, "main", files);
    })
  );
  await first.close();
  assert.ok(Exit.isSuccess(made), String(made));
  changeGrant(world, (grant) => ({ ...grant, account_id: "someone-else" }));
  // A connect started since reads the grant from the store.
  const second = open(world);
  const exit = await second.run(
    Effect.gen(function* refused() {
      yield* services.set(files.id, files);
      return yield* Effect.flip(
        requestLive.handler({
          account: "main",
          method: "GET",
          path: "/api/items",
          service: "files",
        })
      );
    })
  );
  await second.close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value._tag, "SignInRequired");
});

test("a sign-in that turns a service on for an account removed meanwhile makes no account", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* removedMeanwhile() {
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      yield* connect(provider, "main", files);
      const signIns = yield* SignIns;
      // Turn on Mail: no renewal, it may widen the account it checked, but never make it again.
      const url = yield* signIns.begin(mail, "main", []);
      atTokenWrite(world, () => {
        world.changeAccount("office", "main", removed);
      });
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, finished };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.account-changed");
  assert.ok(Option.isNone(exit.value.after), "no account is made again");
  assert.equal(world.secrets.get(NAME), DISCARDED);
});

test("removing an account leaves a grant another sign-in under its name wrote since", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* removal() {
      yield* services.set(files.id, files);
      const { record } = yield* connect(provider, "main", files);
      // Another account's sign-in wrote its grant under the name while this one is removed.
      world.secrets.set(NAME, theirGrant);
      return yield* removeAccountLive.handler({
        account: record.account,
        service: "office",
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(world.secrets.get(NAME), theirGrant);
});

test("a sign-in whose grant another account's sign-in replaces after its account is saved fails and asks for a sign-in", async () => {
  let armed = false;
  // The world the stand-in engine below belongs to, once it is made.
  const box: WorldBox = {};
  const made = makeWorld({}, (asked, proceed) => {
    if (
      !armed ||
      asked.functionId !== stateSwap.id ||
      !inScope("connect.accounts")(asked.payload)
    ) {
      return proceed;
    }
    armed = false;
    // The account is saved; then another account's sign-in writes its grant under the name.
    return proceed.pipe(
      Effect.tap(() =>
        Effect.sync(() => {
          box.world?.secrets.set(NAME, theirGrant);
        })
      )
    );
  });
  box.world = made;
  const { close, run } = open(made);
  const exit = await run(
    Effect.gen(function* replacedAfterSave() {
      const { signIns, url } = yield* renewalBegun;
      atTokenWrite(made, () => {
        armed = true;
      });
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, finished };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.not-saved");
  assert.equal(made.secrets.get(NAME), theirGrant);
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.status, "needs_sign_in");
});

test("a trial of a stored sign-in never uses a grant that is still pending", async () => {
  const world = makeWorld();
  const first = open(world);
  const made = await first.run(
    Effect.gen(function* signedIn() {
      yield* services.set(files.id, files);
      return yield* connect(provider, "main", files);
    })
  );
  await first.close();
  assert.ok(Exit.isSuccess(made), String(made));
  changeGrant(world, (grant) => ({ ...grant, pending: true }));
  // A connect started since reads the grant from the store, as recovery's trial does.
  const second = open(world);
  const exit = await second.run(
    Effect.gen(function* trial() {
      yield* services.set(files.id, files);
      return yield* Effect.flip(
        (yield* Credentials).trial(files, made.value.record)
      );
    })
  );
  await second.close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value._tag, "SignInRequired");
});

test("a first sign-in that saw no account never writes over the grant of an account another sign-in made", async () => {
  let armed = false;
  // The sign-in's read of the accounts finds none, though another sign-in has made the account.
  const world = makeWorld({}, (asked, proceed) => {
    if (
      !armed ||
      asked.functionId !== stateList.id ||
      !inScope("connect.accounts")(asked.payload)
    ) {
      return proceed;
    }
    armed = false;
    return proceed.pipe(Effect.as([]));
  });
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* firstSignIn() {
      yield* services.set(files.id, files);
      yield* connect(provider, "main", files);
      const theirs = world.secrets.get(NAME);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(files, "main", []);
      armed = true;
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, finished, theirs };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.account-changed");
  assert.equal(world.secrets.get(NAME), exit.value.theirs, "their grant stays");
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.status, "connected");
});

test("an account saved before grants were named stops using a refused renewal's grant the store would not take back", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  let writes = 0;
  const exit = await run(
    Effect.gen(function* olderAccount() {
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      yield* connect(provider, "main", mail, ["files"]);
      // Saved before records named their grant's write.
      world.changeAccount("office", "main", (record) => {
        const { grant_generation: _gone, ...older } = record;
        return older;
      });
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        files,
        "main",
        [],
        undefined,
        false,
        true
      );
      // Mail is turned off meanwhile, and the store takes no write after the renewal's own.
      world.afterWrite = (written) => {
        if (written === NAME && (writes += 1) === 1) {
          world.afterWrite = undefined;
          world.changeAccount("office", "main", (record) => {
            const { mail: _mail, ...on } = record.on ?? {};
            return { ...record, on };
          });
          world.storeDown = true;
        }
      };
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      world.storeDown = false;
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, finished };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.renewal-lost-kept");
  assert.equal(storedGrant(world)?.pending, true);
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.status, "needs_sign_in");
});

test("a sign-in that turns a service on for an account made again meanwhile leaves that account's record as it is", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* madeAgainMeanwhile() {
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      yield* connect(provider, "main", files);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(mail, "main", []);
      atTokenWrite(world, () => {
        world.changeAccount("office", "main", (record) => ({
          ...record,
          account_id: "made-again",
          connected_at: "2026-01-01T00:00:00.000Z",
        }));
      });
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, finished };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.account-changed");
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.account_id, "made-again");
  assert.deepEqual(Object.keys(exit.value.after.value.on ?? {}), ["files"]);
});

/** A refused sign-in's grant, pending, under an account name nobody has. */
const pendingFor = (account: string) =>
  Schema.encodeSync(GrantJson)({
    access_token: `refused-${account}`,
    account_id: `id-${account}`,
    generation: `gen-${account}`,
    pending: true,
    written_at: 1,
  });

test("the sweep settles the pending grants it can read when one cannot be read", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const readable = tokenName("office", "ghost");
  const unreadable = tokenName("office", "other-ghost");
  world.secrets.set(readable, pendingFor("ghost"));
  world.secrets.set(unreadable, pendingFor("other-ghost"));
  world.refuseReads.add(unreadable);
  const exit = await run(settlePending(0));
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(world.secrets.get(readable), DISCARDED);
  assert.equal(world.secrets.get(unreadable), pendingFor("other-ghost"));
});

test("a sign-in replaces a grant left by an account removed since, and takes nothing of it", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  // A removed account's grant whose take-back never reached the store.
  world.secrets.set(
    NAME,
    Schema.encodeSync(GrantJson)({
      access_token: "removed-account",
      account_id: "removed",
      client_id: "client-1",
      refresh_token: "removed-account-refresh",
    })
  );
  const exit = await run(
    Effect.gen(function* afterRemoval() {
      yield* services.set(files.id, files);
      return yield* (yield* Credentials).save(
        "office",
        "main",
        "client-1",
        {
          accessToken: Redacted.make("new-account"),
          expiresIn: Option.none(),
          refreshToken: Option.none(),
          scopes: Option.none(),
        },
        true,
        { accountId: "new", existed: false }
      );
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(exit.value.written !== undefined, "it is written");
  const grant = storedGrant(world);
  assert.equal(grant?.account_id, "new");
  assert.equal(
    grant?.refresh_token,
    undefined,
    "no refresh token of the removed account's"
  );
});

test("an account from before ids is given its id only while it is still the account the sign-in read", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* ids() {
      yield* services.set(files.id, files);
      const { record } = yield* connect(provider, "main", files);
      const { account_id: _id, ...read } = record;
      // The account is removed, and another sign-in makes one under the name.
      world.changeAccount("office", "main", (stored) => ({
        ...stored,
        account_id: "made-again",
        connected_at: "2026-01-01T00:00:00.000Z",
      }));
      const given = yield* accountIdOf(read);
      // The account as read, still there without an id: given one, kept by the record.
      world.changeAccount("office", "main", (stored) => {
        const { account_id: _gone, ...older } = stored;
        return { ...older, connected_at: record.connected_at };
      });
      const own = yield* accountIdOf(read);
      const kept = yield* storedAccount(record);
      return { given, kept, own };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { given, kept, own } = exit.value;
  assert.notEqual(
    given,
    "made-again",
    "another account's id is never this sign-in's"
  );
  assert.ok(Option.isSome(kept));
  assert.equal(kept.value.account_id, own);
});

/** A grant another sign-in left pending, written at `at`. */
const pendingSince = (at: number) =>
  Schema.encodeSync(GrantJson)({
    access_token: "unfinished",
    account_id: "unfinished",
    generation: "unfinished",
    pending: true,
    written_at: at,
  });

test("a grant another sign-in left pending refuses a sign-in while it may finish, and is written over once it was left behind", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* leftBehind() {
      yield* services.set(files.id, files);
      world.secrets.set(NAME, pendingSince(Date.now()));
      const meanwhile = yield* Effect.exit(connect(provider, "main", files));
      world.secrets.set(NAME, pendingSince(1));
      const after = yield* connect(provider, "main", files);
      return { after, meanwhile };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.meanwhile);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.finishing");
  assert.equal(
    storedGrant(world)?.account_id,
    exit.value.after.record.account_id
  );
});

test("a grant from before grants named their account lends a new account no refresh token", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  world.secrets.set(
    NAME,
    Schema.encodeSync(GrantJson)({
      access_token: "older-account",
      client_id: "client-1",
      refresh_token: "older-account-refresh",
    })
  );
  const exit = await run(
    Effect.gen(function* newAccount() {
      yield* services.set(files.id, files);
      return yield* (yield* Credentials).save(
        "office",
        "main",
        "client-1",
        {
          accessToken: Redacted.make("new-account"),
          expiresIn: Option.none(),
          refreshToken: Option.none(),
          scopes: Option.none(),
        },
        true,
        { accountId: "new", existed: false }
      );
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(storedGrant(world)?.refresh_token, undefined);
});

test("the sweep settles the other pending grants when a state call dies for one", async () => {
  const world = makeWorld({}, (asked, proceed) =>
    asked.functionId === stateGet.id &&
    JSON.stringify(asked.payload).includes('"office:ghost"')
      ? Effect.die("the state worker did not answer")
      : proceed
  );
  const { close, run } = open(world);
  const dying = tokenName("office", "ghost");
  const other = tokenName("office", "other-ghost");
  world.secrets.set(dying, pendingFor("ghost"));
  world.secrets.set(other, pendingFor("other-ghost"));
  const exit = await run(settlePending(0));
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(world.secrets.get(other), DISCARDED);
  assert.equal(world.secrets.get(dying), pendingFor("ghost"));
});

/** A sign-in's answer carrying only an access token. */
const tokensOf = (token: string) => ({
  accessToken: Redacted.make(token),
  expiresIn: Option.none(),
  refreshToken: Option.none(),
  scopes: Option.none(),
});

test("a sign-in's grant, just written, refuses another account's sign-in under the name until it is settled", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* twoAtOnce() {
      yield* services.set(files.id, files);
      const credentials = yield* Credentials;
      // Two first sign-ins of the name: the first has stored its grant, not yet its account.
      const first = yield* credentials.save(
        "office",
        "main",
        "client-1",
        tokensOf("first"),
        false,
        { accountId: "first", existed: false }
      );
      const second = yield* credentials.save(
        "office",
        "main",
        "client-1",
        tokensOf("second"),
        false,
        { accountId: "second", existed: false }
      );
      return { first, second };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(exit.value.first.written !== undefined);
  assert.equal(exit.value.second.written, undefined, "the first's grant stays");
  assert.equal(storedGrant(world)?.account_id, "first");
});

test("a grant left pending whose account was saved with it is not written over by another account's sign-in", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* savedButPending() {
      yield* services.set(files.id, files);
      const { record } = yield* connect(provider, "main", files);
      // Its acceptance never reached the store, long ago; the account works with it.
      changeGrant(world, (grant) => ({
        ...grant,
        pending: true,
        written_at: 1,
      }));
      return yield* (yield* Credentials).save(
        "office",
        "main",
        record.client_id ?? "",
        {
          accessToken: Redacted.make("another-account"),
          expiresIn: Option.none(),
          refreshToken: Option.none(),
          scopes: Option.none(),
        },
        false,
        { accountId: "another", existed: false }
      );
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.written, undefined);
  assert.notEqual(storedGrant(world)?.account_id, "another");
});

test("a request never uses the grant connect holds in memory for an account that is another under the name now", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* remembered() {
      yield* services.set(files.id, files);
      yield* connect(provider, "main", files);
      // Made again under the name; connect still holds the first account's grant in memory.
      world.changeAccount("office", "main", (record) => ({
        ...record,
        account_id: "made-again",
      }));
      return yield* Effect.flip(
        requestLive.handler({
          account: "main",
          method: "GET",
          path: "/api/items",
          service: "files",
        })
      );
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value._tag, "SignInRequired");
});

test("a take-back that loses to other writes every time is said as one that failed", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  let writes = 0;
  const exit = await run(
    Effect.gen(function* busyStore() {
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      yield* connect(provider, "main", mail, ["files"]);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        files,
        "main",
        [],
        undefined,
        false,
        true
      );
      // The renewal's own write lands and Mail is turned off; every write after it finds its
      // grant rewritten by another writer first (the same write, renewed), so no swap lands.
      world.afterWrite = (written) => {
        if (written === NAME && (writes += 1) === 1) {
          world.afterWrite = undefined;
          world.changeAccount("office", "main", (record) => {
            const { mail: _mail, ...on } = record.on ?? {};
            return { ...record, on };
          });
          world.beforeWrite = (name) => {
            if (name === NAME) {
              changeGrant(world, (grant) => ({
                ...grant,
                access_token: `${grant.access_token}+`,
              }));
            }
          };
        }
      };
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      world.beforeWrite = undefined;
      return finished;
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.renewal-lost-kept");
});

test("the accounts are checked when the pending grants cannot be listed", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* listsDown() {
      yield* services.set(files.id, files);
      yield* connect(provider, "main", files);
      world.listsDown = true;
      return yield* checkAll(true);
    })
  );
  world.listsDown = false;
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.checked, ["office:main"]);
});

test("a caller holding the account as it was before it was marked gets no token", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* staleCopy() {
      yield* services.set(files.id, files);
      const { record } = yield* connect(provider, "main", files);
      // Read before its suite's sign-in was replaced; marked since.
      yield* needsSignIn(record, "Office", say("sign-in.expired"));
      return yield* Effect.flip((yield* Credentials).token(files, record));
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value._tag, "SignInRequired");
});

test("a service registered again with only checks_pkce changed leaves its accounts connected", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* pkceOff() {
      yield* registerServiceLive
        .handler(files)
        .pipe(Effect.provideService(CurrentInvocation, asOwner));
      const { record } = yield* connect(provider, "main", files);
      // Its worker's next version says its service checks no PKCE: the sign-in page opens
      // elsewhere, and the credential is the same.
      yield* registerServiceLive
        .handler({ ...files, auth: { ...files.auth, checks_pkce: false } })
        .pipe(Effect.provideService(CurrentInvocation, asOwner));
      return yield* storedAccount(record);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Option.isSome(exit.value));
  assert.equal(exit.value.value.status, "connected");
});
