// The services of a suite one sign-in asks for are the person's choice: all of them at once, what
// they left out kept on the account, and what the provider did not grant said and kept apart.
import assert from "node:assert/strict";

import { Effect, Exit, Schema } from "effect";
import { call } from "iii-effect";
import { stateGet } from "iii-effect/state";
import { afterEach, onTestFinished, test } from "vitest";

import { findAccount, onOf, publicAccount, services } from "../src/accounts.ts";
import type { OAuthService } from "../src/contracts.ts";
import { leaveOutServicesLive, listAccountsLive } from "../src/functions.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { choiceAfter, sendsTo as sentTo } from "../src/service-choice.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { SignIns } from "../src/sign-in.ts";
import { AccountRecord as OldAccountRecord } from "./fixtures/stored-333cef97.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
afterEach(() => {
  provider.withhold = [];
});

const member = (
  id: string,
  name: string,
  more: Partial<OAuthService> = {}
): OAuthService => ({
  ...provider.service,
  auth: {
    ...provider.service.auth,
    client: { type: "operator" },
    scopes: [`${id}.read`],
  },
  id,
  name,
  suite: { id: "office", name: "Office" },
  ...more,
});
const mail = member("mail", "Mail", { about: "Read and send mail" });
const files = member("files", "Files", { known_limit: "It may be refused" });
const photos = member("photos", "Photos", {
  unticked_because: "It changes the account",
});
const admin = member("admin", "Admin", {
  limited_to: "Only for administrators",
});
const ALL = [mail, files, photos, admin];
const ids = ALL.map(({ id }) => id);

const world = () => {
  const { close, run } = open(makeWorld());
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
          client_id: "office",
          name: "Office",
          suite: "office",
        });
        return yield* what;
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
};

/** Where a service of a shared suite would send the token, outside the provider. */
const sendsTo = (service: OAuthService, shared = true) =>
  sentTo(service, shared);

/** What the checklist does: asks where it would go, confirms that, and the person consents. */
const signIn = (input: Parameters<typeof signInTabLive.handler>[0]) =>
  Effect.gen(function* signedIn() {
    const review = yield* signInTabLive.handler(input);
    assert.ok("confirm" in review);
    const started = yield* signInTabLive.handler({
      ...input,
      confirm: review.confirm,
    });
    assert.ok("url" in started);
    const asked = new URL(started.url).searchParams.get("scope")?.split(" ");
    const done = yield* (yield* SignIns).finish(provider.consent(started.url));
    return { ...done, asked, review };
  });

const account = (name = "main") =>
  findAccount("office", name).pipe(Effect.flatMap(publicAccount));

test("one sign-in asks for everything ticked, and what was left out stays the person's choice", async () => {
  await world()(
    Effect.gen(function* chosen() {
      const { asked, record, review, withheld } = yield* signIn({
        left_out: ["admin"],
        service: "mail",
        services: ["mail", "files", "photos"],
      });
      assert.deepEqual(asked, ["mail.read", "files.read", "photos.read"]);
      assert.deepEqual(review.services, ["Mail", "Files", "Photos"]);
      assert.deepEqual(Object.keys(onOf(record)), ["mail", "files", "photos"]);
      assert.deepEqual(withheld, []);
      const shown = yield* account();
      assert.deepEqual(shown.left_out, ["admin"]);
      assert.equal(shown.withheld, undefined);
      // The page reads the same from the list.
      const { accounts } = yield* listAccountsLive.handler({});
      assert.deepEqual(accounts[0]?.left_out, ["admin"]);
    })
  );
});

test("a confirmation is for the services it named: one more ticked needs a new one", async () => {
  await world()(
    Effect.gen(function* bound() {
      const review = yield* signInTabLive.handler({
        service: "mail",
        services: ["mail", "files"],
      });
      assert.ok("confirm" in review);
      const refused = yield* signInTabLive
        .handler({
          confirm: review.confirm,
          service: "mail",
          services: ["mail", "files", "admin"],
        })
        .pipe(Effect.flip);
      assert.equal(refused._tag, "SignInFailed");
    })
  );
});

