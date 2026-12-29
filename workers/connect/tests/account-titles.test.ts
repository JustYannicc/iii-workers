// Rename gives an account a title and nothing else: what is kept under its stored name stays, a
// call may name it by the title, and a title never leads to anyone but the account it was given to
// first, since a call a person approved names its account by it.
import assert from "node:assert/strict";

import { Effect, Exit, Logger, Option, Schema } from "effect";
import { call, CallFailed } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { stateGet, stateSet, stateTake } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import {
  accountsOf,
  asCalled,
  createAccount,
  findAccount,
  publicAccount,
  saveAccount,
  services,
  storedAccount,
  withNewAccountId,
} from "../src/accounts.ts";
import { AccountNotFound } from "../src/contracts.ts";
import { syncDeclared } from "../src/declared-copies.ts";
import { copies } from "../src/declared-copy-records.ts";
import { registerDeclared } from "../src/declared.ts";
import {
  getAccountLive,
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
  requestLive,
  signInLive,
} from "../src/functions.ts";
import { checkImportLive } from "../src/import-check.ts";
import { setClientLive } from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { connectedPage } from "../src/pages.ts";
import { startPageLive } from "../src/routes.ts";
import { listServicesLive } from "../src/services.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { anotherAction, suitesOf } from "../ui/src/suites.ts";
import {
  accessOf,
  answer,
  ask,
  PER_ACCOUNT,
  reviewFixture,
  under,
} from "./declared-review-world.ts";
import { connect, makeWorld, open, POSTED } from "./harness.ts";
import { startProvider } from "./provider.ts";
import { renamedBefore } from "./renamed-before.ts";

const provider = await startProvider();
const { allowedWorld } = reviewFixture(provider);
const service = provider.service.id;
const ADA = { email: "ada@example.com", id: "u-1" };
const BEA = { email: "bea@example.com", id: "u-2" };

const world = () => {
  const made = makeWorld();
  const { close, run } = open(made);
  onTestFinished(close);
  return {
    made,
    passes: async <A, E>(
      effect: Parameters<typeof run<A, E>>[0]
    ): Promise<A> => {
      const exit = await run(effect);
      assert.ok(Exit.isSuccess(exit), String(exit));
      return exit.value;
    },
  };
};

const signedIn = (account: string, person: typeof ADA) =>
  Effect.suspend(() => {
    provider.person = person;
    return connect(provider, account);
  });

/** Ada's account, main, and Bea's, second. */
const two = Effect.gen(function* twoAccounts() {
  yield* services.set(service, provider.service);
  yield* signedIn("main", ADA);
  yield* signedIn("second", BEA);
});

const rename = (account: string, to: string) =>
  renameAccountLive.handler({ account, service, to });

const send = (account: string) =>
  requestLive.handler({ account, method: "GET", path: "/api/me", service });

const missing = (account: string) =>
  send(account).pipe(
    Effect.flip,
    Effect.map((failure) => {
      assert.ok(failure instanceof AccountNotFound, String(failure));
      return failure;
    })
  );

const shownNames = accountsOf(service).pipe(
  Effect.map((records) =>
    records.map(({ account, title }) => [account, title] as const)
  )
);

/** What the start page answers to its own form for this name. */
const pressed = (account: string) =>
  startPageLive.handler({ ...POSTED, query_params: { account, service } });

test("a call names an account by its title or its stored name, and is answered with the stored one", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* byTitle() {
      yield* two;
      assert.deepEqual(yield* rename("second", "work"), {
        account: "second",
        service,
      });
      for (const name of ["work", "second"]) {
        const reply = yield* send(name);
        assert.equal(reply.account, "second");
        assert.deepEqual(reply.body, BEA);
        const read = yield* getAccountLive.handler({ account: name, service });
        assert.equal(read.account, "second");
      }
      const { accounts } = yield* listAccountsLive.handler({});
      const row = accounts.find(({ account }) => account === "second");
      assert.ok(row?.services !== undefined);
      assert.equal(row.title, "work");
      assert.equal(row.named, true);
      assert.equal(row.display_name, "work");
    })
  );
});

test("a name that leads nowhere is answered with one usable name for each account", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* names() {
      yield* two;
      yield* rename("second", "work");
      const failure = yield* missing("wrok");
      assert.deepEqual(failure.available, ["main", "work"]);
      for (const name of failure.available) {
        assert.equal((yield* send(name)).status, 200);
      }
    })
  );
});

