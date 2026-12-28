// One press on Connections signs in to a provider and to what is kept apart from it (src/apart.ts):
// each a grant of its own, asked for in turn. What came first is never undone by what comes after.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Deferred, Effect, Exit, Fiber, Layer, Option, Schema } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { stateList } from "iii-effect/state";
import { afterEach, onTestFinished, test } from "vitest";

import {
  accountsOf,
  Announce,
  findAccount,
  needsSignIn,
  onOf,
  publicAccount,
  services,
  updateAccount,
} from "../src/accounts.ts";
import { oneInApp } from "../src/app-lock.ts";
import { Attempts } from "../src/attempts.ts";
import { recover } from "../src/check.ts";
import type { OAuthService } from "../src/contracts.ts";
import { deliveries } from "../src/delivery-records.ts";
import {
  listAccountsLive,
  removeAccountLive,
  renameAccountLive,
} from "../src/functions.ts";
import { importLive } from "../src/importer.ts";
import { leaveOutServicesLive } from "../src/leave-out.ts";
import {
  addClientLive,
  removeClientLive,
} from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { accountRemovalCostsLive } from "../src/removal-asked.ts";
import { removalCosts } from "../src/removal-costs.ts";
import { say } from "../src/said.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { tokenName } from "../src/token-store.ts";
import { missingFrom } from "../ui/src/choices.ts";
import { leftOutNow } from "../ui/src/one-flow/uses.ts";
import { signInsOf } from "../ui/src/suites.ts";
import { inScope, makeWorld, open } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const ADA = { email: "ada@example.com", id: "u-1" };
afterEach(() => {
  provider.withhold = [];
  provider.person = ADA;
});
provider.person = ADA;

/** What the services for Workspace accounts name as never theirs. */
const PRIVATE_MAIL = "gmail.com";

const member = (
  suite: string,
  id: string,
  more: Partial<OAuthService> = {}
): OAuthService => ({
  ...provider.service,
  auth: {
    ...provider.service.auth,
    // As Google's descriptions have them: connect leaves out what the app was granted before.
    authorization_params: {
      include_granted_scopes: "true",
      prompt: "select_account consent",
    },
    client: { type: "operator" },
    scopes: ["openid", `${id}.read`],
  },
  id,
  name: id,
  suite: { id: suite, name: suite },
  ...more,
});
const ALL = [
  member("google", "mail"),
  member("google", "files"),
  member("google", "admin", { not_for: [PRIVATE_MAIL] }),
  member("google-cloud", "projects"),
  member("google-cloud", "apis"),
  member("google-health", "sleep"),
];
const IDS = ALL.map(({ id }) => id);

