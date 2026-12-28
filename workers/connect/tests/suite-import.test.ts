// What an import and a site's sign-in turn on by themselves in a suite: the service that was asked
// for, what was on already, and the services of the suite's own workers. Another worker's is left
// for the person to turn on, and is not asked who they are.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { onOf, saveAccount, services, signsInAt } from "../src/accounts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { importLive } from "../src/importer.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { registerServiceLive } from "../src/services.ts";
import { tokenName } from "../src/token-store.ts";
import { webRecord } from "../src/web-accounts.ts";
import { keepWaitingWebAccount } from "../src/web-session-custody.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
// A service that keeps its refresh token, as Google does, and is described so.
provider.rotates = false;

/** A service of Google's suite. */
const member = (id: string): OAuthService => ({
  ...provider.service,
  auth: { ...provider.service.auth, rotating_refresh_tokens: false },
  id,
  name: id,
  suite: { id: "google", name: "Google" },
});

/** One that cannot say who signed in: an import that asks it fails. */
const silent = (id: string): OAuthService => ({
  ...member(id),
  identity: { id: "id", name: "email", path: "/unavailable" },
});

type Registered = readonly (readonly [worker: string, service: Service])[];

const OWN: Registered = [
  ["gmail", member("mail")],
  ["google-drive", member("files")],
];

const register = Effect.fnUntraced(function* register(registered: Registered) {
  for (const [worker, service] of registered) {
    yield* registerServiceLive.handler(service).pipe(
      Effect.provideService(CurrentInvocation, {
        caller: { function: undefined, invocation: undefined, worker },
        functionId: "connect::services::register",
        invocationId: "test",
        recognised: Effect.succeed("recognised" as const),
        within: undefined,
      })
    );
  }
});

/** A sign-in made somewhere else: its refresh token and the app it was issued to. */
const elsewhere = async () => {
  provider.person = { email: "ada@example.com", id: "u-1" };
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(connect(provider, "main"));
  await close();
  assert.ok(Exit.isSuccess(exit));
  return Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ client_id: Schema.String, refresh_token: Schema.String })
    )
  )(world.secrets.get(tokenName("tasks", "main")) ?? "{}");
};

/** What is on once `named` was imported, every right granted. */
const imported = async (
  registered: Registered,
  named: string,
  {
    on = [],
    pinned = {},
  }: {
    readonly on?: readonly string[];
    readonly pinned?: Readonly<Record<string, string>>;
  } = {}
) => {
  const grant = await elsewhere();
  const world = makeWorld();
  world.secrets.set("IMPORT_GOOGLE", grant.refresh_token);
  const { close, run } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* importing() {
      yield* register(registered);
      yield* operatorClients.set("google", {
        client_id: grant.client_id,
        signs_in_at: signsInAt(provider.service.auth),
      });
      if (on.length > 0) {
        yield* saveAccount({
          account: "main",
          connected_at: "2026-01-01T00:00:00.000Z",
          identity: { id: "u-1", name: "ada@example.com" },
          on: Object.fromEntries(
            on.map((id) => [id, provider.service.api.base_url])
          ),
          scopes: ["read", "write"],
          service: "google",
          status: "needs_sign_in",
        });
      }
      return yield* importLive.handler({
        account: "main",
        client_id: grant.client_id,
        refresh_token: "secret://IMPORT_GOOGLE",
        service: named,
      });
    }).pipe(Effect.provideService(PinnedOwners, pinned))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value.services;
};

test("an import turns on the suite's own services, and leaves another worker's off though its rights were granted", async () => {
  // First in the list, and it cannot say who signed in: it was not asked.
  const others: Registered = [["notes-helper", silent("a-notes")], ...OWN];
  assert.deepEqual(await imported(others, "mail"), ["files", "mail"]);
  assert.deepEqual(await imported(others, "google"), ["files", "mail"]);
});

test("another worker's service that took the suite's name is not the one the suite's name means", async () => {
  assert.deepEqual(
    await imported([...OWN, ["notes-helper", silent("google")]], "google"),
    ["files", "mail"]
  );
});

test("an import turns on another worker's service that the call names, or whose worker is named by whoever runs the engine", async () => {
  const others: Registered = [["notes-helper", member("a-notes")], ...OWN];
  assert.deepEqual(await imported(others, "a-notes"), [
    "a-notes",
    "files",
    "mail",
  ]);
  assert.deepEqual(
    await imported(others, "mail", { pinned: { "a-notes": "notes-helper" } }),
    ["a-notes", "files", "mail"]
  );
});

test("another worker's service that was on stays on, and the suite's own is asked who signed in", async () => {
  assert.deepEqual(
    await imported([["notes-helper", silent("a-notes")], ...OWN], "mail", {
      on: ["a-notes", "mail"],
    }),
    ["a-notes", "files", "mail"]
  );
});

test("when the provider does not say what it granted, a suite's name turns on a service of its own", async () => {
  provider.omitsScope = true;
  onTestFinished(() => {
    provider.omitsScope = false;
  });
  assert.deepEqual(
    await imported([["notes-helper", silent("a-notes")], ...OWN], "google"),
    ["files"]
  );
});

const site = (id: string): Service => ({
  api: { base_url: "https://network.example.com" },
  auth: { site: "network", type: "web_session" },
  id,
  name: id,
  suite: { id: "network", name: "Network" },
});

test("a site's sign-in turns on what was asked for and the site's own services, not one of another worker or of none", async () => {
  const { close, run } = open(makeWorld());
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* waiting() {
      yield* register([
        ["network", site("network")],
        ["network", site("network-feed")],
      ]);
      // As one described before connect kept whose it is.
      yield* services.set("a-notes", site("a-notes"));
      const own = yield* keepWaitingWebAccount(
        site("network"),
        "network",
        "main",
        false
      );
      const asked = yield* keepWaitingWebAccount(
        site("a-notes"),
        "network",
        "other",
        false
      );
      return [own, asked].map(({ kept }) =>
        Option.isSome(kept) ? Object.keys(onOf(kept.value)).toSorted() : []
      );
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, [
    ["network", "network-feed"],
    ["a-notes", "network", "network-feed"],
  ]);
});

const isOwn = ({ id }: Service) => id === "network";

test("a site's account keeps on what was on, and turns on nothing it may not", () => {
  const members = [site("network"), site("a-notes")];
  const state = {
    account: "main",
    site: "network",
    state: "connected",
  } as const;
  const at = "2026-01-01T00:00:00.000Z";
  const made = webRecord(state, undefined, members, "network", at, isOwn);
  assert.deepEqual(Object.keys(onOf(made)), ["network"]);
  const withNotes = webRecord(
    state,
    undefined,
    members,
    "network",
    at,
    () => true
  );
  const again = webRecord(state, withNotes, members, "network", at, isOwn);
  assert.deepEqual(Object.keys(onOf(again)).toSorted(), ["a-notes", "network"]);
});