test("a service the provider does not grant stays off and is said, and the rest connects", async () => {
  await world()(
    Effect.gen(function* partly() {
      provider.withhold = ["admin.read", "photos.read"];
      const { record } = yield* signIn({
        left_out: [],
        service: "mail",
        services: ids,
      });
      assert.deepEqual(Object.keys(onOf(record)), ["mail", "files"]);
      const partial = yield* account();
      assert.equal(partial.status, "connected");
      assert.deepEqual(partial.withheld, ["admin", "photos"]);
      assert.equal(partial.left_out, undefined);

      // Photos is granted the second time; Admin is taken out, which settles it.
      provider.withhold = [];
      const { asked } = yield* signIn({
        account: "main",
        left_out: ["admin"],
        service: "photos",
        services: ["photos"],
      });
      assert.deepEqual(asked?.toSorted(), [
        "files.read",
        "mail.read",
        "photos.read",
      ]);
      const after = yield* account();
      assert.deepEqual(after.services, ["files", "mail", "photos"]);
      assert.deepEqual(after.left_out, ["admin"]);
      assert.equal(after.withheld, undefined);
    })
  );
});

test("nothing granted connects nothing, and leaves an account as it was", async () => {
  await world()(
    Effect.gen(function* none() {
      yield* signIn({ service: "mail", services: ["mail"] });
      const before = yield* account();
      provider.withhold = ids.map((id) => `${id}.read`);
      const refused = yield* signIn({
        account: "main",
        service: "files",
        services: ["files", "photos"],
      }).pipe(Effect.flip);
      assert.equal(refused._tag, "SignInFailed");
      assert.deepEqual(yield* account(), before);
    })
  );
});

test("Reconnect asks for what is on alone and keeps what was left out", async () => {
  await world()(
    Effect.gen(function* renewed() {
      yield* signIn({
        left_out: ["admin", "photos"],
        service: "mail",
        services: ["mail", "files"],
      });
      const again = { account: "main", again: true, service: "mail" };
      const { asked } = yield* signIn(again);
      assert.deepEqual(asked?.toSorted(), ["files.read", "mail.read"]);
      assert.deepEqual((yield* account()).left_out, ["admin", "photos"]);

      // One taken away at the provider goes off, and the row can say so.
      provider.withhold = ["files.read"];
      yield* signIn(again);
      const less = yield* account();
      assert.deepEqual(less.services, ["mail"]);
      assert.deepEqual(less.withheld, ["files"]);
      assert.deepEqual(less.left_out, ["admin", "photos"]);

      // A renewal can still not be made to ask for more.
      const wider = yield* signInTabLive
        .handler({ ...again, services: ["mail", "photos"] })
        .pipe(Effect.flip);
      assert.equal(wider._tag, "SignInFailed");
    })
  );
});

test("a second account has a choice of its own", async () => {
  await world()(
    Effect.gen(function* two() {
      yield* signIn({ left_out: [], service: "mail", services: ids });
      provider.person = { email: "work@example.com", id: "u-2" };
      yield* signIn({
        account: "work",
        left_out: ["admin", "photos"],
        service: "mail",
        services: ["mail", "files"],
      });
      assert.equal((yield* account()).left_out, undefined);
      assert.deepEqual((yield* account("work")).left_out, ["admin", "photos"]);
    })
  );
});

test("what is left out can change without a sign-in, and turns nothing on or off", async () => {
  await world()(
    Effect.gen(function* leaving() {
      yield* signIn({ service: "mail", services: ["mail"] });
      const kept = yield* leaveOutServicesLive.handler({
        account: "main",
        // On already, and one this suite has never had.
        left_out: ["admin", "photos", "mail", "elsewhere"],
        service: "office",
      });
      assert.deepEqual(kept.services, ["mail"]);
      assert.deepEqual(kept.left_out, ["admin", "photos"]);
      const fewer = yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["admin"],
        service: "office",
      });
      assert.deepEqual(fewer.left_out, ["admin"]);
    })
  );
});

