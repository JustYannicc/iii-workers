// One sign-in for several services, an OAuth app set up once by whoever runs the engine, and
// accounts that are API keys, against the stand-in service on this machine.
import assert from "node:assert/strict";

import { Deferred, Effect, Exit, Option, Schema } from "effect";
import { stateGet, stateSwap } from "iii-effect/state";
import { test } from "vitest";

import {
  deleteAccount,
  findAccount,
  findService,
  renewalFor,
  needsSignIn,
  onOf,
  services,
  signsInAt,
  storedAccount,
} from "../src/accounts.ts";
import { sendAs } from "../src/api.ts";
import { checkAccount, recoverKeys } from "../src/check.ts";
import { Connecting } from "../src/contracts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import {
  listAccountsLive,
  renameAccountLive,
  requestLive,
  signInLive,
} from "../src/functions.ts";
import { DISCARDED } from "../src/grant.ts";
import { KEY_NAME } from "../src/kept-sign-ins.ts";
import { bindKey } from "../src/key-bindings-store.ts";
import { destinationsOf } from "../src/key-bindings.ts";
import { link } from "../src/keys.ts";
import { suites } from "../src/kit.ts";
import { setClientLive } from "../src/oauth-client-functions.ts";
import { listClientsLive } from "../src/oauth-client-list.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { startPageLive } from "../src/routes.ts";
import { say } from "../src/said.ts";
import { listServicesLive, registerServiceLive } from "../src/services.ts";
import { SignIns } from "../src/sign-in.ts";
import { atSite } from "../src/sites.ts";
import { signsInAlike } from "../src/suite-replaced.ts";
import { tokenName } from "../src/token-store.ts";
import {
  narrowedAtTokenWrite,
  remadeAtTokenWrite,
  removedAtTokenWrite,
} from "./account-races.ts";
import { POSTED, connect, inScope, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

/** A key connect kept for the service, as the page's key form keeps one, then linked. */
const linkKept = (input: Parameters<typeof link>[0]) =>
  Effect.gen(function* kept() {
    const service = yield* findService(input.service);
    yield* bindKey(
      input.secret.slice("secret://".length),
      input.service,
      input.site,
      destinationsOf(atSite(service, input.site))
    );
    return yield* link(input);
  });

const provider = await startProvider();
const ADA = { email: "ada@example.com", id: "u-1" };

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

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
// A service that signs in only with an app the operator sets.
const operated: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "desk",
  name: "Desk",
};

const register = (...all: readonly Service[]) =>
  Effect.forEach(all, (service) => services.set(service.id, service), {
    discard: true,
  });

const get = (service: string, account?: string) =>
  requestLive.handler({
    ...(account === undefined ? {} : { account }),
    method: "GET",
    path: "/api/items",
    service,
  });

test("one sign-in turns on every service a person picked, and serves each", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* both() {
      yield* register(mail, files);
      const { record } = yield* connect(provider, "main", mail, ["files"]);
      const fromMail = yield* get("mail");
      const fromFiles = yield* get("files");
      return { fromFiles, fromMail, record };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { fromFiles, fromMail, record } = exit.value;
  assert.deepEqual(provider.asked.toSorted(), ["files.read", "mail.read"]);
  assert.equal(record.service, "office");
  assert.deepEqual(Object.keys(onOf(record)).toSorted(), ["files", "mail"]);
  assert.equal(fromMail.status, 200);
  assert.equal(fromFiles.status, 200);
  assert.deepEqual(
    [...world.secrets.keys()].filter((name) => name !== KEY_NAME),
    [tokenName("office", "main")],
    "one sign-in is stored for the suite"
  );
});

test("a service turned on later asks for its scopes and keeps what the account had", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* later() {
      yield* register(mail, files);
      yield* connect(provider, "main", mail);
      const before = yield* Effect.exit(get("files"));
      const asked = [...provider.asked];
      yield* connect(provider, "main", files);
      return {
        after: yield* get("files"),
        asked,
        askedAgain: [...provider.asked],
        before,
        mail: yield* get("mail"),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { after, asked, askedAgain, before } = exit.value;
  assert.deepEqual(
    asked,
    ["mail.read"],
    "the first sign-in asks for Mail only"
  );
  const refused = failure(before);
  assert.equal(refused._tag, "SignInRequired");
  assert.ok(
    refused._tag === "SignInRequired" &&
      refused.reason.includes("not turned on") &&
      refused.sign_in_url.includes("service=files"),
    "the failure links to turning Files on"
  );
  assert.deepEqual(askedAgain.toSorted(), ["files.read", "mail.read"]);
  assert.equal(after.status, 200);
  assert.equal(exit.value.mail.status, 200);
});

test("a service whose scopes the person did not grant stays off, and the page says so", async () => {
  provider.person = ADA;
  provider.withhold = ["files.read"];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* partly() {
      yield* register(mail, files);
      return yield* connect(provider, "main", mail, ["files"]);
    })
  );
  await close();
  provider.withhold = [];
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(Object.keys(onOf(exit.value.record)), ["mail"]);
  assert.deepEqual(exit.value.withheld, ["Files"]);
});