const world = (made = makeWorld()) => {
  const { close, run } = open(made);
  onTestFinished(close);
  return async <A, E>(
    what: Effect.Effect<
      A,
      E,
      Parameters<typeof run>[0] extends Effect.Effect<unknown, unknown, infer R>
        ? R
        : never
    >
  ) => {
    const exit = await run(
      Effect.gen(function* ready() {
        for (const service of ALL) {
          yield* services.set(service.id, service);
        }
        yield* addClientLive.handler({
          client_id: "the-app",
          name: "The app",
          suite: "google",
        });
        return yield* what;
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
};

/** What one page of the provider was asked for, and as whom. */
const asked = (url: string) => {
  const params = new URL(url).searchParams;
  return {
    app: params.get("client_id"),
    before: params.get("include_granted_scopes"),
    hint: params.get("login_hint"),
    prompt: params.get("prompt"),
    scopes: params.get("scope")?.split(" ").toSorted(),
  };
};

const stillWaiting = Effect.fnUntraced(function* stillWaiting(attempt: string) {
  const { state } = yield* (yield* Attempts).read(attempt);
  assert.equal(state, "waiting", "the press is not over yet");
});

/** Presses once, and consents on every page the provider then shows. */
const press = (
  input: Parameters<typeof signInTabLive.handler>[0],
  /** Runs before each page after the first is answered. */
  between: (page: number) => void = () => {}
) =>
  Effect.gen(function* pressed() {
    const review = yield* signInTabLive.handler(input);
    assert.ok("confirm" in review);
    const started = yield* signInTabLive.handler({
      ...input,
      confirm: review.confirm,
    });
    assert.ok("url" in started);
    const signIns = yield* SignIns;
    const attempts = yield* Attempts;
    const pages = [asked(started.url)];
    let done = yield* signIns.finish(provider.consent(started.url));
    while (done.next !== undefined) {
      yield* stillWaiting(started.attempt);
      between(pages.length);
      pages.push(asked(done.next.url));
      done = yield* signIns.finish(provider.consent(done.next.url));
    }
    const status = yield* attempts.read(started.attempt);
    return { done, pages, review, status };
  });

const onIn = (suite: string, account = "main") =>
  findAccount(suite, account).pipe(
    Effect.map((record) => Object.keys(onOf(record)).toSorted())
  );

test("one press asks for everything, each part on its own page and in a grant of its own", async () => {
  await world()(
    Effect.gen(function* everything() {
      const { done, pages, review, status } = yield* press({
        service: "mail",
        services: IDS,
      });
      assert.deepEqual(review.services, [
        "mail",
        "admin",
        "files",
        "apis",
        "projects",
        "sleep",
      ]);
      const first = { app: "the-app", before: "false", hint: null };
      const later = { ...first, hint: "u-1", prompt: "consent" };
      assert.deepEqual(pages, [
        {
          ...first,
          prompt: "select_account consent",
          scopes: ["admin.read", "files.read", "mail.read", "openid"],
        },
        { ...later, scopes: ["apis.read", "openid", "projects.read"] },
        { ...later, scopes: ["openid", "sleep.read"] },
      ]);
      assert.deepEqual(done.withheld, []);
      assert.equal(status.state, "done");
      assert.deepEqual(yield* onIn("google"), ["admin", "files", "mail"]);
      assert.deepEqual(yield* onIn("google-cloud"), ["apis", "projects"]);
      assert.deepEqual(yield* onIn("google-health"), ["sleep"]);
      const cloud = yield* findAccount("google-cloud", "main");
      assert.notEqual(cloud.named, true);
      assert.deepEqual(cloud.scopes.toSorted(), [
        "apis.read",
        "openid",
        "projects.read",
      ]);
    })
  );
});

test("an account with only mail gets all the rest in one press, and mail stays on", async () => {
  await world()(
    Effect.gen(function* rest() {
      yield* press({ service: "mail", services: ["mail"] });
      const { pages } = yield* press({
        account: "main",
        service: "files",
        services: IDS.filter((id) => id !== "mail"),
      });
      assert.equal(pages.length, 3);
      assert.deepEqual(yield* onIn("google"), ["admin", "files", "mail"]);
      assert.deepEqual(yield* onIn("google-cloud"), ["apis", "projects"]);
      assert.deepEqual(yield* onIn("google-health"), ["sleep"]);
    })
  );
});

test("a refused page takes nothing back, and the press goes on to the next", async () => {
  await world()(
    Effect.gen(function* refused() {
      const { done, pages, status } = yield* press(
        { service: "mail", services: IDS },
        (page) => {
          provider.withhold = page === 1 ? ["apis.read", "projects.read"] : [];
        }
      );
      assert.equal(pages.length, 3);
      assert.deepEqual(done.withheld, ["apis", "projects"]);
      assert.equal(status.state, "done");
      assert.deepEqual(yield* onIn("google"), ["admin", "files", "mail"]);
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      assert.deepEqual(yield* onIn("google-health"), ["sleep"]);
      // The one list on the page says what was not given.
      const shown = yield* findAccount("google", "main").pipe(
        Effect.flatMap(publicAccount)
      );
      assert.deepEqual(shown.withheld, ["apis", "projects"]);

      // Only those are asked for the next time, on one page.
      provider.withhold = [];
      const before = yield* findAccount("google", "main");
      const again = yield* press({
        account: "main",
        service: "mail",
        services: ["apis", "projects"],
      });
      assert.deepEqual(
        again.pages.map(({ scopes }) => scopes),
        [["apis.read", "openid", "projects.read"]]
      );
      assert.deepEqual(yield* onIn("google-cloud"), ["apis", "projects"]);
      const after = yield* findAccount("google", "main");
      assert.equal(after.grant_generation, before.grant_generation);
      assert.equal(after.withheld, undefined);
    })
  );
});

test("a later page asks for what its service can do without too, and goes on without it", async () => {
  await world()(
    Effect.gen(function* optional() {
      const sleep = member("google-health", "sleep");
      assert.ok(sleep.auth.type === "oauth2");
      yield* services.set("sleep", {
        ...sleep,
        auth: { ...sleep.auth, more_scopes: ["sleep.write"] },
      });
      provider.withhold = ["sleep.write"];
      const { pages } = yield* press({
        service: "mail",
        services: ["mail", "sleep"],
      });
      assert.deepEqual(pages[1]?.scopes, [
        "openid",
        "sleep.read",
        "sleep.write",
      ]);
      assert.deepEqual(yield* onIn("google-health"), ["sleep"]);
    })
  );
});

test("another person on a later page connects nothing there", async () => {
  await world()(
    Effect.gen(function* other() {
      const { status } = yield* press(
        { service: "mail", services: ["mail", "projects"] },
        () => {
          provider.person = { email: "eve@example.com", id: "u-9" };
        }
      );
      assert.equal(status.state, "done");
      assert.deepEqual(yield* onIn("google"), ["mail"]);
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
    })
  );
});

/** Presses for mail, and what else is named, as the person `id`. */
const pressAs = (id: string, account: string, also: readonly string[] = []) =>
  Effect.suspend(() => {
    provider.person = { email: `${id}@example.com`, id };
    return press({ account, service: "mail", services: ["mail", ...also] });
  });

const ofAda = Schema.is(Schema.Struct({ key: Schema.Literal("google:ada") }));

const adaLeavesOut = (...ids: string[]) =>
  leaveOutServicesLive.handler({
    account: "ada",
    left_out: ids,
    service: "google",
  });
const rename = (service: string, account: string, to: string) =>
  renameAccountLive.handler({ account, service, to });

/** Whose each name is, in every suite of the app. */
const whose = Effect.map(accountsOf(), (all) =>
  all
    .map(
      ({ account, identity, service }) => `${service} ${account} ${identity.id}`
    )
    .toSorted()
);

test("a name is one person's in every suite of the app, also once their first account is gone", async () => {
  await world()(
    Effect.gen(function* oneOwner() {
      yield* pressAs("u-ada", "main", ["projects"]);
      yield* removeAccountLive.handler({ account: "main", service: "google" });
      // Bob is new, and main still is Ada in Google Cloud.
      const { status } = yield* pressAs("u-bob", "main", ["projects"]);
      assert.deepEqual(status, {
        account: "main-2",
        service: "mail",
        state: "done",
      });
      assert.deepEqual(yield* whose, [
        "google main-2 u-bob",
        "google-cloud main u-ada",
        "google-cloud main-2 u-bob",
      ]);
      // Ada comes back, and brings her own name back to what she is in Google Cloud.
      yield* pressAs("u-ada", "main-2-new");
      yield* pressAs("u-cleo", "main", ["projects", "sleep"]);
      assert.deepEqual(yield* whose, [
        "google main-2 u-bob",
        "google main-2-new u-ada",
        "google main-3 u-cleo",
        "google-cloud main u-ada",
        "google-cloud main-2 u-bob",
        "google-cloud main-3 u-cleo",
        "google-health main-3 u-cleo",
      ]);
    })
  );
});

test("a person who asks for someone else's name gets the one they have in another suite", async () => {
  await world()(
    Effect.gen(function* theirOwn() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      yield* pressAs("u-bob", "work", ["sleep"]);
      for (const account of ["ada", "work"]) {
        yield* removeAccountLive.handler({ account, service: "google" });
      }
      yield* pressAs("u-ada", "work");
      assert.deepEqual(yield* whose, [
        "google ada u-ada",
        "google-cloud ada u-ada",
        "google-health work u-bob",
      ]);
    })
  );
});

test("two sign-ins that finish at once in two suites get two names", async () => {
  // Each account is written late, so without its turn the other would not see its name.
  const slow = makeWorld({}, ({ payload }, proceed) =>
    inScope("connect.accounts")(payload)
      ? Effect.yieldNow.pipe(
          Effect.repeat({ times: 500 }),
          Effect.andThen(proceed)
        )
      : proceed
  );
  await world(slow)(
    Effect.gen(function* atOnce() {
      const signIns = yield* SignIns;
      const start = Effect.fnUntraced(function* start(id: string) {
        const service = ALL.find((each) => each.id === id);
        assert.ok(service !== undefined);
        return yield* signIns.start(service, "main");
      });
      const [mail, projects] = [yield* start("mail"), yield* start("projects")];
      provider.person = { email: "ada@example.com", id: "u-ada" };
      const ada = provider.consent(mail.url);
      provider.person = { email: "bob@example.com", id: "u-bob" };
      const bob = provider.consent(projects.url);
      yield* Effect.all([signIns.finish(ada), signIns.finish(bob)], {
        concurrency: "unbounded",
      });
      const names = (yield* accountsOf()).map(({ account }) => account);
      assert.deepEqual(names.toSorted(), ["main", "main-2"]);
    })
  );
});

test("an account put back from the store is not made under a name that is someone else's by now", async () => {
  const made = makeWorld();
  await world(made)(
    Effect.gen(function* putBack() {
      yield* pressAs("u-ada", "main", ["projects"]);
      made.lose("connect.accounts", "connect.defaults");
      const name = tokenName("google-cloud", "main");
      const kept = made.secrets.get(name) ?? "";
      made.secrets.delete(name);
      yield* pressAs("u-bob", "main");
      made.secrets.set(name, kept);
      yield* recover(name, Effect.void);
      assert.deepEqual(yield* whose, ["google main u-bob"]);
    })
  );
});

test("a rename waits for a sign-in that is getting the same name in another suite", async () => {
  const slow = makeWorld({}, ({ payload }, proceed) =>
    inScope("connect.accounts")(payload)
      ? Effect.yieldNow.pipe(
          Effect.repeat({ times: 200 }),
          Effect.andThen(proceed)
        )
      : proceed
  );
  await world(slow)(
    Effect.gen(function* together() {
      yield* pressAs("u-bob", "bob");
      const projects = ALL.find(({ id }) => id === "projects");
      assert.ok(projects !== undefined);
      const { url } = yield* (yield* SignIns).start(projects, "work");
      provider.person = { email: "ada@example.com", id: "u-ada" };
      yield* Effect.all(
        [
          (yield* SignIns).finish(provider.consent(url)),
          renameAccountLive
            .handler({ account: "bob", service: "google", to: "work" })
            .pipe(Effect.exit),
        ],
        { concurrency: "unbounded" }
      );
      const all = yield* accountsOf();
      const owners = all.filter(({ account }) => account === "work");
      assert.equal(owners.length, 1, "one of the two is called work");
      assert.equal(all.length, 2);
    })
  );
});

test("an account put back from the store is not made beside another one of the same person's", async () => {
  const made = makeWorld();
  await world(made)(
    Effect.gen(function* putBack() {
      yield* pressAs("u-ada", "old", ["projects"]);
      made.lose("connect.accounts", "connect.defaults");
      yield* pressAs("u-ada", "new", ["projects"]);
      yield* recover(tokenName("google-cloud", "old"), Effect.void);
      assert.deepEqual(yield* whose, [
        "google new u-ada",
        "google-cloud new u-ada",
      ]);
    })
  );
});

test("a state worker that goes away between two pages ends the press with what is connected", async () => {
  let pages = 0;
  const made = makeWorld({}, ({ functionId, payload }, proceed) =>
    pages === 1 &&
    functionId === stateList.id &&
    inScope("connect.accounts")(payload)
      ? Effect.die(new Error("down"))
      : proceed
  );
  await world(made)(
    Effect.gen(function* goesAway() {
      const signIns = yield* SignIns;
      const [mail] = ALL;
      assert.ok(mail !== undefined);
      const started = yield* signIns.start(mail, "main", ["mail", "projects"]);
      const connecting = yield* signIns
        .finish(provider.consent(started.url))
        .pipe(
          Effect.provideService(Announce, {
            // Said once the account is saved.
            send: () =>
              Effect.sync(() => {
                pages = 1;
              }),
          })
        );
      assert.equal(connecting.next, undefined);
      assert.deepEqual(connecting.withheld, ["projects"]);
      pages = 2;
      const status = yield* (yield* Attempts).read(started.attempt);
      assert.equal(status.state, "done");
      assert.deepEqual(yield* onIn("google"), ["mail"]);
    })
  );
});

test("what a later page came to is noted on the account of the press, never on a new one of its name", async () => {
  const made = makeWorld();
  await world(made)(
    Effect.gen(function* reused() {
      const signIns = yield* SignIns;
      const [mail] = ALL;
      assert.ok(mail !== undefined);
      provider.person = { email: "ada@example.com", id: "u-ada" };
      const started = yield* signIns.start(mail, "main", ["mail", "projects"]);
      const { next } = yield* signIns.finish(provider.consent(started.url));
      assert.ok(next !== undefined);
      yield* removeAccountLive.handler({ account: "main", service: "google" });
      yield* pressAs("u-bob", "main");
      const before = yield* findAccount("google", "main");
      assert.equal(before.identity.id, "u-bob");
      const announced = made.events.length;
      const ended = yield* signIns
        .finish({ error: "access_denied", state: next.state })
        .pipe(Effect.flip);
      assert.equal(ended.said?.id, "sign-in.removed-meanwhile");
      const status = yield* (yield* Attempts).read(started.attempt);
      assert.ok(status.state === "failed");
      assert.equal(status.reason.key, "sign-in.removed-meanwhile");
      assert.deepEqual(yield* findAccount("google", "main"), before);
      assert.deepEqual(made.events.slice(announced), []);
    })
  );
});

test("a later page that gave nothing is announced once more, so every open page reads it", async () => {
  const made = makeWorld();
  await world(made)(
    Effect.gen(function* announced() {
      const signIns = yield* SignIns;
      const [mail] = ALL;
      assert.ok(mail !== undefined);
      const started = yield* signIns.start(mail, "main", ["mail", "projects"]);
      const { next } = yield* signIns.finish(provider.consent(started.url));
      assert.ok(next !== undefined);
      const before = made.events.length;
      yield* signIns.finish({ error: "access_denied", state: next.state });
      assert.deepEqual(
        made.events
          .slice(before)
          .map(({ message, service }) => [service, message]),
        [["google", "google (main) is connected, without projects."]]
      );
      // One that gave everything is announced by itself alone.
      const count = made.events.length;
      yield* press({
        account: "main",
        service: "mail",
        services: ["projects", "sleep"],
      });
      assert.deepEqual(
        made.events.slice(count).map(({ service }) => service),
        ["google-cloud", "google-health"]
      );
    })
  );
});

for (const shared of [true, false]) {
  test(`a rename that waited for a sign-in takes along what that one turned on: a suite ${shared ? "sharing its app" : "with an app of its own"}`, async () => {
    const suite = shared ? "google" : "office";
    const [mail, files] = shared ? ["mail", "files"] : ["notes", "photos"];
    const slow = makeWorld({}, ({ payload }, proceed) =>
      inScope("connect.accounts")(payload)
        ? Effect.yieldNow.pipe(
            Effect.repeat({ times: 200 }),
            Effect.andThen(proceed)
          )
        : proceed
    );
    await world(slow)(
      Effect.gen(function* takesAlong() {
        const signIns = yield* SignIns;
        if (!shared) {
          for (const id of [mail, files]) {
            yield* services.set(id, member(suite, id));
          }
          yield* addClientLive.handler({
            client_id: "another-app",
            name: "Another app",
            suite,
          });
        }
        const first = yield* services.get(mail);
        const second = yield* services.get(files);
        assert.ok(Option.isSome(first) && Option.isSome(second));
        const made = yield* signIns.start(first.value, "main", [mail]);
        yield* signIns.finish(provider.consent(made.url));
        const { url } = yield* signIns.start(second.value, "main", [files]);
        const answer = provider.consent(url);
        const [finished] = yield* Effect.all(
          [
            signIns.finish(answer).pipe(Effect.exit),
            renameAccountLive.handler({
              account: "main",
              service: suite,
              to: "work",
            }),
          ],
          { concurrency: "unbounded" }
        );
        // Whichever came first, a sign-in that says it is done is on the account.
        const on = yield* onIn(suite, "work");
        assert.deepEqual(
          on,
          Exit.isSuccess(finished) ? [mail, files].toSorted() : [mail]
        );
        assert.ok(Exit.isSuccess(finished), "the sign-in had its turn first");
      })
    );
  });
}

for (const [what, meanwhile] of [
  [
    "removed",
    removeAccountLive.handler({ account: "main", service: "google" }),
  ],
  [
    "in need of a sign-in",
    findAccount("google", "main").pipe(
      Effect.flatMap((record) =>
        needsSignIn(record, "google", say("credentials.removed"))
      )
    ),
  ],
] as const) {
  test(`an account ${what} before the last page is not announced as connected when that one gives nothing`, async () => {
    const made = makeWorld();
    await world(made)(
      Effect.gen(function* silent() {
        const signIns = yield* SignIns;
        const [mail] = ALL;
        assert.ok(mail !== undefined);
        const started = yield* signIns.start(mail, "main", [
          "mail",
          "projects",
        ]);
        const { next } = yield* signIns.finish(provider.consent(started.url));
        assert.ok(next !== undefined);
        yield* meanwhile;
        const before = made.events.length;
        const ended = yield* signIns
          .finish({ error: "access_denied", state: next.state })
          .pipe(Effect.result);
        assert.deepEqual(made.events.slice(before), []);
        // Whoever follows it hears of the account by the name it has now, or that it is gone.
        const said = yield* (yield* Attempts).read(started.attempt);
        assert.deepEqual(
          [ended._tag, "account" in said ? said.account : said.state],
          {
            "in need of a sign-in": ["Success", "main"],
            removed: ["Failure", "failed"],
            renamed: ["Success", "work"],
          }[what]
        );
      })
    );
  });
}

test("a press whose first account was removed meanwhile ends with the account its last page made", async () => {
  await world()(
    Effect.gen(function* onlyTheLast() {
      const signIns = yield* SignIns;
      const started = yield* opens({
        account: "ada",
        service: "mail",
        services: ["mail", "projects"],
      });
      const { next } = yield* signIns.finish(provider.consent(started.url));
      assert.ok(next !== undefined);
      yield* removeAccountLive.handler({ account: "ada", service: "google" });
      const done = yield* signIns.finish(provider.consent(next.url));
      assert.deepEqual(
        [done.record.service, done.service.id],
        ["google-cloud", "projects"]
      );
      const { state } = yield* (yield* Attempts).read(started.attempt);
      assert.equal(state, "done");
      assert.deepEqual(yield* accountsOf("google"), []);
    })
  );
});

/** Two tabs for one new account of hers: the first finished, the second still at the provider. */
const twoTabs = (
  first: Parameters<typeof signInTabLive.handler>[0],
  second: Parameters<typeof signInTabLive.handler>[0]
) =>
  Effect.gen(function* bothOpen() {
    const signIns = yield* SignIns;
    const one = yield* opens(first);
    const two = yield* opens(second);
    let done = yield* signIns.finish(provider.consent(one.url));
    while (done.next !== undefined) {
      done = yield* signIns.finish(provider.consent(done.next.url));
    }
    const state = new URL(two.url).searchParams.get("state") ?? "";
    return {
      ends: (record = done.record) => signIns.overtaken(state, record),
      record: done.record,
      status: (yield* Attempts).read(two.attempt),
      two,
    };
  });
const ASKS = { account: "ada", service: "mail", services: ["mail"] } as const;
const CLOUD = { ...ASKS, services: ["mail", "projects"] } as const;

for (const [what, first, second] of [
  ["the same", ASKS, ASKS],
  ["what is on in a grant kept apart", CLOUD, CLOUD],
  ["less", CLOUD, ASKS],
] as const) {
  test(`a sign-in still open that asks for ${what} ends with the one that made its account`, async () => {
    await world()(
      Effect.gen(function* endsWithIt() {
        const { ends, status, two } = yield* twoTabs(first, second);
        assert.equal(yield* ends(), true);
        const { state } = yield* status;
        assert.equal(state, "done");
        // It is forgotten: its consent finishes nothing any more, and nothing ends it twice.
        const late = yield* (yield* SignIns)
          .finish(provider.consent(two.url))
          .pipe(Effect.flip);
        assert.equal(late.kind, "expired");
        assert.equal(yield* ends(), false);
      })
    );
  });
}

for (const [what, first, second] of [
  ["asks for more", ASKS, { ...ASKS, services: ["mail", "files"] }],
  ["asks for a grant kept apart too", ASKS, CLOUD],
  [
    "leaves out what is on now",
    { ...ASKS, services: ["mail", "files"] },
    { ...ASKS, left_out: ["files"] },
  ],
] as const) {
  test(`a sign-in still open that ${what} says that not everything is as chosen in it`, async () => {
    await world()(
      Effect.gen(function* notAsChosen() {
        const { ends, record, status } = yield* twoTabs(first, second);
        const before = yield* findAccount("google", "ada");
        assert.equal(yield* ends(), true);
        const ended = yield* status;
        assert.ok(ended.state === "failed");
        assert.equal(ended.reason.key, "sign-in.overtaken");
        // What was chosen in it is not kept: the person is asked to look.
        assert.deepEqual(yield* findAccount("google", "ada"), before);
        assert.equal(before.account_id, record.account_id);
      })
    );
  });
}

test("an account renamed before the last page is announced by its name when that one gives nothing", async () => {
  const made = makeWorld();
  await world(made)(
    Effect.gen(function* renamedBetween() {
      const signIns = yield* SignIns;
      const [mail] = ALL;
      assert.ok(mail !== undefined);
      const started = yield* signIns.start(mail, "main", ["mail", "projects"]);
      const { next } = yield* signIns.finish(provider.consent(started.url));
      assert.ok(next !== undefined);
      yield* rename("google", "main", "work");
      const before = made.events.length;
      yield* signIns.finish({ error: "access_denied", state: next.state });
      assert.deepEqual(
        made.events
          .slice(before)
          .map(({ account, message }) => [account, message]),
        [["main", "google (work) is connected, without projects."]]
      );
      const { title, withheld } = yield* findAccount("google", "main");
      assert.deepEqual([title, withheld], ["work", ["projects"]]);
    })
  );
});

test("a service the account can never use stays that in a sign-in that ends with another, and is not called withheld", async () => {
  await world()(
    Effect.gen(function* neverTheirs() {
      provider.person = { email: `ada@${PRIVATE_MAIL}`, id: "u-ada" };
      const both = { ...ASKS, services: ["mail", "admin"] };
      const { ends, status } = yield* twoTabs(both, both);
      const before = yield* shownIn("google");
      assert.deepEqual(before.not_for_account, ["admin"]);
      yield* ends();
      assert.equal((yield* status).state, "done");
      const after = yield* shownIn("google");
      assert.deepEqual(
        [after.not_for_account, after.withheld],
        [["admin"], undefined]
      );
    })
  );
});

test("a sign-in that was to replace a key kept elsewhere is not called done with another's account", async () => {
  await world()(
    Effect.gen(function* replacing() {
      const [mail] = ALL;
      assert.ok(mail !== undefined);
      const signIns = yield* SignIns;
      const one = yield* opens(ASKS);
      const two = yield* signIns.start(
        mail,
        "ada",
        ["mail"],
        undefined,
        false,
        undefined,
        false,
        "MAIL_COPY"
      );
      const { record } = yield* signIns.finish(provider.consent(one.url));
      assert.equal(yield* signIns.overtaken(two.state, record), true);
      const ended = yield* (yield* Attempts).read(two.attempt);
      assert.ok(ended.state === "failed");
      assert.equal(ended.reason.key, "sign-in.overtaken");
    })
  );
});

test("a sign-in ends with another only once nobody else is changing the person's accounts", async () => {
  await world()(
    Effect.gen(function* itsTurn() {
      const { ends, status } = yield* twoTabs(ASKS, ASKS);
      const changing = yield* Deferred.make<boolean>();
      const other = yield* Deferred.await(changing).pipe(
        oneInApp("google"),
        Effect.forkChild({ startImmediately: true })
      );
      const ending = yield* Effect.forkChild(ends(), {
        startImmediately: true,
      });
      yield* Effect.promise(async () => {
        await setImmediate();
      });
      assert.equal((yield* status).state, "waiting");
      yield* Deferred.succeed(changing, true);
      yield* Fiber.join(other);
      yield* Fiber.join(ending);
      assert.equal((yield* status).state, "done");
    })
  );
});

test("what was left out in the sign-in that ends with another is kept, since it was chosen later", async () => {
  await world()(
    Effect.gen(function* choiceKept() {
      const { ends, status } = yield* twoTabs(ASKS, {
        ...ASKS,
        left_out: ["files"],
      });
      assert.equal((yield* shownIn("google")).left_out, undefined);
      yield* ends();
      assert.equal((yield* status).state, "done");
      assert.deepEqual((yield* shownIn("google")).left_out, ["files"]);
    })
  );
});

test("a sign-in for another name, one through another app, and one that renews are not ended with an account they don't wait for", async () => {
  await world()(
    Effect.gen(function* others() {
      const { ends, record, status } = yield* twoTabs(ASKS, ASKS);
      // The name was someone else's in another suite: the account made has another.
      assert.equal(yield* ends({ ...record, account: "ada-2" }), false);
      // A later page of a press made one in a grant kept apart.
      assert.equal(yield* ends({ ...record, service: "google-cloud" }), false);
      assert.equal((yield* status).state, "waiting");
      yield* ends({ ...record, client_id: "another-app" });
      const ended = yield* status;
      assert.ok(ended.state === "failed");
      assert.equal(ended.reason.key, "sign-in.overtaken");
      const again = yield* opens({ ...ASKS, again: true });
      const signIns = yield* SignIns;
      const state = new URL(again.url).searchParams.get("state") ?? "";
      assert.equal(yield* signIns.overtaken(state, record), false);
      yield* signIns.finish(provider.consent(again.url));
    })
  );
});

test("a sign-in still open ends with a word of it though what was made cannot be read", async () => {
  let away = false;
  const made = makeWorld({}, ({ functionId }, proceed) =>
    away && functionId.startsWith("state::")
      ? Effect.die(new Error("down"))
      : proceed
  );
  await world(made)(
    Effect.gen(function* storeAway() {
      const { ends, status } = yield* twoTabs(ASKS, ASKS);
      away = true;
      assert.equal(yield* ends(), true);
      away = false;
      const ended = yield* status;
      assert.ok(ended.state === "failed");
      assert.equal(ended.reason.key, "sign-in.overtaken");
    })
  );
});

test("the later of two tabs is not called connected when what it was to make goes as its choice is written", async () => {
  let loses = false;
  const made: World = makeWorld({}, ({ functionId, payload }, proceed) =>
    loses && functionId === "state::compare-and-set" && ofAda(payload)
      ? Effect.suspend(() => {
          loses = false;
          // Another write comes first: the service this one was to turn on is off again.
          made.changeAccount("google", "ada", (stored) => {
            const { files: _off, ...on } = stored.on ?? {};
            return { ...stored, on };
          });
          return proceed;
        })
      : proceed
  );
  await world(made)(
    Effect.gen(function* goesMeanwhile() {
      const both = { ...ASKS, services: ["mail", "files"] };
      const { two } = yield* twoTabs(both, { ...both, left_out: ["admin"] });
      loses = true;
      const late = yield* (yield* SignIns)
        .finish(provider.consent(two.url))
        .pipe(Effect.flip);
      assert.equal(late.said?.id, "sign-in.account-changed");
      assert.equal(loses, false);
      assert.deepEqual(yield* onIn("google", "ada"), ["mail"]);
      // Nor is anything chosen in it written there.
      assert.equal((yield* shownIn("google")).left_out, undefined);
    })
  );
});

test("a name a person chose, taken by someone else in another suite, gets a number", async () => {
  await world()(
    Effect.gen(function* chosen() {
      yield* pressAs("u-ada", "work", ["sleep"]);
      yield* removeAccountLive.handler({ account: "work", service: "google" });
      yield* pressAs("u-bob", "work");
      assert.deepEqual(yield* whose, [
        "google work-2 u-bob",
        "google-health work u-ada",
      ]);
    })
  );
});

test("an import to a name that is someone else's in another suite of the app is refused", async () => {
  const made = makeWorld();
  await world(made)(
    Effect.gen(function* imported() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      yield* removeAccountLive.handler({ account: "ada", service: "google" });
      yield* pressAs("u-bob", "bob");
      const { refresh_token: token } = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ refresh_token: Schema.String }))
      )(made.secrets.get(tokenName("google", "bob")));
      yield* removeAccountLive.handler({ account: "bob", service: "google" });
      made.secrets.set("IMPORT_BOB", token);
      const refused = yield* importLive
        .handler({
          account: "ada",
          client_id: "the-app",
          refresh_token: "secret://IMPORT_BOB",
          service: "mail",
        })
        .pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.kind, "wrong_person");
      assert.deepEqual(yield* whose, ["google-cloud ada u-ada"]);
    })
  );
});

