// A renewal brings into the account only what it owns, merged into the account as it is stored
// then; and every sign-in keeps to the account it started on, never another made under its name.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema } from "effect";
import { test } from "vitest";

import { renewalInto, services, storedAccount } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { Grant } from "../src/grant.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, makeWorld, open } from "./harness.ts";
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

/** A grant as connect wrote it before grants named their account and their write. */
const olderGrant = (value: string | undefined) => {
  assert.ok(value !== undefined, "a grant is stored");
  const {
    account_id: _account,
    generation: _generation,
    pending: _pending,
    written_at: _written,
    ...older
  } = Schema.decodeUnknownSync(GrantJson)(value);
  return Schema.encodeSync(GrantJson)(older);
};

/** The account removed and made again under its name by another sign-in, with its own grant. */
const madeAgain = (world: World, service: string, account: string) => {
  world.changeAccount(service, account, (record) => ({
    ...record,
    account_id: "made-again",
    connected_at: "2026-01-01T00:00:00.000Z",
  }));
  const name = tokenName(service, account);
  const grant = Schema.decodeUnknownSync(GrantJson)(world.secrets.get(name));
  world.secrets.set(
    name,
    Schema.encodeSync(GrantJson)({ ...grant, account_id: "made-again" })
  );
};

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

/** Once the renewal's token is written, run `then`, once. */
const atTokenWrite = (world: World, then: () => void) => {
  world.afterWrite = (written) => {
    if (written === NAME) {
      world.afterWrite = undefined;
      then();
    }
  };
};

/** Connect `main` with `on` turned on, begin a renewal of `renewing`, and finish it after `meanwhile`. */
const renewal = (
  world: World,
  on: readonly OAuthService[],
  renewing: OAuthService,
  meanwhile: () => void
) =>
  Effect.gen(function* renewed() {
    yield* services.set(mail.id, mail);
    yield* services.set(files.id, files);
    const [first, ...rest] = on;
    assert.ok(first !== undefined);
    yield* connect(
      provider,
      "main",
      first,
      rest.map(({ id }) => id)
    );
    const signIns = yield* SignIns;
    const url = yield* signIns.begin(
      renewing,
      "main",
      [],
      undefined,
      false,
      true
    );
    meanwhile();
    const finished = yield* Effect.exit(signIns.finish(provider.consent(url)));
    const after = yield* storedAccount({ account: "main", service: "office" });
    return { after, finished };
  });

test("a renewal that did not ask for a service another sign-in turned on meanwhile saves nothing, and that sign-in stands", async () => {
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* turnedOnMeanwhile() {
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      yield* connect(provider, "main", mail);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        mail,
        "main",
        [],
        undefined,
        false,
        true
      );
      // While its consent page is open, the person turns Files on.
      yield* connect(provider, "main", files);
      const theirs = world.secrets.get(NAME);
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
  assert.equal(failed.said?.id, "sign-in.renewal-lost");
  assert.equal(world.secrets.get(NAME), exit.value.theirs, "its grant stands");
  assert.ok(Option.isSome(exit.value.after));
  assert.deepEqual(Object.keys(exit.value.after.value.on ?? {}).toSorted(), [
    "files",
    "mail",
  ]);
  assert.equal(exit.value.after.value.status, "connected");
});