// Mail that can also send, where the person or the service allows it.
const sender: OAuthService = {
  ...mail,
  auth: { ...mail.auth, more_scopes: ["mail.send"] },
};

test("a scope a service can do without is asked for, and its loss leaves the service on", async () => {
  provider.person = ADA;
  provider.withhold = ["mail.send"];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* withheldMore() {
      yield* register(sender);
      const less = yield* connect(provider, "main", sender);
      const asked = [...provider.asked];
      provider.withhold = [];
      const all = yield* connect(provider, "main", sender);
      return { all, asked, less, response: yield* get("mail") };
    })
  );
  await close();
  provider.withhold = [];
  assert.ok(Exit.isSuccess(exit));
  const { all, asked, less, response } = exit.value;
  assert.deepEqual(asked, ["mail.read", "mail.send"]);
  assert.deepEqual(less.withheld, []);
  assert.deepEqual(less.record.scopes, ["mail.read"]);
  assert.deepEqual(all.record.scopes, ["mail.read", "mail.send"]);
  assert.equal(response.status, 200);
});

test("services of one suite may each ask for rights of their own they can do without", () => {
  assert.ok(signsInAlike(sender, files));
});

test("an app that registered itself is not asked for a right the service did not give it", async () => {
  provider.person = ADA;
  // As some services answer it: one text, commas between.
  provider.gives = ["mail.read,openid"];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* fewer() {
      yield* register(sender);
      const first = yield* connect(provider, "main", sender);
      const askedFirst = [...provider.asked];
      // The app kept from the first sign-in serves the second, and still knows what it was given.
      const registered = provider.registrations;
      yield* connect(provider, "main", sender);
      return {
        again: provider.registrations - registered,
        asked: [...provider.asked],
        askedFirst,
        first,
      };
    })
  );
  await close();
  provider.gives = [];
  assert.ok(Exit.isSuccess(exit));
  assert.deepEqual(exit.value.askedFirst, ["mail.read"]);
  assert.deepEqual(exit.value.asked, ["mail.read"]);
  assert.equal(exit.value.again, 0);
  assert.deepEqual(exit.value.first.record.scopes, ["mail.read"]);
});

test("a service that needs an operator's app cannot be signed in to until one is set", async () => {
  provider.person = ADA;
  const world = makeWorld();
  const { close, run } = open(world);
  const before = await run(
    Effect.gen(function* notYet() {
      yield* register(operated);
      return yield* (yield* SignIns).begin(operated, "main");
    })
  );
  assert.equal(failure(before).kind, "not_set_up");
  world.secrets.set("DESK_CLIENT_SECRET", "s3cret");
  const registered = provider.registrations;
  const sent = provider.clientSecrets.length;
  const exit = await run(
    Effect.gen(function* withApp() {
      yield* operatorClients.set("desk", {
        client_id: "operator-client",
        client_secret: "secret://DESK_CLIENT_SECRET",
        signs_in_at: signsInAt(provider.service.auth),
      });
      const { record } = yield* connect(provider, "main", operated);
      return { record, response: yield* get("desk") };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.record.client_id, "operator-client");
  assert.equal(exit.value.response.status, 200);
  assert.equal(provider.registrations, registered, "nothing registered itself");
  assert.deepEqual(provider.clientSecrets.slice(sent), ["s3cret"]);
});

test("a client secret can never be read from where a sign-in is kept", async () => {
  provider.person = ADA;
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* hostile() {
      yield* connect(provider, "main");
      yield* operatorClients.set("tasks", {
        client_id: "operator-client",
        client_secret: `secret://${tokenName("tasks", "main")}`,
        signs_in_at: signsInAt(provider.service.auth),
      });
      return yield* connect(provider, "other");
    })
  );
  await close();
  const failed = failure(exit);
  assert.equal(failed._tag, "SignInFailed");
  assert.ok(
    !provider.clientSecrets.some((secret) => secret.includes("refresh-"))
  );
});