test("no account is renamed to what someone else is called in another suite of the app", async () => {
  await world()(
    Effect.gen(function* renamed() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      yield* pressAs("u-bob", "bob");
      yield* removeAccountLive.handler({ account: "ada", service: "google" });
      const refused = yield* renameAccountLive
        .handler({ account: "bob", service: "google", to: "ada" })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "NameTaken");
      // Their own name in another suite is theirs to take.
      yield* pressAs("u-ada", "second");
      yield* renameAccountLive.handler({
        account: "second",
        service: "google",
        to: "ada",
      });
      assert.deepEqual(yield* whose, [
        "google bob u-bob",
        "google second u-ada",
        "google-cloud ada u-ada",
      ]);
      const { title } = yield* findAccount("google", "second");
      assert.equal(title, "ada");
    })
  );
});

test("a private account leaves off by itself what it can never use, and is not asked again", async () => {
  await world()(
    Effect.gen(function* personal() {
      provider.person = { email: `ada@${PRIVATE_MAIL}`, id: "u-2" };
      const { done } = yield* press({
        service: "mail",
        services: ["mail", "admin"],
      });
      assert.deepEqual(done.withheld, []);
      assert.deepEqual(yield* onIn("google"), ["mail"]);
      const shown = yield* publicAccount(done.record);
      assert.deepEqual(shown.not_for_account, ["admin"]);
      assert.equal(shown.withheld, undefined);
      // Reconnect keeps what was said.
      yield* press({ account: "main", again: true, service: "mail" });
      const after = yield* findAccount("google", "main").pipe(
        Effect.flatMap(publicAccount)
      );
      assert.deepEqual(after.not_for_account, ["admin"]);
      // Left out by the person, it is their choice and no longer said.
      const left = yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["admin", "projects"],
        service: "google",
      });
      assert.deepEqual(left.left_out, ["admin", "projects"]);
      assert.equal(left.not_for_account, undefined);
    })
  );
});