test("a service nobody registers any more is neither left out nor withheld", async () => {
  await world()(
    Effect.gen(function* gone() {
      provider.withhold = ["admin.read"];
      yield* signIn({
        left_out: ["photos"],
        service: "mail",
        services: ["mail", "admin"],
      });
      yield* services.remove("admin");
      yield* services.remove("photos");
      const shown = yield* account();
      assert.equal(shown.left_out, undefined);
      assert.equal(shown.withheld, undefined);

      // Choosing among what is there now does not undo a choice about what is not.
      yield* leaveOutServicesLive.handler({
        account: "main",
        left_out: ["files"],
        service: "office",
      });
      yield* signIn({
        account: "main",
        left_out: [],
        service: "files",
        services: ["files"],
      });
      yield* services.set("photos", photos);
      assert.deepEqual((yield* account()).left_out, ["photos"]);
    })
  );
});

test("the connect it may roll back to reads an account with everything on, and drops nothing it knows", async () => {
  await world()(
    Effect.gen(function* rolledBack() {
      provider.withhold = ["photos.read"];
      yield* signIn({
        left_out: ["admin"],
        service: "mail",
        services: ["mail", "files", "photos"],
      });
      const stored = yield* call(stateGet, {
        key: "office:main",
        scope: "connect.accounts",
      });
      const old = Schema.decodeUnknownSync(OldAccountRecord)(stored);
      assert.deepEqual(Object.keys(old.on ?? {}), ["mail", "files"]);
      assert.equal(old.status, "connected");
      assert.deepEqual(old.scopes.toSorted(), ["files.read", "mail.read"]);
    })
  );
});

test("the page is told what each service is for, who can use it, and where a token would leave the provider", async () => {
  await world()(
    Effect.gen(function* listed() {
      yield* services.set(
        "stray",
        member("stray", "Stray", { api: { base_url: "https://example.org" } })
      );
      const { services: all } = yield* listServicesLive.handler({});
      const row = (id: string) => all.find((each) => each.id === id);
      assert.equal(row("mail")?.about, "Read and send mail");
      assert.equal(row("admin")?.limited_to, "Only for administrators");
      assert.equal(row("files")?.known_limit, "It may be refused");
      assert.equal(row("photos")?.unticked_because, "It changes the account");
      assert.equal(row("mail")?.sends_to, undefined);
      assert.equal(row("stray")?.sends_to, "example.org");

      // Named like the suite and naming none itself, it is one of them all the same.
      const { suite: _suite, ...office } = member("office", "Office", {
        api: { base_url: "https://office.example.org" },
      });
      yield* services.set("office", office);
      const again = yield* listServicesLive.handler({});
      assert.equal(
        again.services.find(({ id }) => id === "office")?.sends_to,
        "office.example.org"
      );
    })
  );
});

test("a description's words are plain: no address and no markup", async () => {
  await world()(
    Effect.gen(function* words() {
      for (const about of [
        "See https://example.org",
        "Open example.org/login",
        "Sign in at evil.example",
        "<b>Mail</b>",
        "",
      ]) {
        const refused = yield* registerServiceLive
          .handler({ ...mail, about })
          .pipe(Effect.flip);
        assert.ok(refused._tag === "ServiceRejected");
        assert.equal(refused.said?.id, "services.words", about);
      }
    })
  );
});

/** A service of Google's, with its own addresses. */
const google = (more: Partial<OAuthService["api"]>): OAuthService => ({
  ...mail,
  api: { base_url: "https://gmail.googleapis.com", ...more },
  auth: {
    ...mail.auth,
    authorization_endpoint: "https://accounts.google.com/o/oauth2/v2/auth",
    issuer: "https://accounts.google.com",
    token_endpoint: "https://oauth2.googleapis.com/token",
  },
  identity: {
    id: "sub",
    name: "email",
    url: "https://openidconnect.googleapis.com/v1/userinfo",
  },
});