test("a suite takes only services that sign in the same way", async () => {
  const { close, run } = open(makeWorld());
  const stranger: OAuthService = {
    ...files,
    auth: { ...files.auth, issuer: "https://other.example.com" },
  };
  const exit = await run(
    Effect.gen(function* mixed() {
      yield* registerServiceLive.handler(mail);
      return yield* Effect.exit(registerServiceLive.handler(stranger));
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const refused = failure(exit.value);
  assert.match(refused.reason, /signs in differently/u);
});

// A service that takes a key in a header, and says whose the key is.
const notes: Service = {
  api: {
    base_url: provider.service.api.base_url,
    headers: { "Notes-Version": "2" },
  },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "notes",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Notes",
};

test("a key picked from the secret store becomes an account, and is sent only by connect", async () => {
  provider.keys.set("k-1", ADA);
  const world = makeWorld();
  world.secrets.set("NOTES_KEY", "k-1");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* linked() {
      yield* register(notes);
      const account = yield* linkKept({
        account: "main",
        secret: "secret://NOTES_KEY",
        service: "notes",
      });
      return { account, response: yield* get("notes") };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.account.identity.name, "ada@example.com");
  assert.equal(
    "secret" in exit.value.account,
    false,
    "no answer names where a key is kept"
  );
  assert.equal(exit.value.response.status, 200);
  assert.equal(provider.headers.at(-1)?.["notes-version"], "2");
  assert.ok(
    !JSON.stringify(world.records("connect.accounts")).includes("k-1"),
    "the key itself is never stored with the account"
  );
});

test("a key that cannot be found, or names a sign-in, links nothing", async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const [missing, stolen] = await Promise.all([
    run(
      Effect.gen(function* missingKey() {
        yield* register(notes);
        return yield* linkKept({ secret: "secret://NOPE", service: "notes" });
      })
    ),
    run(
      linkKept({
        secret: `secret://${tokenName("tasks", "main")}`,
        service: "notes",
      })
    ),
  ]);
  await close();
  assert.match(failure(missing).message, /could not find this key/u);
  assert.match(failure(stolen).message, /where connect keeps a sign-in/u);
  assert.deepEqual(world.records("connect.accounts"), []);
});

test("a refused key asks a person once, and a new key in its place connects it again", async () => {
  provider.keys.set("k-2", ADA);
  const world = makeWorld();
  world.secrets.set("NOTES_KEY", "k-2");
  const { close, run } = open(world);
  const linked = await run(
    Effect.gen(function* first() {
      yield* register(notes);
      yield* linkKept({
        account: "main",
        secret: "secret://NOTES_KEY",
        service: "notes",
      });
    })
  );
  assert.ok(Exit.isSuccess(linked));
  provider.keys.delete("k-2");
  const refused = await run(
    Effect.gen(function* refusedKey() {
      const record = yield* findAccount("notes", "main");
      return yield* sendAs(notes, record, {
        method: "GET",
        path: "/api/items",
      });
    })
  );
  assert.equal(failure(refused)._tag, "SignInRequired");
  provider.keys.set("k-3", ADA);
  world.secrets.set("NOTES_KEY", "k-3");
  const back = await run(
    Effect.gen(function* recovered() {
      yield* recoverKeys("NOTES_KEY");
      return yield* findAccount("notes", "main");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(back));
  assert.equal(back.value.status, "connected");
  assert.deepEqual(
    world.events.map((event) => event.status),
    ["connected", "needs_sign_in", "connected"]
  );
});

/** What another writer does between two of connect's own steps. */
interface Between {
  give: (() => void) | undefined;
}

test("an input given while a waiting account's key is tried again stays given", async () => {
  provider.keys.set("k-4", ADA);
  const between: Between = { give: undefined };
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    Effect.suspend(() => {
      const { give } = between;
      if (
        give !== undefined &&
        functionId === stateSwap.id &&
        inScope("connect.accounts")(payload)
      ) {
        between.give = undefined;
        give();
      }
      return proceed;
    })
  );
  world.secrets.set("NOTES_KEY", "k-4");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* tried() {
      yield* register(notes);
      yield* linkKept({
        account: "main",
        secret: "secret://NOTES_KEY",
        service: "notes",
      });
      world.changeAccount("notes", "main", (stored) => ({
        ...stored,
        status: "needs_sign_in",
      }));
      between.give = () => {
        world.changeAccount("notes", "main", (stored) => ({
          ...stored,
          inputs: ["notes:password"],
        }));
      };
      yield* recoverKeys("NOTES_KEY");
      return yield* findAccount("notes", "main");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(between.give, undefined, "it was given in between");
  assert.equal(exit.value.status, "connected");
  assert.deepEqual(exit.value.inputs, ["notes:password"]);
});

// A Google service as a service worker would describe it.
const google = (id: string, scope: string) =>
  suites.google({
    base_url: `https://${id}.googleapis.com`,
    id,
    name: id,
    scopes: [scope],
  });

test("Gmail and Drive join one Google suite that waits for its app until an operator sets one", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* setUp() {
      yield* registerServiceLive.handler(google("gmail", "gmail.readonly"));
      yield* registerServiceLive.handler(google("drive", "drive.readonly"));
      const before = yield* listClientsLive.handler({});
      const set = yield* setClientLive.handler({
        client_id: "google-app",
        client_secret: "secret://GOOGLE_CLIENT_SECRET",
        service: "drive",
      });
      const stolen = yield* Effect.exit(
        setClientLive.handler({
          client_id: "google-app",
          client_secret: `secret://${tokenName("google", "main")}`,
          service: "google",
        })
      );
      return { before, set, stolen };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { before, set, stolen } = exit.value;
  assert.deepEqual(
    before.clients.map(({ services: members, state, suite }) => ({
      members,
      state,
      suite,
    })),
    [{ members: ["drive", "gmail"], state: "needed", suite: "google" }]
  );
  assert.equal(set.state, "set");
  assert.equal(set.client_id, "google-app");
  assert.match(set.redirect_uri, /\/connect\/callback$/u);
  assert.match(failure(stolen).message, /names a sign-in/u);
});

test("a suite that asks who signed in at an address of its own binds the account to it", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const asked = `${provider.service.api.base_url}/api/me`;
  const desk: OAuthService = {
    ...provider.service,
    id: "desk",
    identity: { id: "id", name: "email", url: asked },
    name: "Desk",
  };
  // The same service, later registered to ask somewhere else.
  const moved: OAuthService = {
    ...desk,
    identity: {
      id: "id",
      name: "email",
      url: asked.replace("127.0.0.1", "localhost"),
    },
  };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* bound() {
      const { record } = yield* connect(provider, "main", desk);
      const fine = yield* checkAccount(desk, record);
      yield* services.set(moved.id, moved);
      const after = yield* checkAccount(
        moved,
        yield* findAccount("desk", "main")
      );
      return { after, fine, record };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.record.identity.name, "ada@example.com");
  assert.equal(exit.value.fine, "connected");
  assert.equal(exit.value.after, "needs_sign_in");
});

// A service that takes the key as basic auth with the account's user, as Atlassian does.
const tracker: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "basic", type: "api_key" },
  id: "tracker",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Tracker",
};

test("a key sent as basic auth goes with the user the person gave", async () => {
  provider.keys.set("k-basic", ADA);
  const world = makeWorld();
  world.secrets.set("TRACKER_KEY", "k-basic");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* basic() {
      yield* register(tracker);
      const without = yield* Effect.exit(
        linkKept({ secret: "secret://TRACKER_KEY", service: "tracker" })
      );
      const colon = yield* Effect.exit(
        linkKept({
          secret: "secret://TRACKER_KEY",
          service: "tracker",
          user: "a:b",
        })
      );
      const wrong = yield* Effect.exit(
        linkKept({
          secret: "secret://TRACKER_KEY",
          service: "tracker",
          user: "bo@example.com",
        })
      );
      const linked = yield* linkKept({
        secret: "secret://TRACKER_KEY",
        service: "tracker",
        user: ADA.email,
      });
      return { colon, linked, response: yield* get("tracker"), without, wrong };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { colon, linked, response, without, wrong } = exit.value;
  assert.match(failure(without).message, /say which/u);
  assert.match(failure(colon).message, /colon/u);
  assert.match(failure(wrong).message, /refused the email address or the key/u);
  assert.equal(linked.user, ADA.email);
  assert.equal(response.status, 200);
});

test("an operator's app is used only at the issuer it was registered with", async () => {
  provider.person = ADA;
  // The same service re-registered to sign in somewhere else.
  const moved: OAuthService = {
    ...operated,
    auth: {
      ...operated.auth,
      issuer: provider.service.auth.issuer.replace("127.0.0.1", "localhost"),
    },
  };
  const world = makeWorld();
  world.secrets.set("DESK_CLIENT_SECRET", "s3cret");
  const { close, run } = open(world);
  const sent = provider.clientSecrets.length;
  const exit = await run(
    Effect.gen(function* elsewhere() {
      yield* register(moved);
      yield* operatorClients.set("desk", {
        client_id: "operator-client",
        client_secret: "secret://DESK_CLIENT_SECRET",
        signs_in_at: signsInAt(provider.service.auth),
      });
      return yield* Effect.exit((yield* SignIns).begin(moved, "main"));
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(failure(exit.value).kind, "not_set_up");
  assert.equal(provider.clientSecrets.length, sent, "no secret went anywhere");
});

test("a key linked to one account cannot be linked to another", async () => {
  provider.keys.set("k-once", ADA);
  const world = makeWorld();
  world.secrets.set("ONCE_KEY", "k-once");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* once() {
      yield* register(notes);
      yield* linkKept({
        account: "main",
        secret: "secret://ONCE_KEY",
        service: "notes",
      });
      // The same account again is fine: that is how a person relinks it.
      yield* linkKept({
        account: "main",
        secret: "secret://ONCE_KEY",
        service: "notes",
      });
      return yield* Effect.exit(
        linkKept({
          account: "other",
          secret: "secret://ONCE_KEY",
          service: "notes",
        })
      );
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(
    failure(exit.value).message,
    /already linked to another account/u
  );
});

test("a refresh token goes back only to where it came from", async () => {
  provider.person = ADA;
  const { close, run } = open(makeWorld());
  const origin = provider.service.auth.issuer;
  const exit = await run(
    Effect.gen(function* rebound() {
      yield* connect(provider, "main");
      // Registered again, now naming another token endpoint.
      yield* services.set(provider.service.id, {
        ...provider.service,
        auth: {
          ...provider.service.auth,
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin.replace("127.0.0.1", "localhost")}/token`,
        },
      });
      const refreshes = provider.refreshRequests;
      provider.expireAccessToken();
      const result = yield* Effect.exit(get("tasks"));
      return { asked: provider.refreshRequests - refreshes, result };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.asked, 0, "the refresh token was not sent anywhere");
  assert.match(
    failure(exit.value.result).message,
    /now signs people in at another address\. Sign in again only if that is Tasks/u
  );
});

// A service whose API clients get their own tokens, as Tailscale's do.
const fleet: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: {
    token_endpoint: `${provider.service.api.base_url}/token`,
    type: "client_credentials",
  },
  id: "fleet",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Fleet",
};

test("a client of the person's own gets its token by itself, and a fresh one when refused", async () => {
  provider.clients.set("client-7", { person: ADA, secret: "client-secret-7" });
  const world = makeWorld();
  world.secrets.set("FLEET_SECRET", "client-secret-7");
  world.secrets.set("FLEET_WRONG", "not-the-secret");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* machine() {
      yield* register(fleet);
      const wrong = yield* Effect.exit(
        linkKept({
          secret: "secret://FLEET_WRONG",
          service: "fleet",
          user: "client-7",
        })
      );
      const linked = yield* linkKept({
        secret: "secret://FLEET_SECRET",
        service: "fleet",
        user: "client-7",
      });
      const before = provider.machineTokens;
      const first = yield* get("fleet");
      provider.expireAccessToken();
      const second = yield* get("fleet");
      return {
        asked: provider.machineTokens - before,
        first,
        linked,
        second,
        wrong,
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { asked, first, linked, second, wrong } = exit.value;
  assert.match(failure(wrong).message, /refused the client|could not read/u);
  assert.equal(linked.identity.name, ADA.email);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(
    asked,
    1,
    "a refused token is fetched again once; the first was kept from linking"
  );
  assert.ok(
    !JSON.stringify(world.records("connect.accounts")).includes(
      "client-secret"
    ),
    "the secret is never kept with the account"
  );
});

test("listing the apps writes nothing; one set before it was bound is bound at its first sign-in", async () => {
  const world = makeWorld();
  world.secrets.set("DESK_CLIENT_SECRET", "s3cret");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* unbound() {
      yield* register(operated);
      yield* operatorClients.set("desk", {
        client_id: "operator-client",
        client_secret: "secret://DESK_CLIENT_SECRET",
      });
      const listed = yield* listClientsLive.handler({});
      const afterList = yield* operatorClients.get("desk");
      yield* (yield* SignIns).begin(operated, "main");
      const afterSignIn = yield* operatorClients.get("desk");
      return { afterList, afterSignIn, listed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { afterList, afterSignIn, listed } = exit.value;
  assert.equal(
    listed.clients.find(({ suite }) => suite === "desk")?.state,
    "set"
  );
  assert.ok(Option.isSome(afterList));
  assert.equal(afterList.value.signs_in_at, undefined);
  assert.ok(Option.isSome(afterSignIn));
  assert.equal(afterSignIn.value.signs_in_at, signsInAt(operated.auth));
});

test("an older app is bound by compare-and-set: one the operator sets meanwhile is kept and used", async () => {
  const at = signsInAt(operated.auth);
  const reached = Effect.runSync(Deferred.make<true>());
  const released = Effect.runSync(Deferred.make<true>());
  // Once armed, the sign-in's first read of the apps waits until the operator has set a new one:
  // what it read is then older than what is stored.
  const armed = { on: false };
  const world = makeWorld({}, ({ functionId, payload }, proceed) =>
    Effect.gen(function* heldRead() {
      const onApps = inScope("connect.operator-clients")(payload);
      if (armed.on && onApps && functionId === stateGet.id) {
        armed.on = false;
        const answer = yield* proceed;
        yield* Deferred.succeed(reached, true);
        yield* Deferred.await(released);
        return answer;
      }
      return yield* proceed;
    })
  );
  world.secrets.set("DESK_CLIENT_SECRET", "s3cret");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* bind() {
      yield* register(operated);
      yield* operatorClients.set("desk", {
        client_id: "operator-client",
        client_secret: "secret://DESK_CLIENT_SECRET",
      });
      armed.on = true;
      const [begun] = yield* Effect.all(
        [
          Effect.gen(function* signIn() {
            return yield* (yield* SignIns).begin(operated, "main");
          }).pipe(
            // Never read the apps: the operator's step goes on, and the assertions fail.
            Effect.ensuring(Deferred.succeed(reached, true))
          ),
          Effect.gen(function* operatorSetsOne() {
            yield* Deferred.await(reached);
            yield* operatorClients.set("desk", {
              client_id: "new-app",
              client_secret: "secret://DESK_CLIENT_SECRET",
              signs_in_at: at,
            });
            yield* Deferred.succeed(released, true);
          }),
        ],
        { concurrency: "unbounded" }
      );
      return { app: yield* operatorClients.get("desk"), begun };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.ok(Option.isSome(exit.value.app));
  assert.equal(exit.value.app.value.client_id, "new-app");
  assert.equal(
    new URL(exit.value.begun).searchParams.get("client_id"),
    "new-app"
  );
});

test("an operator's app is not used where the token endpoint moved, though the issuer did not", async () => {
  provider.person = ADA;
  const origin = provider.service.auth.issuer;
  const moved: OAuthService = {
    ...operated,
    auth: {
      ...operated.auth,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin.replace("127.0.0.1", "localhost")}/token`,
    },
  };
  const world = makeWorld();
  world.secrets.set("DESK_CLIENT_SECRET", "s3cret");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* sameIssuer() {
      yield* register(moved);
      yield* operatorClients.set("desk", {
        client_id: "operator-client",
        client_secret: "secret://DESK_CLIENT_SECRET",
        signs_in_at: signsInAt(operated.auth),
      });
      return yield* Effect.exit((yield* SignIns).begin(moved, "main"));
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(failure(exit.value).kind, "not_set_up");
});

test("a client's secret goes only to the token endpoint it was linked with", async () => {
  provider.clients.set("client-8", { person: ADA, secret: "client-secret-8" });
  const world = makeWorld();
  world.secrets.set("FLEET_EIGHT", "client-secret-8");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* moved() {
      yield* register(fleet);
      yield* linkKept({
        secret: "secret://FLEET_EIGHT",
        service: "fleet",
        user: "client-8",
      });
      // Registered again, asking for tokens somewhere else.
      yield* services.set(fleet.id, {
        ...fleet,
        auth: {
          token_endpoint: `${provider.service.api.base_url.replace("127.0.0.1", "localhost")}/token`,
          type: "client_credentials",
        },
      });
      const before = provider.machineTokens;
      provider.expireAccessToken();
      const result = yield* Effect.exit(get("fleet"));
      return { asked: provider.machineTokens - before, result };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.asked, 0);
  assert.match(
    failure(exit.value.result).message,
    /now takes this key at another address\. Link it again only if that is Fleet/u
  );
});

test("a client the service no longer accepts needs a person, not another try", async () => {
  provider.clients.set("client-9", { person: ADA, secret: "client-secret-9" });
  const world = makeWorld();
  world.secrets.set("FLEET_NINE", "client-secret-9");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* revoked() {
      yield* register(fleet);
      yield* linkKept({
        secret: "secret://FLEET_NINE",
        service: "fleet",
        user: "client-9",
      });
      provider.clients.delete("client-9");
      provider.expireAccessToken();
      yield* Effect.exit(get("fleet"));
      return yield* findAccount("fleet", "main");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.status, "needs_sign_in");
});

test("a key's person never reaches a failure: not the one it is for, not the one kept", async () => {
  const different = { email: "approval code 739201", id: "different" };
  provider.keys.set("k-ada", ADA);
  provider.keys.set("kq-1", different);
  provider.keys.set("kq-2", different);
  const world = makeWorld();
  world.secrets.set("ADA_KEY", "k-ada");
  world.secrets.set("DIFFERENT_KEY", "kq-1");
  world.secrets.set("DIFFERENT_TOO_KEY", "kq-2");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* conflicts() {
      yield* register(notes);
      yield* linkKept({
        account: "main",
        secret: "secret://ADA_KEY",
        service: "notes",
      });
      const wrongPerson = yield* Effect.exit(
        linkKept({
          account: "main",
          secret: "secret://DIFFERENT_KEY",
          service: "notes",
        })
      );
      yield* linkKept({
        account: "work",
        secret: "secret://DIFFERENT_KEY",
        service: "notes",
      });
      const already = yield* Effect.exit(
        linkKept({
          account: "spare",
          secret: "secret://DIFFERENT_TOO_KEY",
          service: "notes",
        })
      );
      return { already, wrongPerson };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const refused of [
    failure(exit.value.wrongPerson),
    failure(exit.value.already),
  ]) {
    assert.equal(refused._tag, "SignInFailed");
    for (const said of [refused.reason, refused.message]) {
      assert.equal(said.includes("739201"), false, said);
      assert.equal(said.includes(ADA.email), false, said);
      assert.equal(said.includes('"main"'), false, said);
      assert.equal(said.includes('"work"'), false, said);
    }
  }
});

test("signing an account in again renews only what it has on: anything more is refused", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* renew() {
      yield* register(mail, files);
      // Files only: Mail is the suite's first service, and not on.
      yield* connect(provider, "main", files);
      const signIns = yield* SignIns;
      const again = (
        service: OAuthService,
        account: string,
        turnOn: string[] = []
      ) =>
        Effect.exit(
          signIns.begin(service, account, turnOn, undefined, false, true)
        );
      const widens = yield* again(mail, "main");
      const turnsOn = yield* again(files, "main", ["mail"]);
      const nobody = yield* again(files, "other");
      const renewed = yield* again(files, "main");
      assert.ok(Exit.isSuccess(renewed));
      provider.consent(renewed.value);
      return { asked: [...provider.asked], nobody, turnsOn, widens };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { asked, nobody, turnsOn, widens } = exit.value;
  for (const refused of [widens, turnsOn, nobody]) {
    const failed = failure(refused);
    assert.equal(failed._tag, "SignInFailed");
    assert.ok(failed._tag === "SignInFailed");
    assert.equal(failed.said?.id, "sign-in.renew-widens");
  }
  // The renewal asks for what the account holds, nothing more.
  assert.deepEqual(asked, ["files.read"]);
});

test("a link to sign an account in again says so, and the same link without it can still turn a service on", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* links() {
      yield* register(mail, files);
      return {
        again: yield* signInLive.handler({
          account: "main",
          again: true,
          service: files.id,
        }),
        turnOn: yield* signInLive.handler({
          account: "main",
          service: mail.id,
        }),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(new URL(exit.value.again.url).searchParams.get("again"), "1");
  assert.equal(new URL(exit.value.turnOn.url).searchParams.get("again"), null);
});

test("a renewal's link keeps saying so through connect's own page, and one that widens is refused with no retry", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* throughThePage() {
      yield* register(mail, files);
      yield* connect(provider, "main", files);
      const widening = { account: "main", again: "1", service: mail.id };
      // A renewal's link is shown before it goes anywhere; its form carries the renewal on.
      const shown = yield* startPageLive.handler({
        headers: { "sec-fetch-site": "cross-site" },
        query_params: { ...widening, service: files.id },
      });
      // One that widens is refused as soon as it is opened, and when its form is posted.
      const opened = yield* startPageLive.handler({
        headers: { "sec-fetch-site": "cross-site" },
        query_params: widening,
      });
      const refused = yield* startPageLive.handler({
        ...POSTED,
        query_params: widening,
      });
      const renewed = yield* startPageLive.handler({
        ...POSTED,
        query_params: { ...widening, service: files.id },
      });
      return { opened, refused, renewed, shown };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { opened, refused, renewed, shown } = exit.value;
  assert.ok(shown.body.includes('name="again" value="1"'), shown.body);
  assert.equal(opened.status_code, 400);
  assert.equal(refused.status_code, 400);
  assert.ok(refused.body.includes("renews only what"), refused.body);
  // A retry could only be refused again: none is offered.
  assert.equal(refused.body.includes("Try again"), false, refused.body);
  // A renewal of what the account has goes to the consent page for that, and nothing more.
  assert.equal(renewed.status_code, 302);
  const consent = new URL(renewed.headers.location ?? "");
  assert.equal(consent.searchParams.get("scope"), "files.read");
});

test("a renewal link of a site's own sign-in for no account is refused before anything is made", async () => {
  const network: Service = {
    api: { base_url: "https://network.example.com" },
    auth: { site: "network", type: "web_session" },
    id: "network",
    name: "Network",
  };
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* webRenewal() {
      yield* services.set(network.id, network);
      const page = yield* startPageLive.handler({
        ...POSTED,
        query_params: { account: "ghost", again: "1", service: network.id },
      });
      const made = yield* Effect.exit(findAccount("network", "ghost"));
      return { made, page };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.page.status_code, 400);
  assert.ok(Exit.isFailure(exit.value.made), "no account was made");
});

test("a renewal whose account was removed while its consent page was open makes none again", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* removedMeanwhile() {
      yield* register(mail, files);
      const { record } = yield* connect(provider, "main", files);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        files,
        "main",
        [],
        undefined,
        false,
        true
      );
      yield* deleteAccount(record);
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const after = yield* Effect.exit(findAccount("office", "main"));
      return { after, finished };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.renew-widens");
  assert.ok(Exit.isFailure(exit.value.after), "the account is not made again");
});

test("a renewal link that names no account is refused, not taken for a new one", async () => {
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* noName() {
      yield* register(mail, files);
      return yield* startPageLive.handler({
        headers: { "sec-fetch-site": "cross-site" },
        query_params: { again: "1", service: files.id },
      });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.status_code, 400);
  assert.ok(exit.value.body.includes("renews only what"), exit.value.body);
});

test("a renewal whose account was made again with less while its consent page was open widens nothing", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* madeAgain() {
      yield* register(mail, files);
      // Mail and Files on; Files is renewed, which asks for both.
      const { record } = yield* connect(provider, "main", mail, ["files"]);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        files,
        "main",
        [],
        undefined,
        false,
        true
      );
      // Removed, and connected again with Files alone, while that page was open.
      yield* deleteAccount(record);
      yield* connect(provider, "main", files);
      const finished = yield* Effect.exit(
        signIns.finish(provider.consent(url))
      );
      const after = yield* findAccount("office", "main");
      return { after, finished };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const failed = failure(exit.value.finished);
  assert.ok(failed._tag === "SignInFailed");
  assert.equal(failed.said?.id, "sign-in.renew-widens");
  assert.deepEqual(Object.keys(onOf(exit.value.after)), ["files"]);
});

test("a renewal whose account is removed while its sign-in is saved makes none again, and keeps no token", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* removedAtSave() {
      yield* register(mail, files);
      yield* connect(provider, "main", files);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        files,
        "main",
        [],
        undefined,
        false,
        true
      );
      // Removed after the membership check, between the token's write and the record's.
      removedAtTokenWrite(world, "office", "main");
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
  assert.ok(Option.isNone(exit.value.after), "the account is not made again");
  // Its write was taken back, and only that: no grant is left under the name.
  assert.equal(world.secrets.get(tokenName("office", "main")), DISCARDED);
});

test("a renewal whose account loses a service while its sign-in is saved puts nothing back, and asks for a sign-in", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* narrowedAtSave() {
      yield* register(mail, files);
      // Mail and Files on; Files is renewed, which asks for both.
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
      // Mail is turned off after the membership check, between the token's write and the record's.
      narrowedAtTokenWrite(world, "office", "main", "mail");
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
  assert.deepEqual(Object.keys(onOf(exit.value.after.value)), ["files"]);
  assert.equal(exit.value.after.value.status, "needs_sign_in");
  // Its write was taken back, and only that: no grant is left under the name.
  assert.equal(world.secrets.get(tokenName("office", "main")), DISCARDED);
});

test("a renewal whose account is made again while its sign-in is saved leaves the new account's record alone, and asks it for a sign-in", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* remadeAtSave() {
      yield* register(mail, files);
      yield* connect(provider, "main", files);
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(
        files,
        "main",
        [],
        undefined,
        false,
        true
      );
      // Removed and made again under the name, between the token's write and the record's.
      remadeAtTokenWrite(world, "office", "main");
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
  assert.equal(exit.value.after.value.status, "needs_sign_in");
  // Its write was taken back, and only that: no grant is left under the name.
  assert.equal(world.secrets.get(tokenName("office", "main")), DISCARDED);
});

/** A renewal link of the Files service for `account`, as connect makes it. */
const renewal = (account: string) =>
  `/connect/start?service=files&account=${account}&again=1`;

/** A link's path and query, or none. */
const pathOf = (address: string | undefined) => {
  if (address === undefined) {
    return;
  }
  const url = new URL(address);
  return `${url.pathname}${url.search}`;
};

/** The query of a link connect gave, as a browser following it sends it. */
const followed = (address: string) => ({
  headers: { "sec-fetch-site": "cross-site" },
  query_params: Object.fromEntries(new URL(address).searchParams),
});

test("every link that signs an account in again renews a service it has on, whichever service named it", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* links() {
      yield* register(mail, files);
      // Files alone on: Mail, the suite's first service, is not.
      const { record } = yield* connect(provider, "main", files);
      const listed = yield* listAccountsLive.handler({});
      // The account needs the person: announced with Sign in again.
      yield* needsSignIn(record, "Office", say("sign-in.expired"));
      // A call for the account is refused with the same link.
      const refused = yield* get("files", "main").pipe(Effect.flip);
      // Renamed through Mail, a service of its suite it does not have on.
      yield* renameAccountLive.handler({
        account: "main",
        service: "mail",
        to: "work",
      });
      const [renamed] = (yield* listAccountsLive.handler({})).accounts;
      return { listed, refused, renamed };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  const [listed] = exit.value.listed.accounts;
  assert.equal(pathOf(listed?.sign_in_url), renewal("main"));
  const needs = world.events.find((event) => event.status === "needs_sign_in");
  assert.equal(pathOf(needs?.sign_in_url), renewal("main"));
  const { refused } = exit.value;
  assert.ok(refused._tag === "SignInRequired", refused._tag);
  assert.equal(pathOf(refused.sign_in_url), renewal("main"));
  assert.equal(pathOf(exit.value.renamed?.sign_in_url), renewal("main"));
});

test("a saved Sign in again link followed after its account was removed makes none", async () => {
  provider.person = ADA;
  provider.withhold = [];
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* afterRemoval() {
      yield* register(mail, files);
      const { record } = yield* connect(provider, "main", files);
      const [saved] = (yield* listAccountsLive.handler({})).accounts;
      assert.ok(saved?.sign_in_url !== undefined);
      yield* deleteAccount(record);
      const page = yield* startPageLive.handler(followed(saved.sign_in_url));
      const after = yield* storedAccount({
        account: "main",
        service: "office",
      });
      return { after, page };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.page.status_code, 400);
  assert.ok(
    exit.value.page.body.includes("renews only what"),
    exit.value.page.body
  );
  assert.ok(Option.isNone(exit.value.after), "the account is not made again");
});

test("an account's link keeps its site and uses its suite when nothing is on", () => {
  const base = "https://engine.example.com:3111";
  const record = {
    account: "work",
    connected_at: "2026-01-01T00:00:00.000Z",
    identity: { id: "u-1", name: "Ada" },
    on: { files: "https://files.example.com" },
    scopes: [],
    service: "office",
    site: "team",
    status: "connected" as const,
  };
  assert.equal(
    renewalFor(base, record, [files]).sign_in_url,
    `${base}/connect/start?service=files&account=work&site=team&again=1`
  );
  assert.equal(
    renewalFor(base, { ...record, on: {} }, [files]).sign_in_url,
    `${base}/connect/start?suite=office`
  );
  assert.equal(
    renewalFor("bad address", { ...record, on: {} }, [files]).sign_in_url,
    ""
  );
});

test("Google's setup steps say where an existing Web client takes the redirect address and who may sign in while testing, and fit the page", () => {
  const app = google("drive", "drive.readonly").connecting?.app_from;
  assert.equal(app?.url, "https://console.cloud.google.com/apis/credentials");
  assert.ok(
    Schema.decodeUnknownOption(Connecting)({ app_from: app }).pipe(
      Option.isSome
    )
  );
  for (const step of [
    "Credentials",
    "Web application",
    "Authorized redirect URIs",
    "Save",
    "Publish app",
  ]) {
    assert.ok(app?.how?.includes(step) === true, step);
  }
});

test("a Google description from before the setup steps is listed with them, and no other service is", async () => {
  const { connecting: steps, ...before } = google("gmail", "gmail.readonly");
  assert.ok(steps?.app_from);
  const { close, run } = open(makeWorld());
  const exit = await run(
    Effect.gen(function* olderWorker() {
      yield* register(before, google("drive", "drive.readonly"), operated);
      return (yield* listServicesLive.handler({})).services;
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value.map(({ connecting, id }) => [id, connecting?.app_from]),
    [
      ["desk", undefined],
      ["drive", steps.app_from],
      ["gmail", steps.app_from],
    ]
  );
});