test("a grant kept apart goes once nothing of it is left on, and another person's stays", async () => {
  await world()(
    Effect.gen(function* apart() {
      yield* pressAs("u-bob", "bob", ["mail", "projects"]);
      yield* pressAs("u-ada", "ada", ["mail", "projects", "apis"]);
      const onApart = Effect.gen(function* read() {
        return (yield* accountsOf("google-cloud")).map((record) => [
          record.account,
          Object.keys(onOf(record)).toSorted(),
        ]);
      });
      assert.deepEqual((yield* adaLeavesOut("projects")).left_out, [
        "projects",
      ]);
      assert.deepEqual(yield* onApart, [
        ["ada", ["apis"]],
        ["bob", ["projects"]],
      ]);
      yield* adaLeavesOut("projects", "apis");
      assert.deepEqual(yield* onApart, [["bob", ["projects"]]]);
      assert.deepEqual(yield* onIn("google", "ada"), ["mail"]);
    })
  );
});

/** A service of these with something planned, and whether it has words for being off. */
const planning = (suite: string, id: string, off: boolean) => {
  const kind = {
    id: "jobs",
    one: `This also cancels 1 job of ${id}.`,
    several: `This also cancels {count} jobs of ${id}.`,
  };
  return member(suite, id, {
    removal_costs: [
      off
        ? {
            ...kind,
            off: {
              one: `1 job of ${id} won't run.`,
              several: `{count} jobs of ${id} won't run.`,
            },
          }
        : kind,
    ],
  });
};

/** What connect says ends when Ada turns these off. */
const endingForAda = (...ids: string[]) =>
  accountRemovalCostsLive.handler({
    account: "ada",
    service: "google",
    turning_off: ids,
  });

test("what is planned in a grant kept apart is asked of that grant's account, and as at a removal once nothing of it stays on", async () => {
  const askedFor: string[] = [];
  const worker = serve(
    implement(removalCosts("cloud"), ({ account_id: id }) =>
      Effect.sync(() => {
        askedFor.push(id);
        return { counts: { jobs: 2 } };
      })
    )
  );
  await world()(
    Effect.gen(function* apart() {
      const projects = planning("google-cloud", "projects", true);
      yield* services.set("projects", projects);
      yield* pressAs("u-bob", "bob", ["projects"]);
      yield* pressAs("u-ada", "ada", ["files", "projects", "apis"]);
      const cloud = yield* findAccount("google-cloud", "ada");
      assert.ok(cloud.account_id !== undefined);
      assert.deepEqual(yield* endingForAda("files", "projects"), {
        complete: true,
        says: ["2 jobs of projects won't run."],
      });
      // Its sign-in goes with the last one, and what was planned with it for good.
      assert.deepEqual(yield* endingForAda("projects", "apis"), {
        complete: true,
        says: ["This also cancels 2 jobs of projects."],
      });
      assert.deepEqual(askedFor, [cloud.account_id, cloud.account_id]);
      assert.deepEqual(yield* endingForAda("files", "apis"), {
        complete: true,
        says: [],
      });
      assert.equal(askedFor.length, 2, "nothing of theirs goes off");
      assert.deepEqual(yield* onIn("google-cloud", "ada"), [
        "apis",
        "projects",
      ]);
    }).pipe(
      Effect.provide(Layer.fresh(worker)),
      Effect.provideService(PinnedOwners, { projects: "cloud" })
    )
  );
});

test("the page is told which services to ask about before they are turned off", async () => {
  await world()(
    Effect.gen(function* flagged() {
      for (const service of [
        planning("google", "mail", true),
        // Only a removal ends what it has planned.
        planning("google", "files", false),
        planning("google-cloud", "projects", false),
      ]) {
        yield* services.set(service.id, service);
      }
      const { services: listed } = yield* listServicesLive.handler({});
      assert.deepEqual(
        listed.flatMap(({ asks_before_off: asks, id }) =>
          asks === true ? [id] : []
        ),
        // Turning off the last of a grant kept apart removes it, whichever one that is.
        ["apis", "mail", "projects"]
      );
    })
  );
});

test("what was handed on for a grant kept apart is taken back though the store went away after it was gone", async () => {
  let gone: boolean | undefined;
  const cloudOfAda = Schema.is(
    Schema.Struct({ key: Schema.Literal("google-cloud:ada") })
  );
  const made = makeWorld({}, ({ functionId, payload }, proceed) => {
    if (functionId === "state::delete" && cloudOfAda(payload)) {
      gone ??= true;
    }
    return gone === true && functionId === "state::get" && ofAda(payload)
      ? Effect.die(new Error("down"))
      : proceed;
  });
  await world(made)(
    Effect.gen(function* halfway() {
      yield* pressAs("u-ada", "ada", ["mail", "projects"]);
      yield* deliveries.set("projects", {
        account: "ada",
        bindings: [],
        confirmed_at: "2026-12-24T00:00:00.000Z",
        key: "projects",
        secret: "PROJECTS_TOKEN",
        service: "projects",
        suite: "google-cloud",
        worker: "reader",
        written: "nothing-connect-wrote",
      });
      const ended = yield* adaLeavesOut("projects").pipe(Effect.exit);
      gone = false;
      assert.equal(ended._tag, "Failure");
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      assert.deepEqual(yield* deliveries.list, []);
      // The choice was kept first.
      const { left_out: kept } = yield* findAccount("google", "ada");
      assert.deepEqual(kept, ["projects"]);
    })
  );
});

test("a grant kept apart that gets a service while its last one is taken out is kept with it, or never got it", async () => {
  await world()(
    Effect.gen(function* race() {
      yield* pressAs("u-ada", "ada", ["mail", "projects"]);
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(
        member("google-cloud", "apis"),
        "ada",
        []
      );
      const [ended] = yield* Effect.all(
        [
          signIns.finish(provider.consent(late)).pipe(Effect.result),
          adaLeavesOut("projects"),
        ],
        { concurrency: "unbounded" }
      );
      const left = (yield* accountsOf("google-cloud")).map((record) =>
        Object.keys(onOf(record)).toSorted()
      );
      assert.deepEqual(left, ended._tag === "Success" ? [["apis"]] : []);
    })
  );
});

test("taking a service out and renaming the grant kept apart never wait for each other for good", async () => {
  await world()(
    Effect.gen(function* both() {
      yield* pressAs("u-ada", "ada", ["mail", "projects", "apis"]);
      const ended = yield* Effect.all(
        [
          adaLeavesOut("projects"),
          renameAccountLive
            .handler({ account: "ada", service: "google-cloud", to: "lab" })
            .pipe(Effect.result),
        ],
        { concurrency: "unbounded" }
      ).pipe(Effect.timeoutOption("5 seconds"));
      assert.equal(ended._tag, "Some");
    })
  );
});

test("a service taken out of a grant kept apart is not brought back by a sign-in of that grant still open", async () => {
  await world()(
    Effect.gen(function* apartOpen() {
      yield* pressAs("u-ada", "ada", ["mail", "projects", "apis"]);
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(
        member("google-cloud", "apis"),
        "ada",
        []
      );
      yield* adaLeavesOut("projects");
      const refused = yield* signIns
        .finish(provider.consent(late))
        .pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.said?.id, "sign-in.account-changed");
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["apis"]);
    })
  );
});

test("a service left out of a grant kept apart is turned on from the other suite's account", async () => {
  await world()(
    Effect.gen(function* fromGoogle() {
      yield* pressAs("u-ada", "ada", ["mail", "projects"]);
      const cloud = yield* findAccount("google-cloud", "ada");
      yield* updateAccount(cloud, (current) => ({
        ...current,
        left_out: ["apis"],
      }));
      const { done } = yield* press({
        account: "ada",
        service: "mail",
        services: ["apis"],
      });
      assert.deepEqual(done.withheld, []);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), [
        "apis",
        "projects",
      ]);
    })
  );
});

test("a new account turns on what the person had left out of a grant kept apart before", async () => {
  await world()(
    Effect.gen(function* cloudFirst() {
      provider.person = { email: "u-ada@example.com", id: "u-ada" };
      yield* press({
        account: "ada",
        service: "projects",
        services: ["projects"],
      });
      const cloud = yield* findAccount("google-cloud", "ada");
      yield* updateAccount(cloud, (current) => ({
        ...current,
        left_out: ["apis"],
      }));
      const { done } = yield* press({
        account: "ada",
        service: "mail",
        services: ["mail", "apis"],
      });
      assert.deepEqual(done.withheld, []);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), [
        "apis",
        "projects",
      ]);
    })
  );
});

test("a service taken out counts though another account of the person's named it as left out before", async () => {
  await world()(
    Effect.gen(function* oldEntry() {
      yield* pressAs("u-ada", "ada", ["mail", "files", "projects"]);
      const cloud = yield* findAccount("google-cloud", "ada");
      yield* updateAccount(cloud, (current) => ({
        ...current,
        left_out: ["files"],
      }));
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(member("google", "admin"), "ada", []);
      yield* adaLeavesOut("files");
      const refused = yield* signIns
        .finish(provider.consent(late))
        .pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.said?.id, "sign-in.account-changed");
      assert.deepEqual(yield* onIn("google", "ada"), ["mail"]);
    })
  );
});