test("a name an account had goes on leading to it after the next, and after none, while nobody else shows it", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* renamedTwice() {
      yield* two;
      yield* rename("second", "work");
      yield* rename("second", "office");
      for (const name of ["work", "office", "second"]) {
        assert.deepEqual((yield* send(name)).body, BEA, name);
      }
      yield* renameAccountLive.handler({ account: "second", service });
      for (const name of ["work", "office", "second"]) {
        assert.deepEqual((yield* send(name)).body, BEA, name);
      }
      // Whoever signs in under it may mean a new account, so there it is refused as before.
      const refused = yield* signInLive
        .handler({ account: "work", service })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "SignInFailed");
      yield* removeAccountLive.handler({ account: "second", service });
      yield* missing("work");
    })
  );
});

test("a title another account is given later leads to nobody, so a call approved for the first never goes as the second", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* moved() {
      yield* two;
      yield* rename("main", "work");
      assert.deepEqual((yield* send("work")).body, ADA);
      yield* rename("main", "old");
      yield* rename("second", "work");
      const asked = provider.headers.length;
      const failure = yield* missing("work");
      assert.equal(provider.headers.length, asked, "nothing was sent");
      // Bea's account is offered by the name that does lead to it, and no link makes another.
      assert.deepEqual(failure.available, ["old", "second"]);
      assert.equal(
        new URL(failure.sign_in_url).searchParams.has("account"),
        false
      );
      assert.deepEqual((yield* send("second")).body, BEA);
      // Given back to the account that had it first, it leads there again.
      yield* rename("second", "other");
      yield* rename("main", "work");
      assert.deepEqual((yield* send("work")).body, ADA);
    })
  );
});

const NOTES = "connect.names";
/** What a call by Ada's title comes to once `lose` has been at the note of whose it was first. */
const withoutNote = (
  lose: Effect.Effect<unknown, unknown, IIIWorker>,
  why: RegExp
) =>
  Effect.gen(function* lost() {
    yield* two;
    // Hers first, then Bea's: only the note tells them apart.
    yield* rename("main", "work");
    yield* rename("main", "old");
    yield* rename("second", "work");
    yield* lose.pipe(Effect.orDie);
    const asked = provider.headers.length;
    const lines: string[] = [];
    const saying = Logger.layer([
      Logger.make(({ message }) => {
        lines.push(String(message));
      }),
    ]);
    const failure = yield* missing("work").pipe(Effect.provide(saying));
    yield* missing("work").pipe(Effect.provide(saying));
    assert.equal(provider.headers.length, asked, "nothing was sent");
    assert.deepEqual(failure.available, ["old", "second"]);
    const said = lines.filter((line) => line.includes("by its title"));
    assert.equal(said.length, 1, lines.join("\n"));
    assert.match(said[0] ?? "", why);
    // Its stored name works, and so does the next name it is given.
    assert.deepEqual((yield* send("second")).body, BEA);
    yield* rename("second", "fresh");
    assert.deepEqual((yield* send("fresh")).body, BEA);
    // Nobody is led there by the name left behind, whoever takes it.
    yield* rename("main", "work");
    yield* missing("work");
  });

test("a title whose note is lost leads nowhere, once said, until the account is given another", async () => {
  const { passes } = world();
  await passes(
    withoutNote(
      call(stateTake, { key: `${service}:work`, scope: NOTES }),
      /not noted/u
    )
  );
});

test("a title whose note does not read leads nowhere, and no new account takes the name", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* unreadable() {
      yield* withoutNote(
        call(stateSet, {
          key: `${service}:work`,
          scope: NOTES,
          value: { account_id: 7 },
        }),
        /unreadable/u
      );
      yield* rename("main", "old");
      const refused = yield* signInLive
        .handler({ account: "work", service })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "SignInFailed");
    })
  );
});

/** What connect logs, line by line. */
const listening = () => {
  const lines: string[] = [];
  const saying = Logger.layer([
    Logger.make(({ message }) => {
      lines.push(String(message));
    }),
  ]);
  return { lines, saying };
};

const damageRecord = call(stateSet, {
  key: `${service}:main`,
  scope: "connect.accounts",
  value: { account: "main" },
});

