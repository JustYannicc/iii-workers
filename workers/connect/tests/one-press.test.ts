// One press on Connections signs in to a provider and to what is kept apart from it (src/apart.ts):
// each a grant of its own, asked for in turn. What came first is never undone by what comes after.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation } from "iii-effect";
import { afterEach, onTestFinished, test } from "vitest";

import {
  accountsOf,
  findAccount,
  onOf,
  publicAccount,
  services,
} from "../src/accounts.ts";
import { Attempts } from "../src/attempts.ts";
import type { OAuthService } from "../src/contracts.ts";
import {
  leaveOutServicesLive,
  listAccountsLive,
  removeAccountLive,
} from "../src/functions.ts";
import {
  addClientLive,
  removeClientLive,
} from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { missingFrom } from "../ui/src/choices.ts";
import { signInsOf } from "../ui/src/suites.ts";
import { makeWorld, open } from "./harness.ts";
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

test("a name connect gave by itself, taken on a later page, becomes another such name", async () => {
  await world()(
    Effect.gen(function* taken() {
      for (const [id, account] of [
        ["u-2", "main-2"],
        ["u-3", "main-2"],
      ] as const) {
        provider.person = { email: `${id}@example.com`, id };
        yield* press({
          account,
          service: "mail",
          services: ["mail", "projects"],
        });
        yield* removeAccountLive.handler({ account, service: "google" });
      }
      const names = (yield* accountsOf("google-cloud")).map(
        ({ account }) => account
      );
      assert.deepEqual(names.toSorted(), ["main", "main-2"]);
    })
  );
});

/** Presses for mail, and what else is named, as the person `id`. */
const pressAs = (id: string, account: string, also: readonly string[] = []) =>
  Effect.suspend(() => {
    provider.person = { email: `${id}@example.com`, id };
    return press({ account, service: "mail", services: ["mail", ...also] });
  });

test("a name taken on a later page never becomes another person's in the first suite", async () => {
  await world()(
    Effect.gen(function* taken() {
      yield* pressAs("u-ada", "main");
      yield* pressAs("u-bob", "main-2", ["projects"]);
      yield* removeAccountLive.handler({
        account: "main-2",
        service: "google",
      });
      yield* pressAs("u-cleo", "main-2", ["projects"]);
      const whose = (yield* accountsOf()).map(
        ({ account, identity, service }) =>
          `${service} ${account} ${identity.id}`
      );
      assert.deepEqual(whose.toSorted(), [
        "google main u-ada",
        "google main-2 u-cleo",
        "google-cloud main-2 u-bob",
        "google-cloud main-3 u-cleo",
      ]);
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
      const suite = yield* googleRow;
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
            within: undefined,
          })
        );
      yield* press({ service: "mail", services: ["mail", "projects"] });
      assert.deepEqual(yield* onIn("google-cloud"), ["projects"]);
    })
  );
});