test("a renewal keeps a label given while it was under way", async () => {
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    renewal(world, [mail], mail, () => {
      atTokenWrite(world, () => {
        world.changeAccount("office", "main", (record) => ({
          ...record,
          labels: ["work"],
        }));
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isSuccess(exit.value.finished), String(exit.value.finished));
  assert.ok(Option.isSome(exit.value.after));
  assert.deepEqual(exit.value.after.value.labels, ["work"]);
  assert.equal(exit.value.after.value.status, "connected");
});

test("a sign-in that started on no account saves nothing when another made the account meanwhile", async () => {
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* twoNewAccounts() {
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      const signIns = yield* SignIns;
      const first = yield* signIns.begin(mail, "main", []);
      const second = yield* signIns.begin(files, "main", []);
      yield* signIns.finish(provider.consent(first));
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(second))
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
  assert.deepEqual(Object.keys(exit.value.after.value.on ?? {}), ["mail"]);
});

test("a renewal turns off a service it renewed whose scopes the person withheld, and nothing else", async () => {
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    // Mail and Files on; renewing Files asks for both, and the person withholds Mail's scope.
    renewal(world, [mail, files], files, () => {
      provider.withhold = ["mail.read"];
    })
  );
  provider.withhold = [];
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(Exit.isSuccess(exit.value.finished), String(exit.value.finished));
  assert.ok(Option.isSome(exit.value.after));
  assert.deepEqual(Object.keys(exit.value.after.value.on ?? {}), ["files"]);
  assert.ok(!exit.value.after.value.scopes.includes("mail.read"));
});

test("a renewal whose account was removed and made again with the same services before it finished renews none", async () => {
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  let before: string | undefined;
  const exit = await run(
    renewal(world, [files], files, () => {
      // Made again under the name, alike in all but being another account.
      madeAgain(world, "office", "main");
      before = world.secrets.get(NAME);
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.renewal-lost");
  assert.equal(world.secrets.get(NAME), before, "its grant was not written");
  assert.ok(Option.isSome(exit.value.after));
  assert.equal(exit.value.after.value.account_id, "made-again");
});

test("a sign-in that turns a service on for an account made again since it started turns nothing on", async () => {
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* turnOn() {
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      yield* connect(provider, "main", files);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(mail, "main", []);
      madeAgain(world, "office", "main");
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
  assert.deepEqual(Object.keys(exit.value.after.value.on ?? {}), ["files"]);
});

test("an account from before ids is given its id when a renewal of it starts, and keeps it", async () => {
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* olderAccount() {
      yield* services.set(files.id, files);
      yield* connect(provider, "main", files);
      // Saved before ids: the record names none, nor does its grant.
      world.changeAccount("office", "main", (record) => {
        const {
          account_id: _id,
          grant_generation: _generation,
          ...older
        } = record;
        return older;
      });
      world.secrets.set(NAME, olderGrant(world.secrets.get(NAME)));
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        files,
        "main",
        [],
        undefined,
        false,
        true
      );
      const given = yield* storedAccount({
        account: "main",
        service: "office",
      });
      yield* signIns.finish(provider.consent(url));
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, given };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { after, given } = exit.value;
  assert.ok(Option.isSome(given) && given.value.account_id !== undefined);
  assert.ok(Option.isSome(after));
  assert.equal(after.value.account_id, given.value.account_id);
});

test("a renewal keeps of an Amazon account's stores only those its description still lists", () => {
  const stored: AccountRecord = {
    account: "us",
    account_id: "acc-1",
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "x", name: "Amazon account" },
    labels: ["mine"],
    on: { audible: "https://api.audible.com" },
    scopes: [],
    service: "audible",
    sites: ["audible.com", "audible.co.uk"],
    status: "needs_sign_in",
  };
  const renewed = renewalInto(
    stored,
    {
      ...stored,
      labels: [],
      renewed_at: "2026-02-01T00:00:00.000Z",
      sites: ["audible.co.uk", "audible.de"],
      status: "connected",
    },
    { services: ["audible"] }
  );
  assert.deepEqual(renewed.sites, ["audible.co.uk"]);
  assert.deepEqual(renewed.labels, ["mine"], "the account's own labels stay");
  assert.equal(renewed.status, "connected");
  assert.equal(renewed.renewed_at, "2026-02-01T00:00:00.000Z");
});

test("a renewal that a turn-on overtakes between its grant and its record saves nothing, and the turn-on stands", async () => {
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  let theirs: string | undefined;
  const exit = await run(
    renewal(world, [mail], mail, () => {
      // After the renewal's last read: another sign-in turns Files on, with its own grant.
      atTokenWrite(world, () => {
        world.changeAccount("office", "main", (record) => ({
          ...record,
          grant_generation: "turn-on",
          on: { ...record.on, files: "http://127.0.0.1" },
        }));
        const { pending: _pending, ...grant } = Schema.decodeUnknownSync(
          GrantJson
        )(world.secrets.get(NAME));
        theirs = Schema.encodeSync(GrantJson)({
          ...grant,
          generation: "turn-on",
        });
        world.secrets.set(NAME, theirs);
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.renewal-lost");
  assert.equal(world.secrets.get(NAME), theirs);
  assert.ok(Option.isSome(exit.value.after));
  assert.deepEqual(Object.keys(exit.value.after.value.on ?? {}).toSorted(), [
    "files",
    "mail",
  ]);
  assert.equal(exit.value.after.value.status, "connected");
});