test("an account whose record does not read is said once, and the page's new account gets another name", async () => {
  const { passes } = world();
  const { lines, saying } = listening();
  await passes(
    Effect.gen(function* vanished() {
      yield* two;
      yield* damageRecord;
      for (const _read of [1, 2]) {
        const listed = yield* listServicesLive.handler({});
        assert.deepEqual(listed.services[0]?.accounts, ["second"]);
        assert.equal(listed.services[0]?.next_account, "main-2");
      }
    }).pipe(Effect.provide(saying))
  );
  const said = lines.filter((line) => line.includes(`${service} account main`));
  assert.equal(said.length, 1, lines.join("\n"));
  assert.match(said[0] ?? "", /does not read/u);
});

test("a call to an account whose record does not read answers with a link that names none, and it ends in an account", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* linked() {
      yield* two;
      yield* damageRecord;
      const failure = yield* missing("main");
      const query = Object.fromEntries(
        new URL(failure.sign_in_url).searchParams
      );
      assert.equal(query.account, undefined);
      provider.person = ADA;
      const started = yield* startPageLive.handler({
        ...POSTED,
        query_params: query,
      });
      assert.equal(started.status_code, 302, started.body);
      const { record } = yield* (yield* SignIns).finish(
        provider.consent(started.headers.location ?? "")
      );
      assert.equal(record.account, "main-2");
    })
  );
});

test("a record the state worker did not answer for is not taken for one that does not read", async () => {
  // Nothing is stored under main; the read that asks why fails.
  let reads = 0;
  let failing = false;
  const isMain = Schema.is(
    Schema.Struct({
      key: Schema.Literal(`${service}:main`),
      scope: Schema.Literal("connect.accounts"),
    })
  );
  const { close, run } = open(
    makeWorld({}, (asked, proceed) => {
      if (
        failing &&
        asked.functionId === stateGet.id &&
        isMain(asked.payload)
      ) {
        reads += 1;
        // The first is the call looking for the account.
        return reads === 1
          ? proceed
          : Effect.fail(
              new CallFailed({
                code: "TIMEOUT",
                functionId: stateGet.id,
                message: "state did not answer",
              })
            );
      }
      return proceed;
    })
  );
  onTestFinished(close);
  const { lines, saying } = listening();
  const exit = await run(
    Effect.gen(function* busy() {
      yield* services.set(service, provider.service);
      yield* signedIn("second", BEA);
      failing = true;
      const failure = yield* missing("main");
      assert.equal(reads, 2);
      assert.equal(
        new URL(failure.sign_in_url).searchParams.get("account"),
        "main"
      );
      failing = false;
      // An account that is there keeps its name through a sign-in again.
      yield* signedIn("main", ADA);
      assert.equal(
        (yield* signInLive.handler({ account: "main", service })).account,
        "main"
      );
    }).pipe(Effect.provide(saying))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.ok(!lines.some((line) => line.includes("does not read")));
});

/** Ada's main, removed, and the note of whose that name was damaged. */
const mainDamaged = Effect.gen(function* damaged() {
  yield* services.set(service, provider.service);
  yield* signedIn("main", ADA);
  yield* removeAccountLive.handler({ account: "main", service });
  yield* call(stateSet, {
    key: `${service}:main`,
    scope: NOTES,
    value: { account_id: 7 },
  });
});

test("where the note of main does not read, whoever names no account gets the next free name, and it is said once", async () => {
  const { passes } = world();
  const { lines, saying } = listening();
  await passes(
    Effect.gen(function* stuck() {
      yield* mainDamaged;
      // Typed, it stays refused: the name may be somebody's in a call still waiting.
      const typed = yield* signInLive
        .handler({ account: "main", service })
        .pipe(Effect.flip);
      assert.equal(typed._tag, "SignInFailed");
      assert.equal((yield* pressed("main")).status_code, 400);
      // The page's Connect, a failure's link and a link without a name all come to main-2.
      const link = yield* signInLive.handler({ service });
      assert.equal(link.account, "main-2");
      const none = yield* requestLive
        .handler({ method: "GET", path: "/api/me", service })
        .pipe(Effect.flip);
      assert.ok(none instanceof AccountNotFound, String(none));
      assert.equal(
        new URL(none.sign_in_url).searchParams.get("account"),
        "main-2"
      );
      const tab = yield* signInTabLive.handler({ service });
      assert.ok("confirm" in tab);
      assert.equal(tab.account, "main-2");
      provider.person = ADA;
      const started = yield* startPageLive.handler({
        ...POSTED,
        query_params: { service },
      });
      assert.equal(started.status_code, 302, started.body);
      const { record } = yield* (yield* SignIns).finish(
        provider.consent(started.headers.location ?? "")
      );
      assert.equal(record.account, "main-2");
      assert.equal((yield* send("main-2")).status, 200);
      yield* missing("main");
    }).pipe(Effect.provide(saying))
  );
  assert.equal(
    lines.filter((line) => line.includes("account as main")).length,
    1,
    lines.join("\n")
  );
});

test("the page is told the name for another account only where its own pick is taken", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* another() {
      yield* services.set(service, provider.service);
      yield* signedIn("work", BEA);
      const next = listServicesLive
        .handler({})
        .pipe(Effect.map((listed) => listed.services[0]?.next_account));
      assert.equal(yield* next, undefined);
      yield* mainDamaged;
      assert.equal(yield* next, "main-2");
      const offered = yield* listServicesLive.handler({});
      const { accounts } = yield* listAccountsLive.handler({});
      const [suite] = suitesOf(offered.services, accounts);
      assert.ok(suite !== undefined);
      const { account } = anotherAction(suite).input;
      assert.equal(account, "main-2");
      const link = yield* signInLive.handler({ account, service });
      assert.equal(link.account, "main-2");
    })
  );
});