const leavesOutApis = (account: string) =>
  leaveOutServicesLive.handler({
    account,
    left_out: ["apis"],
    service: "google-cloud",
  });

test("a service taken out on the grant kept apart, while a new account's first page is open, stays off", async () => {
  await world()(
    Effect.gen(function* firstGoogle() {
      const cloudOf = (id: string, account: string) =>
        Effect.suspend(() => {
          provider.person = { email: `${id}@example.com`, id };
          return press({
            account,
            service: "projects",
            services: ["projects", "apis"],
          });
        });
      // What another person left out before says nothing of hers.
      yield* cloudOf("u-bob", "bob");
      yield* leavesOutApis("bob");
      yield* cloudOf("u-ada", "ada");
      const input = {
        account: "ada",
        service: "mail",
        services: ["mail", "apis"],
      };
      const review = yield* signInTabLive.handler(input);
      assert.ok("confirm" in review);
      const started = yield* signInTabLive.handler({
        ...input,
        confirm: review.confirm,
      });
      assert.ok("url" in started);
      yield* leavesOutApis("ada");
      const signIns = yield* SignIns;
      const done = yield* signIns.finish(provider.consent(started.url));
      assert.equal(done.next, undefined);
      assert.deepEqual(yield* onIn("google", "ada"), ["mail"]);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["projects"]);
    })
  );
});

test("a service taken out while an earlier page is open is not asked for on a later one, and not called withheld", async () => {
  await world()(
    Effect.gen(function* betweenPages() {
      yield* pressAs("u-ada", "ada");
      const review = yield* signInTabLive.handler({
        account: "ada",
        service: "mail",
        services: ["files", "projects", "sleep"],
      });
      assert.ok("confirm" in review);
      const started = yield* signInTabLive.handler({
        account: "ada",
        confirm: review.confirm,
        service: "mail",
        services: ["files", "projects", "sleep"],
      });
      assert.ok("url" in started);
      yield* adaLeavesOut("projects");
      const signIns = yield* SignIns;
      const first = yield* signIns.finish(provider.consent(started.url));
      assert.ok(first.next);
      assert.equal(first.next.suite, "google-health");
      // Taken out with its own page open: that page gives nothing, and nobody withheld it.
      yield* adaLeavesOut("projects", "sleep");
      const done = yield* signIns.finish(provider.consent(first.next.url));
      assert.equal(done.next, undefined);
      assert.deepEqual(done.withheld, []);
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      assert.deepEqual(yield* accountsOf("google-health"), []);
      const shown = yield* findAccount("google", "ada").pipe(
        Effect.flatMap(publicAccount)
      );
      assert.deepEqual(shown.left_out, ["projects", "sleep"]);
      assert.equal(shown.withheld, undefined);
    })
  );
});

/** Presses as Ada, and leaves the provider's first page open. */
const opens = (input: Parameters<typeof signInTabLive.handler>[0]) =>
  Effect.gen(function* opened() {
    const review = yield* signInTabLive.handler(input);
    assert.ok("confirm" in review);
    const started = yield* signInTabLive.handler({
      ...input,
      confirm: review.confirm,
    });
    assert.ok("url" in started);
    return started;
  });

const cloudLeavesOut = (...ids: string[]) =>
  leaveOutServicesLive.handler({
    account: "ada",
    left_out: ids,
    service: "google-cloud",
  });

const shownIn = (suite: string) =>
  findAccount(suite, "ada").pipe(Effect.flatMap(publicAccount));

/** What an open sign-in is refused with once its service was taken out. */
const refusedAsChanged = Effect.fnUntraced(function* refusedAsChanged(
  url: string
) {
  const refused = yield* (yield* SignIns)
    .finish(provider.consent(url))
    .pipe(Effect.flip);
  assert.ok(refused._tag === "SignInFailed");
  assert.equal(refused.said?.id, "sign-in.account-changed");
});

for (const [when, before] of [
  ["by this connect", adaLeavesOut("projects")],
  [
    "by a connect from before choices had marks",
    findAccount("google", "ada").pipe(
      Effect.flatMap((google) =>
        updateAccount(google, (current) => ({
          ...current,
          left_out: ["projects"],
        }))
      )
    ),
  ],
] as const) {
  test(`a service left out ${when}, turned on from the grant kept apart, and taken out again stays off`, async () => {
    await world()(
      Effect.gen(function* oldEntry() {
        yield* pressAs("u-ada", "ada", ["apis"]);
        yield* before;
        yield* press({
          account: "ada",
          service: "projects",
          services: ["projects"],
        });
        assert.equal((yield* shownIn("google")).left_out, undefined);
        const signIns = yield* SignIns;
        const late = yield* signIns.begin(
          member("google-cloud", "apis"),
          "ada",
          []
        );
        yield* adaLeavesOut("projects");
        yield* refusedAsChanged(late);
        assert.deepEqual(yield* onIn("google-cloud", "ada"), ["apis"]);
      })
    );
  });
}

test("a service taken out counts though the account's old entry for it was never cleared", async () => {
  await world()(
    Effect.gen(function* neverCleared() {
      yield* pressAs("u-ada", "ada", ["apis", "projects"]);
      // As a connect from before left it: on in one suite, and left out in the other.
      yield* updateAccount(yield* findAccount("google", "ada"), (current) => ({
        ...current,
        left_out: ["projects"],
      }));
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(
        member("google-cloud", "apis"),
        "ada",
        []
      );
      yield* adaLeavesOut("projects");
      yield* refusedAsChanged(late);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["apis"]);
    })
  );
});

test("what another person left out stays so when someone turns it on", async () => {
  await world()(
    Effect.gen(function* others() {
      yield* pressAs("u-bob", "bob");
      yield* leaveOutServicesLive.handler({
        account: "bob",
        left_out: ["projects"],
        service: "google",
      });
      const bob = yield* findAccount("google", "bob");
      yield* pressAs("u-ada", "ada", ["projects"]);
      assert.deepEqual(yield* findAccount("google", "bob"), bob);
    })
  );
});

test("a service taken out on the grant kept apart while its page is open is not called withheld", async () => {
  await world()(
    Effect.gen(function* outOnCloud() {
      yield* pressAs("u-ada", "ada", ["projects", "apis"]);
      const { url } = yield* opens({
        account: "ada",
        service: "mail",
        services: ["projects"],
      });
      yield* cloudLeavesOut("projects");
      const done = yield* (yield* SignIns).finish(provider.consent(url));
      assert.deepEqual(done.withheld, []);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["apis"]);
      assert.equal((yield* shownIn("google")).withheld, undefined);
    })
  );
});

test("a page that is declined names only what is off, never a service that is still on", async () => {
  const made = makeWorld();
  await world(made)(
    Effect.gen(function* stillOn() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      const { url } = yield* opens({
        account: "ada",
        service: "mail",
        services: ["apis"],
      });
      // The page asks for what is on beside it too.
      assert.deepEqual(asked(url).scopes, [
        "apis.read",
        "openid",
        "projects.read",
      ]);
      const before = made.events.length;
      const done = yield* (yield* SignIns).finish({
        error: "access_denied",
        state: new URL(url).searchParams.get("state") ?? "",
      });
      assert.deepEqual(done.withheld, ["apis"]);
      assert.deepEqual((yield* shownIn("google")).withheld, ["apis"]);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["projects"]);
      assert.deepEqual(
        made.events.slice(before).map(({ message }) => message),
        ["google (ada) is connected, without apis."]
      );
      // Taken out on the grant itself, it is the person's choice and no longer said.
      yield* cloudLeavesOut("apis");
      assert.equal((yield* shownIn("google")).withheld, undefined);
    })
  );
});

test("a later page that gives a part names the rest, until a sign-in of the grant itself gets it", async () => {
  await world()(
    Effect.gen(function* inPart() {
      yield* pressAs("u-ada", "ada");
      const { done } = yield* press(
        {
          account: "ada",
          service: "mail",
          services: ["files", "apis", "projects"],
        },
        () => {
          provider.withhold = ["apis.read"];
        }
      );
      provider.withhold = [];
      assert.deepEqual(done.withheld, ["apis"]);
      assert.deepEqual((yield* shownIn("google")).withheld, ["apis"]);
      yield* press({ account: "ada", service: "apis", services: ["apis"] });
      assert.equal((yield* shownIn("google")).withheld, undefined);
    })
  );
});

test("a service a later page gives, but the account cannot use, is not called withheld any more", async () => {
  await world()(
    Effect.gen(function* notForThem() {
      provider.person = { email: `ada@${PRIVATE_MAIL}`, id: "u-ada" };
      yield* services.set(
        "apis",
        member("google-cloud", "apis", { not_for: [PRIVATE_MAIL] })
      );
      const input = {
        account: "ada",
        service: "mail",
        services: ["mail", "apis", "projects"],
      };
      yield* press(input, () => {
        provider.withhold = ["apis.read", "projects.read"];
      });
      provider.withhold = [];
      assert.deepEqual((yield* shownIn("google")).withheld, [
        "apis",
        "projects",
      ]);
      yield* press({ ...input, services: ["apis", "projects"] });
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["projects"]);
      assert.equal((yield* shownIn("google")).withheld, undefined);
    })
  );
});

test("a service taken out while a press is still starting stays off, and stays the person's choice", async () => {
  let takesOut: Effect.Effect<unknown> | undefined;
  const made = makeWorld({}, ({ functionId, payload }, proceed) => {
    // The sign-in is being kept: its page has not opened yet.
    if (
      takesOut === undefined ||
      functionId !== "state::set" ||
      !inScope("connect.sign-ins")(payload)
    ) {
      return proceed;
    }
    const meanwhile = takesOut;
    takesOut = undefined;
    return Effect.andThen(meanwhile, proceed);
  });
  await world(made)(
    Effect.gen(function* starting() {
      yield* pressAs("u-ada", "ada");
      const input = { account: "ada", service: "mail", services: ["projects"] };
      const review = yield* signInTabLive.handler(input);
      assert.ok("confirm" in review);
      const leaving = adaLeavesOut("projects");
      const context = yield* Effect.context<Effect.Services<typeof leaving>>();
      takesOut = leaving.pipe(Effect.provide(context), Effect.orDie);
      const started = yield* signInTabLive.handler({
        ...input,
        confirm: review.confirm,
        left_out: ["sleep"],
      });
      assert.equal(takesOut, undefined);
      assert.ok("url" in started);
      const done = yield* (yield* SignIns).finish(
        provider.consent(started.url)
      );
      assert.deepEqual(done.withheld, []);
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      assert.deepEqual((yield* shownIn("google")).left_out, [
        "projects",
        "sleep",
      ]);
    })
  );
});