test("a token stays with the provider on its own domains only", () => {
  assert.equal(sendsTo(google({})), undefined);
  assert.equal(
    sendsTo(google({ media_origins: ["https://lh3.googleusercontent.com"] })),
    undefined
  );
  // Others can have names under the same domain, so only that exact host is Google's.
  assert.equal(
    sendsTo(google({ media_origins: ["https://x.googleusercontent.com"] })),
    "x.googleusercontent.com"
  );
  assert.equal(
    sendsTo(google({ base_url: "https://googleapis.com.example.org" })),
    "googleapis.com.example.org"
  );
  // A public suffix of two labels is nobody's domain.
  const cn = google({ base_url: "https://people.other.com.cn" });
  assert.equal(
    sendsTo({
      ...cn,
      auth: {
        ...cn.auth,
        authorization_endpoint: "https://accounts.zoho.com.cn/auth",
        issuer: "https://accounts.zoho.com.cn",
        token_endpoint: "https://accounts.zoho.com.cn/token",
      },
    }),
    "people.other.com.cn"
  );
});

test("the choice after a sign-in: on is in neither list, and asked for but off is withheld", () => {
  assert.deepEqual(
    choiceAfter(
      { left_out: ["a", "b"], withheld: ["c", "d"] },
      { asked: ["a", "c", "e"], on: ["a", "c"] }
    ),
    { left_out: ["b"], withheld: ["d", "e"] }
  );
  assert.deepEqual(
    choiceAfter({ withheld: ["c"] }, { asked: [], leftOut: ["c"], on: [] }),
    { left_out: ["c"] }
  );
});

test("Reconnect says nothing was withheld of a service it could not ask for", async () => {
  await world()(
    Effect.gen(function* unregistered() {
      yield* signIn({ service: "mail", services: ["mail", "files"] });
      yield* services.remove("files");
      const { asked } = yield* signIn({
        account: "main",
        again: true,
        service: "mail",
      });
      assert.deepEqual(asked, ["mail.read"]);
      yield* services.set("files", files);
      const back = yield* account();
      assert.deepEqual(back.services, ["mail"]);
      assert.equal(back.withheld, undefined);
    })
  );
});

test("the address that says who signed in counts as a place the token goes", () => {
  const at = "https://who.example.org/me";
  const identity = { id: "id", name: "email" };
  assert.equal(
    sendsTo({ ...mail, identity: { ...identity, url: at } }),
    "who.example.org"
  );
  assert.equal(
    sendsTo({
      ...mail,
      identity: {
        ...identity,
        confirm_url: at,
        from: "id_token",
        issuer: "example.org",
      },
    }),
    "who.example.org"
  );
  // On its own a service is nobody else's sign-in, so there is no provider to leave.
  const { suite: _suite, ...alone } = mail;
  assert.equal(sendsTo({ ...alone, api: { base_url: at } }, false), undefined);
  // One that others joined by its id is part of a suite all the same.
  assert.equal(
    sendsTo({ ...alone, api: { base_url: at } }, true),
    "who.example.org"
  );
  // Where each account has an address of its own, the example is what is judged.
  const sited: OAuthService = {
    ...mail,
    api: { base_url: "https://people.{site}" },
    auth: {
      ...mail.auth,
      authorization_endpoint: "https://accounts.{site}/auth",
      issuer: "https://accounts.{site}",
      token_endpoint: "https://accounts.{site}/token",
    },
    identity: { ...identity, url: "https://accounts.{site}/me" },
    site: { example: "zoho.eu", kind: "host", name: "Your data centre" },
  };
  assert.equal(sendsTo(sited), undefined);
});