test("a first consent prepared for the page has the name its sign-in will", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* prepared() {
      yield* mainDamaged;
      const { issuer } = provider.service.auth;
      const secure = "https://sign-in.example.com";
      yield* services.set("desk", {
        ...provider.service,
        auth: {
          ...provider.service.auth,
          authorization_endpoint: `${secure}/authorize`,
          client: { type: "operator" },
          issuer: secure,
          token_endpoint: `${issuer}/token`,
        },
        id: "desk",
        name: "Desk",
      });
      yield* setClientLive.handler({ client_id: "desk-app", service: "desk" });
      const consent = listClientsLive
        .handler({})
        .pipe(
          Effect.map(
            ({ clients }) =>
              clients.find(({ suite }) => suite === "desk")?.first_sign_ins?.[0]
                ?.account
          )
        );
      assert.equal(yield* consent, "main");
      yield* call(stateSet, { key: "desk:main", scope: NOTES, value: 7 });
      assert.equal(yield* consent, "main-2");
    })
  );
});

test("the page after a sign-in says the name that works, never a title that leads nowhere", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* said() {
      yield* two;
      const shown = findAccount(service, "second").pipe(
        Effect.flatMap(publicAccount),
        Effect.flatMap(asCalled),
        Effect.map((account) => connectedPage("Tasks", account).body)
      );
      yield* rename("second", "job");
      assert.match(yield* shown, /Say "job"/u);
      yield* rename("main", "work");
      yield* rename("main", "old");
      yield* rename("second", "work");
      assert.match(yield* shown, /Say "second"/u);
    })
  );
});

test("the name of an account that was removed leads nowhere as another's title", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* removed() {
      yield* services.set(service, provider.service);
      yield* signedIn("work", ADA);
      yield* signedIn("second", BEA);
      yield* removeAccountLive.handler({ account: "work", service });
      yield* rename("second", "work");
      yield* missing("work");
      assert.deepEqual((yield* send("second")).body, BEA);
    })
  );
});

test.each(["renamed", "removed"] as const)(
  "no new account is stored under a removed account's name once another that had it as its title is %s",
  async (freed) => {
    const { passes } = world();
    await passes(
      Effect.gen(function* freedTwice() {
        yield* services.set(service, provider.service);
        yield* signedIn("work", ADA);
        yield* signedIn("second", BEA);
        yield* removeAccountLive.handler({ account: "work", service });
        yield* rename("second", "work");
        yield* freed === "renamed"
          ? rename("second", "job")
          : removeAccountLive.handler({ account: "second", service });
        // A call asked while Bea showed the name may still wait: it must not go out as Cleo.
        const refused = yield* signInLive
          .handler({ account: "work", service })
          .pipe(Effect.flip);
        assert.equal(refused._tag, "SignInFailed");
        assert.equal((yield* pressed("work")).status_code, 400);
        yield* missing("work");
      })
    );
  }
);