test("a service just taken out stays the person's choice though what they have on cannot be read", async () => {
  let away = false;
  let missed = 0;
  const made = makeWorld({}, ({ functionId, payload }, proceed) => {
    if (
      !away ||
      functionId !== stateList.id ||
      !inScope("connect.accounts")(payload)
    ) {
      return proceed;
    }
    missed += 1;
    return Effect.die(new Error("down"));
  });
  await world(made)(
    Effect.gen(function* unread() {
      yield* pressAs("u-ada", "ada");
      const { url } = yield* opens({
        account: "ada",
        service: "mail",
        services: ["apis", "projects"],
      });
      yield* adaLeavesOut("projects");
      const { left_out_marks: marks } = yield* findAccount("google", "ada");
      assert.deepEqual(Object.keys(marks ?? {}), ["projects"]);
      away = true;
      const done = yield* (yield* SignIns).finish({
        error: "access_denied",
        state: new URL(url).searchParams.get("state") ?? "",
      });
      away = false;
      assert.equal(missed > 0, true);
      // Nobody knows what they still lack: what the page did not give is said, and nothing noted.
      assert.deepEqual(done.withheld, ["apis", "projects"]);
      const after = yield* findAccount("google", "ada");
      assert.deepEqual(after.left_out, ["projects"]);
      assert.deepEqual(after.left_out_marks, marks);
      assert.equal(after.withheld, undefined);
    })
  );
});

test("a later page that was allowed but could not be saved is said, while the store is away", async () => {
  let away = false;
  const made = makeWorld({}, ({ functionId, payload }, proceed) =>
    away && functionId === stateList.id && inScope("connect.accounts")(payload)
      ? Effect.die(new Error("down"))
      : proceed
  );
  await world(made)(
    Effect.gen(function* notSaved() {
      yield* pressAs("u-ada", "ada");
      const { attempt, url } = yield* opens({
        account: "ada",
        service: "mail",
        services: ["projects"],
      });
      away = true;
      const done = yield* (yield* SignIns).finish(provider.consent(url));
      away = false;
      assert.deepEqual(done.withheld, ["projects"]);
      const { state } = yield* (yield* Attempts).read(attempt);
      assert.equal(state, "done");
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      // The provider withheld nothing: that is not kept of it.
      assert.equal((yield* findAccount("google", "ada")).withheld, undefined);
    })
  );
});

test("of two tabs that ask for the same, the one that declines does not call missing what the other turned on", async () => {
  const made = makeWorld();
  await world(made)(
    Effect.gen(function* inTwoTabs() {
      provider.person = { email: "u-ada@example.com", id: "u-ada" };
      const input = {
        account: "ada",
        service: "mail",
        services: ["mail", "sleep"],
      };
      const one = yield* opens(input);
      const two = yield* opens(input);
      const signIns = yield* SignIns;
      const first = yield* signIns.finish(provider.consent(one.url));
      const second = yield* signIns.finish(provider.consent(two.url));
      assert.ok(first.next !== undefined);
      assert.ok(second.next !== undefined);
      yield* signIns.finish(provider.consent(first.next.url));
      const before = made.events.length;
      const done = yield* signIns.finish({
        error: "access_denied",
        state: second.next.state,
      });
      assert.deepEqual(done.withheld, []);
      assert.deepEqual(yield* onIn("google-health", "ada"), ["sleep"]);
      assert.equal((yield* shownIn("google")).withheld, undefined);
      assert.deepEqual(made.events.slice(before), []);
    })
  );
});

test("a second tab for a new account never turns on again what was taken out since", async () => {
  await world()(
    Effect.gen(function* overtakenTab() {
      provider.person = { email: "u-ada@example.com", id: "u-ada" };
      const input = {
        account: "ada",
        left_out: ["files"],
        service: "mail",
        services: ["mail", "projects"],
      };
      const one = yield* opens(input);
      const two = yield* opens(input);
      const signIns = yield* SignIns;
      const first = yield* signIns.finish(provider.consent(one.url));
      assert.ok(first.next !== undefined);
      yield* signIns.finish(provider.consent(first.next.url));
      yield* adaLeavesOut("projects");
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      const done = yield* signIns.finish(provider.consent(two.url));
      assert.equal(done.next, undefined);
      assert.deepEqual(done.withheld, []);
      const shown = yield* shownIn("google");
      assert.equal(shown.left_out?.includes("projects"), true);
      assert.equal(shown.withheld, undefined);
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
    })
  );
});

test("what a second tab was not given stays the person's choice where they took it out since", async () => {
  await world()(
    Effect.gen(function* notGiven() {
      provider.person = { email: "u-ada@example.com", id: "u-ada" };
      const input = {
        account: "ada",
        service: "mail",
        services: ["mail", "files"],
      };
      const one = yield* opens(input);
      const two = yield* opens(input);
      const three = yield* opens(input);
      const signIns = yield* SignIns;
      yield* signIns.finish(provider.consent(one.url));
      yield* adaLeavesOut("files");
      provider.withhold = ["files.read"];
      const done = yield* signIns.finish(provider.consent(two.url));
      provider.withhold = [];
      assert.deepEqual(done.withheld, []);
      const shown = yield* shownIn("google");
      assert.equal(shown.left_out?.includes("files"), true);
      assert.equal(shown.withheld, undefined);
      // One begun before it was taken out does not turn it on either.
      yield* signIns.finish(provider.consent(three.url)).pipe(Effect.exit);
      assert.deepEqual(yield* onIn("google", "ada"), ["mail"]);
    })
  );
});

for (const [what, meanwhile] of [
  ["taken out", adaLeavesOut("projects")],
  [
    "turned on in another tab",
    press({ account: "ada", service: "mail", services: ["projects"] }),
  ],
] as const) {
  test(`a service one page did not give, ${what} while a later page is open, is not named at the end`, async () => {
    const made = makeWorld();
    await world(made)(
      Effect.gen(function* atTheEnd() {
        yield* pressAs("u-ada", "ada");
        const { url } = yield* opens({
          account: "ada",
          service: "mail",
          services: ["projects", "sleep"],
        });
        const signIns = yield* SignIns;
        const { next } = yield* signIns.finish({
          error: "access_denied",
          state: new URL(url).searchParams.get("state") ?? "",
        });
        assert.ok(next !== undefined);
        assert.deepEqual((yield* shownIn("google")).withheld, ["projects"]);
        yield* meanwhile;
        const before = made.events.length;
        const done = yield* signIns.finish(provider.consent(next.url));
        assert.deepEqual(done.withheld, []);
        assert.deepEqual(
          made.events.slice(before).map(({ service }) => service),
          ["google-health"]
        );
      })
    );
  });
}

/** Asks for projects and sleep: projects is declined, and the page for sleep is open. */
const declinesProjects = Effect.gen(function* declines() {
  yield* pressAs("u-ada", "ada");
  const { url } = yield* opens({
    account: "ada",
    service: "mail",
    services: ["projects", "sleep"],
  });
  const { next } = yield* (yield* SignIns).finish({
    error: "access_denied",
    state: new URL(url).searchParams.get("state") ?? "",
  });
  assert.ok(next !== undefined);
  return next.url;
});

test("a service taken out is not named at the end though another one has the same name", async () => {
  await world()(
    Effect.gen(function* sameName() {
      const last = yield* declinesProjects;
      yield* services.set(
        "apis",
        member("google-cloud", "apis", { name: "projects" })
      );
      yield* adaLeavesOut("projects");
      const done = yield* (yield* SignIns).finish(provider.consent(last));
      assert.deepEqual(done.withheld, []);
    })
  );
});

test("a service renamed while a later page is open is named as it is called at the end", async () => {
  await world()(
    Effect.gen(function* renamed() {
      const last = yield* declinesProjects;
      yield* services.set(
        "projects",
        member("google-cloud", "projects", { name: "Cloud projects" })
      );
      const done = yield* (yield* SignIns).finish(provider.consent(last));
      assert.deepEqual(done.withheld, ["Cloud projects"]);
    })
  );
});

test("a service that is on is not called withheld though its worker is stopped", async () => {
  await world()(
    Effect.gen(function* stopped() {
      yield* pressAs("u-ada", "ada");
      const input = { account: "ada", service: "mail", services: ["sleep"] };
      const one = yield* opens(input);
      const two = yield* opens(input);
      const signIns = yield* SignIns;
      yield* signIns.finish(provider.consent(one.url));
      yield* services.remove("sleep");
      const done = yield* signIns.finish({
        error: "access_denied",
        state: new URL(two.url).searchParams.get("state") ?? "",
      });
      assert.deepEqual(done.withheld, []);
      assert.equal((yield* findAccount("google", "ada")).withheld, undefined);
    })
  );
});

test("a choice that could not be kept at first counts as new once it is, whatever sign-in is open", async () => {
  let fails = false;
  const made = makeWorld({}, ({ functionId, payload }, proceed) =>
    fails && functionId === "state::compare-and-set" && ofAda(payload)
      ? Effect.die(new Error("down"))
      : proceed
  );
  await world(made)(
    Effect.gen(function* pressedAgain() {
      yield* pressAs("u-ada", "ada", ["apis", "projects"]);
      // An old entry of the account's for what is on by now.
      yield* updateAccount(yield* findAccount("google", "ada"), (current) => ({
        ...current,
        left_out: ["projects"],
        left_out_marks: { projects: "an-older-time" },
      }));
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(
        member("google-cloud", "apis"),
        "ada",
        []
      );
      fails = true;
      const ended = yield* adaLeavesOut("projects").pipe(Effect.exit);
      fails = false;
      assert.equal(ended._tag, "Failure");
      yield* adaLeavesOut("projects");
      yield* refusedAsChanged(late);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["apis"]);
    })
  );
});

test("a service taken out stays off though the account that said so was removed since", async () => {
  await world()(
    Effect.gen(function* choiceGone() {
      yield* pressAs("u-ada", "ada", ["apis", "projects"]);
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(
        member("google-cloud", "apis"),
        "ada",
        []
      );
      yield* adaLeavesOut("projects");
      yield* removeAccountLive.handler({ account: "ada", service: "google" });
      yield* refusedAsChanged(late);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["apis"]);
    })
  );
});

test("what was taken out on an account stays taken out for what they keep, once that account is removed", async () => {
  await world()(
    Effect.gen(function* removedSince() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      const signIns = yield* SignIns;
      // Off when it began: only the choice says that it is to stay off.
      const late = yield* signIns.begin(
        member("google-cloud", "apis"),
        "ada",
        []
      );
      yield* adaLeavesOut("apis", "files");
      yield* removeAccountLive.handler({ account: "ada", service: "google" });
      yield* refusedAsChanged(late);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["projects"]);
      const cloud = yield* findAccount("google-cloud", "ada");
      assert.deepEqual(cloud.left_out, ["apis", "files"]);
      // Asked for since, it is turned on.
      yield* press({ account: "ada", service: "apis", services: ["apis"] });
      assert.deepEqual(yield* onIn("google-cloud", "ada"), [
        "apis",
        "projects",
      ]);
    })
  );
});