test("a sign-in again by the title is of that account, which keeps its title, and none is made beside it", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* again() {
      yield* two;
      yield* rename("main", "work");
      const link = yield* signInLive.handler({ account: "work", service });
      assert.equal(link.account, "main");
      provider.person = ADA;
      const started = yield* pressed("work");
      assert.equal(started.status_code, 302, started.body);
      const { record } = yield* (yield* SignIns).finish(
        provider.consent(started.headers.location ?? "")
      );
      assert.equal(record.account, "main");
      assert.deepEqual(yield* shownNames, [
        ["main", "work"],
        ["second", undefined],
      ]);
      const dry = yield* checkImportLive.handler({
        account: "work",
        client_id: "any",
        refresh_token: "secret://IMPORT_ANY",
        service,
      });
      assert.equal(dry.account, "main");
    })
  );
});

test("a title given while a sign-in of the account is under way stays", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* underWay() {
      yield* two;
      provider.person = ADA;
      const started = yield* (yield* SignIns).start(provider.service, "main");
      yield* rename("main", "work");
      yield* (yield* SignIns).finish(provider.consent(started.url));
      assert.deepEqual((yield* shownNames)[0], ["main", "work"]);
    })
  );
});

test("no new account takes a name that is or was another's title, from a link, an import or a sign-in already under way", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* taken() {
      yield* two;
      // Under way for a name nobody had yet.
      const started = yield* (yield* SignIns).start(
        provider.service,
        "work",
        [],
        undefined,
        true
      );
      yield* rename("main", "work");
      provider.person = { email: "cleo@example.com", id: "u-3" };
      const late = yield* (yield* SignIns)
        .finish(provider.consent(started.url))
        .pipe(Effect.flip);
      assert.equal(late._tag, "SignInFailed");
      yield* rename("main", "old");
      const refused = yield* signInLive
        .handler({ account: "work", service })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "SignInFailed");
      assert.match(refused.message, /name of another account/u);
      const page = yield* pressed("work");
      assert.equal(page.status_code, 400);
      assert.match(page.body, /name of another account/u);
      const dry = yield* checkImportLive.handler({
        account: "work",
        client_id: "any",
        refresh_token: "secret://IMPORT_ANY",
        service,
      });
      assert.equal(dry.ready, false);
      assert.equal(dry.checks[0]?.check, "account");
      const main = yield* findAccount(service, "main");
      const { account_id: _id, title: _title, ...fresh } = main;
      assert.equal(
        yield* createAccount(withNewAccountId({ ...fresh, account: "work" })),
        false
      );
      assert.equal((yield* accountsOf(service)).length, 2);
    })
  );
});

test("a name another account has or shows, or one connect gives by itself, is refused as a title", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* refusals() {
      yield* two;
      yield* rename("main", "work");
      for (const to of ["work", "main", "main-2"]) {
        const refused = yield* rename("second", to).pipe(Effect.flip);
        assert.equal(refused._tag, "NameTaken", to);
        assert.match(
          refused.message,
          to === "work" ? /already called/u : /gives names such as main/u
        );
      }
      assert.deepEqual(yield* shownNames, [
        ["main", "work"],
        ["second", undefined],
      ]);
      // Its own stored name takes the title off.
      yield* rename("main", "main");
      assert.deepEqual((yield* shownNames)[0], ["main", undefined]);
    })
  );
});

test("an account renamed by a connect from before titles keeps its name, works and can be renamed", async () => {
  const { made, passes } = world();
  await passes(
    Effect.gen(function* before() {
      yield* services.set(service, provider.service);
      yield* signedIn("main", ADA);
      yield* renamedBefore(service, "main", "work");
      const name = tokenName(service, "work");
      const grant = made.secrets.get(name);
      assert.ok(grant !== undefined);
      assert.deepEqual((yield* send("work")).body, ADA);
      yield* rename("work", "office");
      for (const called of ["work", "office"]) {
        assert.equal((yield* send(called)).account, "work");
      }
      assert.equal(made.secrets.get(name), grant);
      assert.deepEqual(yield* shownNames, [["work", "office"]]);
    })
  );
});

test("an account a connect from before titles left half renamed can be told, signed in and renamed", async () => {
  const { made, passes } = world();
  await passes(
    Effect.gen(function* half() {
      yield* services.set(service, provider.service);
      yield* signedIn("main", ADA);
      const grant = made.secrets.get(tokenName(service, "main")) ?? "";
      // It stopped once the sign-in was moved, and before the account was.
      made.secrets.set(tokenName(service, "work"), grant);
      made.secrets.delete(tokenName(service, "main"));
      yield* rename("main", "work");
      yield* signedIn("main", ADA);
      assert.deepEqual((yield* send("work")).body, ADA);
      assert.deepEqual(yield* shownNames, [["main", "work"]]);
    })
  );
});

test("an account a connect from before titles left under both names loses the old one alone", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* both() {
      yield* services.set(service, provider.service);
      yield* signedIn("main", ADA);
      // It stopped once the account was written anew, and before the old record went.
      const old = yield* findAccount(service, "main");
      yield* renamedBefore(service, "main", "work");
      yield* saveAccount(old);
      const refused = yield* rename("main", "work").pipe(Effect.flip);
      assert.equal(refused._tag, "NameTaken");
      yield* removeAccountLive.handler({ account: "main", service });
      assert.deepEqual((yield* send("work")).body, ADA);
      yield* rename("work", "office");
      assert.deepEqual((yield* send("office")).body, ADA);
      assert.deepEqual(yield* shownNames, [["work", "office"]]);
    })
  );
});

test("the later of two sign-ins for another account finds the first one's by now renamed, and the page goes on to the next name", async () => {
  const { passes } = world();
  await passes(
    Effect.gen(function* twice() {
      yield* services.set(service, provider.service);
      yield* signedIn("main", ADA);
      const another = Effect.gen(function* picked() {
        const offered = yield* listServicesLive.handler({});
        const { accounts } = yield* listAccountsLive.handler({});
        const [suite] = suitesOf(offered.services, accounts);
        assert.ok(suite !== undefined);
        return anotherAction(suite).input.account ?? "";
      });
      const name = yield* another;
      assert.equal(name, "main-2");
      const signIns = yield* SignIns;
      const [first, later] = [
        yield* signIns.start(provider.service, name),
        yield* signIns.start(provider.service, name),
      ];
      provider.person = BEA;
      yield* signIns.finish(provider.consent(first.url));
      yield* rename(name, "work");
      const { record } = yield* signIns.finish(provider.consent(later.url));
      assert.deepEqual([record.account, record.title], ["main-2", "work"]);
      assert.deepEqual(yield* shownNames, [
        ["main", undefined],
        ["main-2", "work"],
      ]);
      assert.equal(yield* another, "main-3");
    })
  );
});

test("a copy named after the account keeps its secret, its reader and the person's Allow through a rename", async () => {
  const COPY = "SLACK_WORK_USER_TOKEN";
  const { entry, made, run } = await allowedWorld(PER_ACCOUNT, "copy-rename");
  const exit = await run(
    Effect.gen(function* renamed() {
      yield* registerDeclared;
      const before = yield* copies.list;
      assert.equal(made.secrets.get(COPY), accessOf(made, "work"));
      yield* renameAccountLive.handler({
        account: "work",
        service: "slack",
        to: "office",
      });
      yield* syncDeclared();
      assert.deepEqual(yield* copies.list, before);
      assert.equal(made.secrets.get(COPY), accessOf(made, "work"));
      assert.deepEqual(made.readersOf.get(COPY), ["slack"]);
      assert.equal(made.secrets.has("SLACK_OFFICE_USER_TOKEN"), false);
      // Reviewed again by the title, it is the same copy: named for the person as they know it.
      const page = yield* ask("office");
      assert.equal(page.status_code, 200, page.body);
      assert.match(page.body, /for the account office/u);
      assert.equal((yield* answer(page.offer)).status_code, 200);
      assert.deepEqual(
        (yield* copies.list).map(({ secret }) => secret),
        [COPY]
      );
      const kept = yield* storedAccount({ account: "work", service: "slack" });
      assert.equal(Option.getOrThrow(kept).title, "office");
    }).pipe(under(entry))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});