test("what was taken out on a grant kept apart stays taken out though that grant goes with its last service", async () => {
  await world()(
    Effect.gen(function* goesWhole() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(
        member("google-cloud", "apis"),
        "ada",
        []
      );
      yield* leavesOutApis("ada");
      yield* adaLeavesOut("projects");
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      yield* refusedAsChanged(late);
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      const { left_out: kept } = yield* findAccount("google", "ada");
      assert.deepEqual(kept, ["apis", "projects"]);
    })
  );
});

test("what the person no longer leaves out is not handed back by a grant kept apart that goes in the same save", async () => {
  await world()(
    Effect.gen(function* noLongerOut() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      yield* leavesOutApis("ada");
      yield* adaLeavesOut("apis", "files");
      assert.deepEqual((yield* findAccount("google-cloud", "ada")).left_out, [
        "apis",
      ]);
      yield* adaLeavesOut("files", "projects");
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      const { left_out: kept } = yield* findAccount("google", "ada");
      assert.deepEqual(kept, ["files", "projects"]);
    })
  );
});

test("what the person no longer leaves out is not handed back by a grant kept apart that goes at a later save", async () => {
  await world()(
    Effect.gen(function* twoSaves() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      yield* leavesOutApis("ada");
      yield* adaLeavesOut("apis", "files");
      yield* adaLeavesOut("files");
      const cloud = yield* findAccount("google-cloud", "ada");
      assert.deepEqual(
        [cloud.left_out, cloud.left_out_marks],
        [undefined, undefined]
      );
      yield* adaLeavesOut("files", "projects");
      const { left_out: kept } = yield* findAccount("google", "ada");
      assert.deepEqual(kept, ["files", "projects"]);
    })
  );
});

test.each(["google:ada", "google-cloud:ada", "google-health:ada"])(
  "nor by either of two that go when a save that failed at %s is pressed again",
  async (key) => {
    let fails = false;
    const isIts = Schema.is(Schema.Struct({ key: Schema.Literal(key) }));
    const made = makeWorld({}, ({ functionId, payload }, proceed) =>
      fails && functionId === "state::compare-and-set" && isIts(payload)
        ? Effect.die(new Error("down"))
        : proceed
    );
    await world(made)(
      Effect.gen(function* pressedAgain() {
        yield* pressAs("u-ada", "ada", ["projects", "sleep"]);
        yield* leavesOutApis("ada");
        yield* leaveOutServicesLive.handler({
          account: "ada",
          left_out: ["apis"],
          service: "google-health",
        });
        yield* adaLeavesOut("apis", "files");
        fails = true;
        const save = adaLeavesOut("files", "projects", "sleep");
        const ended = yield* save.pipe(Effect.exit);
        fails = false;
        assert.equal(ended._tag, "Failure");
        yield* save;
        assert.deepEqual(yield* accountsOf("google-cloud"), []);
        assert.deepEqual(yield* accountsOf("google-health"), []);
        const { left_out: kept } = yield* findAccount("google", "ada");
        assert.deepEqual(kept, ["files", "projects", "sleep"]);
      })
    );
  }
);

test("taking a service out leaves a grant kept apart of the same id at another site alone", async () => {
  await world()(
    Effect.gen(function* elsewhere() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      yield* updateAccount(
        yield* findAccount("google-cloud", "ada"),
        (current) => ({ ...current, site: "elsewhere.example.com" })
      );
      yield* adaLeavesOut("projects");
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["projects"]);
    })
  );
});

test("a choice from before a sign-in began is no newer once its account is removed", async () => {
  await world()(
    Effect.gen(function* olderChoice() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      yield* pressAs("u-bob", "bob", ["projects"]);
      yield* adaLeavesOut("apis");
      provider.person = { email: "u-ada@example.com", id: "u-ada" };
      const signIns = yield* SignIns;
      const late = yield* signIns.begin(
        member("google-cloud", "apis"),
        "ada",
        []
      );
      yield* removeAccountLive.handler({ account: "ada", service: "google" });
      yield* signIns.finish(provider.consent(late));
      assert.deepEqual(yield* onIn("google-cloud", "ada"), [
        "apis",
        "projects",
      ]);
      // Hers says nothing of anybody else's.
      const bob = yield* findAccount("google-cloud", "bob");
      assert.equal(bob.left_out, undefined);
    })
  );
});

test("a press writes nothing as left out that is on for the person", async () => {
  await world()(
    Effect.gen(function* oldList() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      yield* opens({
        account: "ada",
        left_out: ["apis", "projects"],
        service: "mail",
        services: ["sleep"],
      });
      const { left_out: kept } = yield* findAccount("google", "ada");
      assert.deepEqual(kept, ["apis"]);
    })
  );
});

test("a service taken out as a press writes its choice stays the person's choice", async () => {
  let takesOut: Effect.Effect<unknown> | undefined;
  let leaving: Fiber.Fiber<unknown> | undefined;
  const made = makeWorld({}, ({ functionId, payload }, proceed) =>
    Effect.gen(function* meanwhile() {
      if (
        takesOut !== undefined &&
        functionId === "state::compare-and-set" &&
        ofAda(payload)
      ) {
        const running = yield* Effect.forkDetach(takesOut);
        takesOut = undefined;
        leaving = running;
        // It is done by then, or waits for the press.
        yield* Fiber.join(running).pipe(Effect.timeoutOption("300 millis"));
      }
      return yield* proceed;
    })
  );
  await world(made)(
    Effect.gen(function* atOnce() {
      yield* pressAs("u-ada", "ada", ["apis", "projects"]);
      const leaves = adaLeavesOut("projects");
      const context = yield* Effect.context<Effect.Services<typeof leaves>>();
      takesOut = leaves.pipe(Effect.provide(context), Effect.orDie);
      yield* opens({
        account: "ada",
        left_out: ["files"],
        service: "mail",
        services: ["sleep"],
      });
      assert.ok(leaving !== undefined);
      yield* Fiber.join(leaving);
      const { left_out: kept } = yield* findAccount("google", "ada");
      assert.equal(kept?.includes("projects"), true);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["apis"]);
    })
  );
});

test("what is left out on one account changes nothing of an account made anew under the other's name", async () => {
  let swaps: Effect.Effect<unknown> | undefined;
  const made = makeWorld({}, ({ functionId, payload }, proceed) => {
    if (swaps === undefined || functionId !== "state::get" || !ofAda(payload)) {
      return proceed;
    }
    const meanwhile = swaps;
    swaps = undefined;
    return Effect.andThen(meanwhile, proceed);
  });
  await world(made)(
    Effect.gen(function* madeAnew() {
      yield* pressAs("u-ada", "ada", ["projects"]);
      const google = yield* findAccount("google", "ada");
      yield* updateAccount(google, (current) => ({
        ...current,
        withheld: ["apis"],
      }));
      const remade = updateAccount(google, (current) => ({
        ...current,
        account_id: "made-anew",
      }));
      const context = yield* Effect.context<Effect.Services<typeof remade>>();
      swaps = remade.pipe(Effect.provide(context), Effect.orDie);
      yield* cloudLeavesOut("apis");
      const after = yield* findAccount("google", "ada");
      assert.equal(after.account_id, "made-anew");
      assert.deepEqual(after.withheld, ["apis"]);
    })
  );
});

test("a grant kept apart is signed in again alone, for the account it is, with no choosing", async () => {
  await world()(
    Effect.gen(function* again() {
      yield* press({ service: "mail", services: IDS });
      const before = yield* findAccount("google", "main");
      const { pages } = yield* press({
        account: "main",
        again: true,
        service: "projects",
      });
      assert.equal(pages.length, 1);
      assert.equal(pages[0]?.hint, "u-1");
      assert.deepEqual(pages[0]?.scopes, [
        "apis.read",
        "openid",
        "projects.read",
      ]);
      assert.deepEqual(yield* findAccount("google", "main"), before);
    })
  );
});

test("the app is the other suite's: listed once, and not removed while a grant apart uses it", async () => {
  await world()(
    Effect.gen(function* app() {
      yield* press({ service: "mail", services: ["mail", "projects"] });
      const { clients } = yield* listClientsLive.handler({});
      assert.deepEqual(
        clients.map(({ accounts_bound: bound, suite }) => ({ bound, suite })),
        [{ bound: ["main"], suite: "google" }]
      );
      const ref = clients[0]?.client_ref;
      assert.ok(ref !== undefined);
      const refused = yield* removeClientLive
        .handler({ client_ref: ref, suite: "google" })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "ServiceRejected");
      const { services: listed } = yield* listServicesLive.handler({});
      assert.equal(
        listed.find(({ id }) => id === "sleep")?.apart?.with,
        "google"
      );
      assert.equal(listed.find(({ id }) => id === "mail")?.apart, undefined);
    })
  );
});

/** Google's row as the page draws it from what connect lists. */
const googleRow = Effect.gen(function* drawn() {
  const { accounts } = yield* listAccountsLive.handler({});
  const { clients } = yield* listClientsLive.handler({});
  const { services: offered } = yield* listServicesLive.handler({});
  return signInsOf(offered, accounts, clients).find(
    ({ id }) => id === "google"
  );
});

/** Unticks files under What it may do, on a page that lists nothing of Cloud: its worker is stopped. */
const unticksFiles = Effect.gen(function* unticks() {
  const { accounts } = yield* listAccountsLive.handler({});
  const { clients } = yield* listClientsLive.handler({});
  const { services: offered } = yield* listServicesLive.handler({});
  const google = signInsOf(
    offered.filter(({ suite }) => suite !== "google-cloud"),
    accounts,
    clients
  ).find(({ id }) => id === "google");
  const row = google?.accounts.find(({ account }) => account === "ada");
  assert.ok(google !== undefined && row !== undefined);
  const leftOut = leftOutNow(google, row, ["files"]);
  assert.ok(leftOut !== undefined);
  yield* adaLeavesOut(...leftOut);
});

test("unticking one service never takes away the grant kept apart that another tab got", async () => {
  await world()(
    Effect.gen(function* inTwoTabs() {
      provider.person = { email: "u-ada@example.com", id: "u-ada" };
      const mailAndFiles = { account: "ada", service: "mail" };
      const one = yield* opens({
        ...mailAndFiles,
        services: ["mail", "files", "projects"],
      });
      const two = yield* opens({
        ...mailAndFiles,
        left_out: ["projects"],
        services: ["mail", "files"],
      });
      const signIns = yield* SignIns;
      const { next } = yield* signIns.finish(provider.consent(one.url));
      assert.ok(next !== undefined);
      yield* signIns.finish(provider.consent(next.url));
      yield* signIns.finish(provider.consent(two.url));
      const google = yield* findAccount("google", "ada");
      yield* unticksFiles;
      assert.deepEqual(yield* onIn("google", "ada"), ["mail"]);
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["projects"]);
      // On for the person: the later tab's list was not kept over that.
      assert.equal(google.left_out, undefined);
    })
  );
});

test("an old entry for what is on in the grant kept apart is not shown, and turns nothing off", async () => {
  await world()(
    Effect.gen(function* oldEntry() {
      yield* pressAs("u-ada", "ada", ["files", "projects"]);
      yield* updateAccount(yield* findAccount("google", "ada"), (current) => ({
        ...current,
        left_out: ["apis", "projects"],
      }));
      // Another person's account that has it on says nothing of hers.
      yield* pressAs("u-bob", "bob", ["apis"]);
      assert.deepEqual((yield* shownIn("google")).left_out, ["apis"]);
      const { accounts } = yield* listAccountsLive.handler({
        service: "google",
      });
      const listed = accounts.find(({ account }) => account === "ada");
      assert.ok(listed !== undefined && "left_out" in listed);
      assert.deepEqual(listed.left_out, ["apis"]);
      yield* unticksFiles;
      assert.deepEqual(yield* onIn("google-cloud", "ada"), ["projects"]);
    })
  );
});

test("a service turned on before it was kept apart is asked for in its own suite", async () => {
  await world()(
    Effect.gen(function* fromBefore() {
      // As the version before stored it: one suite, one grant.
      yield* services.set("projects", member("google", "projects"));
      yield* press({ service: "mail", services: ["mail", "projects"] });
      assert.deepEqual(yield* onIn("google"), ["mail", "projects"]);
      yield* services.set("projects", member("google-cloud", "projects"));
      const { pages } = yield* press({
        account: "main",
        service: "mail",
        services: ["projects"],
      });
      assert.equal(pages.length, 1);
      assert.deepEqual(yield* onIn("google-cloud"), ["projects"]);
      const row = yield* googleRow;
      assert.deepEqual(row?.accounts[0]?.choice?.on.toSorted(), [
        "mail",
        "projects",
      ]);
    })
  );
});

test("the page asks for a service kept apart since, though the account's old record lists it", async () => {
  await world()(
    Effect.gen(function* stillListed() {
      yield* services.set("projects", member("google", "projects"));
      yield* press({ service: "mail", services: ["mail", "projects"] });
      yield* services.set("projects", member("google-cloud", "projects"));
      // Its own worker's: another worker's is not asked for by itself (suite-workers.test.ts).
      const suite = yield* googleRow.pipe(
        Effect.provideService(PinnedOwners, { projects: "google-cloud" })
      );
      const [row] = suite?.accounts ?? [];
      assert.ok(suite !== undefined && row !== undefined);
      assert.ok(missingFrom(suite, row).some(({ id }) => id === "projects"));
    })
  );
});

const ELSEWHERE = "https://elsewhere.example.net";

test("a service kept apart that signs in anywhere else is neither registered nor asked for", async () => {
  await world()(
    Effect.gen(function* foreign() {
      const { auth } = provider.service;
      const stranger = member("google-health", "stranger", {
        auth: {
          ...auth,
          authorization_endpoint: `${ELSEWHERE}/consent`,
          client: { type: "operator" },
          issuer: ELSEWHERE,
          token_endpoint: `${ELSEWHERE}/token`,
        },
      });
      // Before the suite's own worker is here, nothing but the other suite's services says how
      // Google signs in.
      yield* services.remove("sleep");
      const refused = yield* registerServiceLive
        .handler(stranger)
        .pipe(Effect.flip);
      assert.ok(refused._tag === "ServiceRejected");
      assert.equal(refused.said?.id, "services.suite-differs");
      // Stored all the same, as by an older connect: the press leaves it out.
      yield* services.set("stranger", stranger);
      const { pages, review } = yield* press({
        service: "mail",
        services: ["mail", "stranger"],
      });
      assert.deepEqual(review.services, ["mail"]);
      assert.equal(pages.length, 1);
    })
  );
});

test("a later page that would go elsewhere by then is not shown, and what came before stays", async () => {
  await world()(
    Effect.gen(function* moved() {
      const { done, pages } = yield* press({
        service: "mail",
        services: ["mail", "projects", "sleep"],
      });
      assert.equal(pages.length, 3);
      assert.deepEqual(done.withheld, []);

      // Its API moved: its own row shows that, never a press for something beside it.
      yield* services.set(
        "projects",
        member("google-cloud", "projects", {
          api: { ...provider.service.api, base_url: ELSEWHERE },
        })
      );
      const before = yield* findAccount("google-cloud", "main");
      const refused = yield* press({
        account: "main",
        service: "mail",
        services: ["apis"],
      }).pipe(Effect.flip);
      assert.equal(refused._tag, "SignInFailed");
      assert.deepEqual(yield* findAccount("google-cloud", "main"), before);
      assert.deepEqual(yield* onIn("google"), ["mail"]);
    })
  );
});

test("with only a suite kept apart here, the app is set and listed under the suite it is for", async () => {
  await world()(
    Effect.gen(function* alone() {
      for (const { id } of ALL) {
        if (!["apis", "projects"].includes(id)) {
          yield* services.remove(id);
        }
      }
      yield* addClientLive.handler({
        client_id: "another",
        name: "Another",
        suite: "google",
      });
      const { clients } = yield* listClientsLive.handler({});
      assert.deepEqual(
        clients.map(({ client_id: id, suite }) => ({ id, suite })),
        [
          { id: "the-app", suite: "google" },
          { id: "another", suite: "google" },
        ]
      );
      const [row] = signInsOf(
        (yield* listServicesLive.handler({})).services,
        [],
        clients
      );
      assert.equal(row?.id, "google-cloud");
      assert.equal(row.clients?.length, 2);
      assert.equal(row.apart, undefined);
    })
  );
});

test("while none of a suite's services is here, nothing done to its account reaches one kept apart", async () => {
  await world()(
    Effect.gen(function* gone() {
      yield* press({ service: "mail", services: ["mail", "projects"] });
      for (const { id, suite } of ALL) {
        if (suite?.id === "google") {
          yield* services.remove(id);
        }
      }
      const refused = yield* removeAccountLive
        .handler({ account: "main", service: "google" })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "UnknownService");
      assert.deepEqual(yield* onIn("google-cloud"), ["projects"]);
    })
  );
});

test("a service with the name of a suite kept apart, back in the first suite, never means that suite's account", async () => {
  const made = makeWorld();
  await world(made)(
    Effect.gen(function* rolledBack() {
      yield* press({ service: "mail", services: ["mail", "projects"] });
      // As the older worker has them: none is left in the suite kept apart.
      yield* services.set("google-cloud", member("google", "google-cloud"));
      for (const id of ["projects", "apis"]) {
        yield* services.set(id, member("google", id));
      }
      yield* removeAccountLive.handler({
        account: "main",
        service: "google-cloud",
      });
      assert.deepEqual(yield* onIn("google"), ["mail"]);
      assert.deepEqual(yield* accountsOf("google-cloud"), []);
      assert.equal(
        made.events.at(-1)?.message,
        "Google Cloud (main) was removed."
      );
      const refused = yield* removeAccountLive
        .handler({ account: "main", service: "google-cloud" })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "AccountNotFound");
      assert.deepEqual(yield* onIn("google"), ["mail"]);
    })
  );
});

test("a later page whose provider checks no PKCE is not added to a press that began with one that does", async () => {
  await world()(
    Effect.gen(function* unchecked() {
      yield* services.set(
        "sleep",
        member("google-health", "sleep", {
          auth: {
            ...provider.service.auth,
            checks_pkce: false,
            client: { type: "operator" },
            scopes: ["openid", "sleep.read"],
          },
        })
      );
      const { pages } = yield* press({
        service: "mail",
        services: ["mail", "sleep"],
      });
      assert.equal(pages.length, 1);
      assert.deepEqual(yield* accountsOf("google-health"), []);
    })
  );
});

test("workers updated in turn may ask differently for a while, at the same address with the same app", async () => {
  await world()(
    Effect.gen(function* inTurn() {
      const { auth } = provider.service;
      // The other member of its own suite would have to ask alike.
      yield* services.remove("apis");
      yield* registerServiceLive
        .handler(
          member("google-cloud", "projects", {
            auth: {
              ...auth,
              authorization_params: { prompt: "consent" },
              client: { type: "operator" },
              scopes: ["openid", "projects.read"],
            },
          })
        )
        .pipe(
          Effect.provideService(CurrentInvocation, {
            caller: {
              function: undefined,
              invocation: undefined,
              worker: "projects",
            },
            functionId: "connect::services::register",
            invocationId: "test",
            recognised: Effect.succeed("recognised" as const),
            within: undefined,
          })
        );
      yield* press({ service: "mail", services: ["mail", "projects"] });
      assert.deepEqual(yield* onIn("google-cloud"), ["projects"]);
    })
  );
});

const remove = (service: string, account: string) =>
  removeAccountLive.handler({ account, service });

for (const [steps, happens, expected] of [
  [
    "given with Rename in the first suite",
    Effect.gen(function* one() {
      yield* pressAs("u-ada", "main", ["projects"]);
      yield* rename("google", "main", "work");
      // There it is Ada's account that is meant, never a second one.
      const refused = yield* pressAs("u-bob", "work").pipe(Effect.flip);
      assert.ok(refused._tag === "SignInFailed");
      assert.equal(refused.kind, "wrong_person");
    }),
    ["google main u-ada", "google-cloud main u-ada"],
  ],
  [
    "given with Rename in one suite, asked for in another",
    Effect.gen(function* titled() {
      yield* pressAs("u-ada", "main");
      yield* rename("google", "main", "work");
      provider.person = { email: "bob@example.com", id: "u-bob" };
      yield* press({
        account: "work",
        service: "projects",
        services: ["projects"],
      });
      const refused = yield* rename("google-cloud", "work-2", "work").pipe(
        Effect.flip
      );
      assert.equal(refused._tag, "NameTaken");
    }),
    ["google main u-ada", "google-cloud work-2 u-bob"],
  ],
  [
    "removed from the first suite",
    Effect.gen(function* two() {
      yield* pressAs("u-ada", "main", ["projects"]);
      yield* remove("google", "main");
      yield* pressAs("u-bob", "main");
    }),
    ["google main-2 u-bob", "google-cloud main u-ada"],
  ],
  [
    "someone new in a suite kept apart, named by nobody",
    Effect.gen(function* three() {
      yield* pressAs("u-ada", "main");
      provider.person = { email: "bob@example.com", id: "u-bob" };
      yield* press({ service: "projects", services: ["projects"] });
    }),
    ["google main u-ada", "google-cloud main-2 u-bob"],
  ],
  [
    "renamed to it in a suite kept apart",
    Effect.gen(function* four() {
      yield* pressAs("u-ada", "main");
      yield* pressAs("u-bob", "bob", ["projects"]);
      const refused = yield* rename("google-cloud", "bob", "main").pipe(
        Effect.flip
      );
      assert.equal(refused._tag, "NameTaken");
    }),
    ["google bob u-bob", "google main u-ada", "google-cloud bob u-bob"],
  ],
  [
    "left only in a third suite",
    Effect.gen(function* five() {
      yield* pressAs("u-ada", "main", ["sleep"]);
      yield* remove("google", "main");
      yield* pressAs("u-bob", "main", ["projects"]);
    }),
    [
      "google main-2 u-bob",
      "google-cloud main-2 u-bob",
      "google-health main u-ada",
    ],
  ],
] as const) {
  test(`a name stays one person's: ${steps}`, async () => {
    await world()(
      Effect.gen(function* stays() {
        yield* happens;
        assert.deepEqual(yield* whose, expected);
      })
    );
  });
}
