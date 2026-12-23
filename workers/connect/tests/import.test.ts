// An account signed in elsewhere comes in without a new sign-in: its refresh token is exported
// into the secret store, and connect takes it from there by reference.
import assert from "node:assert/strict";

import { Effect, Exit, Option, Schema } from "effect";
import { test } from "vitest";

import {
  findAccount,
  saveAccount,
  services,
  signsInAt,
} from "../src/accounts.ts";
import { requestLive } from "../src/functions.ts";
import { checkImportLive } from "../src/import-check.ts";
import { importLive } from "../src/importer.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { tokenName } from "../src/token-store.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
// A service that keeps its refresh token, as Google does, and is described so.
provider.rotates = false;
const keeps = {
  ...provider.service,
  auth: { ...provider.service.auth, rotating_refresh_tokens: false },
};

const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

/** A sign-in made somewhere else: its refresh token and the app it was issued to. */
const elsewhere = async () => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(connect(provider, "main"));
  await close();
  assert.ok(Exit.isSuccess(exit));
  const grant = Schema.decodeUnknownSync(
    Schema.fromJsonString(
      Schema.Struct({ client_id: Schema.String, refresh_token: Schema.String })
    )
  )(world.secrets.get(tokenName("tasks", "main")) ?? "{}");
  const { client_id: clientId, refresh_token: refreshToken } = grant;
  return { clientId, refreshToken };
};

test("an exported sign-in becomes an account without signing in again", async () => {
  provider.person = { email: "ada@example.com", id: "u-1" };
  const { clientId, refreshToken } = await elsewhere();
  const world = makeWorld();
  world.secrets.set("IMPORT_TASKS_MAIN", refreshToken);
  const { close, run } = open(world);
  const consents = provider.registrations;
  const exit = await run(
    Effect.gen(function* imported() {
      yield* services.set(keeps.id, keeps);
      yield* operatorClients.set("tasks", {
        client_id: clientId,
        signs_in_at: signsInAt(provider.service.auth),
      });
      const account = yield* importLive.handler({
        client_id: clientId,
        labels: ["personal"],
        refresh_token: "secret://IMPORT_TASKS_MAIN",
        service: "tasks",
      });
      const answer = yield* requestLive.handler({
        method: "GET",
        path: "/api/items",
        service: "tasks",
      });
      return { account, answer, stored: yield* findAccount("tasks", "main") };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { account, answer, stored } = exit.value;
  assert.equal(account.identity.name, "ada@example.com");
  assert.deepEqual(account.labels, ["personal"]);
  assert.equal(stored.client_id, clientId);
  // Asked who signed in, its service answered: that is a call that went through.
  assert.equal(stored.proved_at, stored.checked_at);
  assert.equal(answer.status, 200);
  assert.equal(
    provider.registrations,
    consents,
    "nobody signed in or registered again"
  );
  assert.equal(
    world.secrets.has("IMPORT_TASKS_MAIN"),
    false,
    "the exported copy is gone"
  );
  assert.ok(world.secrets.has(tokenName("tasks", "main")));
});

test("importing a suite keeps a waiting member only when it was on and the grant covers it", async ({
  onTestFinished,
}) => {
  const { clientId, refreshToken } = await elsewhere();
  const world = makeWorld();
  world.secrets.set("IMPORT_OFFICE", refreshToken);
  const { close, run } = open(world);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* imported() {
      const suite = { id: "office", name: "Office" };
      const mail = {
        ...keeps,
        auth: { ...keeps.auth, scopes: ["read"] },
        id: "mail",
        suite,
      };
      const files = {
        ...mail,
        auth: { ...keeps.auth, scopes: ["write"] },
        connecting: { not_yet: "Files is waiting." },
        id: "files",
        identity: { id: "id", name: "email", path: "/unavailable" },
      };
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      yield* services.set("docs", { ...files, id: "docs" });
      yield* operatorClients.set(suite.id, {
        client_id: clientId,
        signs_in_at: signsInAt(mail.auth),
      });
      yield* saveAccount({
        account: "main",
        connected_at: "2026-01-01T00:00:00.000Z",
        identity: { id: provider.person.id, name: provider.person.email },
        on: { mail: mail.api.base_url, files: files.api.base_url },
        scopes: ["read", "write"],
        service: suite.id,
        status: "needs_sign_in",
      });
      return yield* importLive.handler({
        account: "main",
        client_id: clientId,
        refresh_token: "secret://IMPORT_OFFICE",
        service: suite.id,
      });
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.services, ["files", "mail"]);
  assert.deepEqual(exit.value.scopes.toSorted(), ["read", "write"]);
});

test("an imported account keeps only the granted scopes some service of its suite asks for", async ({
  onTestFinished,
}) => {
  provider.person = { email: "ada@example.com", id: "u-1" };
  const { clientId, refreshToken } = await elsewhere();
  // The renewal the import makes answers with scopes nobody asked for.
  provider.grantExtra = ["admin", "sk_live_0123456789"];
  onTestFinished(() => {
    provider.grantExtra = [];
  });
  const world = makeWorld();
  world.secrets.set("IMPORT_TASKS_MAIN", refreshToken);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* imported() {
      yield* services.set(keeps.id, keeps);
      yield* operatorClients.set("tasks", {
        client_id: clientId,
        signs_in_at: signsInAt(provider.service.auth),
      });
      yield* importLive.handler({
        client_id: clientId,
        refresh_token: "secret://IMPORT_TASKS_MAIN",
        service: "tasks",
      });
      return yield* findAccount("tasks", "main");
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.scopes, ["read", "write"]);
  const stored = world.secrets.get(tokenName("tasks", "main")) ?? "";
  for (const extra of provider.grantExtra) {
    assert.equal(stored.includes(extra), false, extra);
  }
});

test("a sign-in from another app, or one the service no longer accepts, is refused", async () => {
  provider.person = { email: "bo@example.com", id: "u-2" };
  const { clientId, refreshToken } = await elsewhere();
  const world = makeWorld();
  world.secrets.set("IMPORT_TASKS_MAIN", refreshToken);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* refusals() {
      yield* services.set(keeps.id, keeps);
      const noApp = yield* Effect.exit(
        importLive.handler({
          client_id: clientId,
          refresh_token: "secret://IMPORT_TASKS_MAIN",
          service: "tasks",
        })
      );
      yield* operatorClients.set("tasks", {
        client_id: clientId,
        signs_in_at: signsInAt(provider.service.auth),
      });
      provider.revoked = true;
      const dead = yield* Effect.exit(
        importLive.handler({
          client_id: clientId,
          refresh_token: "secret://IMPORT_TASKS_MAIN",
          service: "tasks",
        })
      );
      provider.revoked = false;
      return { dead, noApp };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const noApp = failure(exit.value.noApp);
  assert.ok(noApp._tag === "SignInFailed" && noApp.kind === "not_set_up");
  assert.match(
    failure(exit.value.dead).message,
    /no longer accepts that sign-in/u
  );
});

test("only a secret made for the import is read, never a key or an app's secret", async () => {
  provider.person = { email: "cy@example.com", id: "u-3" };
  const { clientId, refreshToken } = await elsewhere();
  const world = makeWorld();
  world.secrets.set("TASKS_KEY", refreshToken);
  world.secrets.set("IMPORT_APP_SECRET", "s3cret");
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* ownership() {
      yield* services.set(provider.service.id, provider.service);
      yield* operatorClients.set("tasks", {
        client_id: clientId,
        client_secret: "secret://IMPORT_APP_SECRET",
        signs_in_at: signsInAt(provider.service.auth),
      });
      const attempt = (reference: string) =>
        Effect.exit(
          importLive.handler({
            client_id: clientId,
            refresh_token: reference,
            service: "tasks",
          })
        );
      return {
        appSecret: yield* attempt("secret://IMPORT_APP_SECRET"),
        notAnExport: yield* attempt("secret://TASKS_KEY"),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(failure(exit.value.notAnExport).message, /IMPORT_/u);
  assert.match(failure(exit.value.appSecret).message, /client secret/u);
  assert.ok(world.secrets.has("TASKS_KEY"), "nothing deleted");
  assert.ok(world.secrets.has("IMPORT_APP_SECRET"), "nothing deleted");
});

test("a refused import of a rotating sign-in leaves the renewed token to try again with", async () => {
  provider.rotates = true;
  provider.person = { email: "di@example.com", id: "u-4" };
  const { clientId, refreshToken } = await elsewhere();
  const world = makeWorld();
  world.secrets.set("IMPORT_TASKS_MAIN", refreshToken);
  const { close, run } = open(world);
  // Described as needing a scope the sign-in was not granted: refused after the renewal.
  const wider = {
    ...provider.service,
    auth: {
      ...provider.service.auth,
      scopes: [...provider.service.auth.scopes, "admin"],
    },
  };
  const exit = await run(
    Effect.gen(function* rotating() {
      yield* services.set(wider.id, wider);
      yield* operatorClients.set("tasks", {
        client_id: clientId,
        signs_in_at: signsInAt(provider.service.auth),
      });
      const attempt = () =>
        importLive.handler({
          client_id: clientId,
          refresh_token: "secret://IMPORT_TASKS_MAIN",
          service: "tasks",
        });
      const refusedOnce = yield* Effect.exit(attempt());
      const left = world.secrets.get("IMPORT_TASKS_MAIN");
      yield* services.set(provider.service.id, provider.service);
      const again = yield* attempt();
      return { again, left, refusedOnce };
    })
  );
  provider.rotates = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { again, left, refusedOnce } = exit.value;
  assert.match(failure(refusedOnce).message, /not granted/u);
  assert.ok(
    left !== undefined && left !== refreshToken,
    "the renewed refresh token was put back where the export was"
  );
  assert.equal(again.identity.name, "di@example.com");
  assert.equal(world.secrets.has("IMPORT_TASKS_MAIN"), false);
});

test("an export changed while it was renewed is left alone, and the renewed sign-in kept beside it", async () => {
  provider.rotates = true;
  provider.person = { email: "ed@example.com", id: "u-5" };
  const { clientId, refreshToken } = await elsewhere();
  const world = makeWorld();
  world.secrets.set("IMPORT_TASKS_MAIN", refreshToken);
  const { close, run } = open(world);
  const wider = {
    ...provider.service,
    auth: {
      ...provider.service.auth,
      scopes: [...provider.service.auth.scopes, "admin"],
    },
  };
  // The exporter writes the export again while connect renews it.
  const renewals = provider.refreshes;
  const exit = await run(
    Effect.gen(function* changed() {
      yield* services.set(wider.id, wider);
      yield* operatorClients.set("tasks", {
        client_id: clientId,
        signs_in_at: signsInAt(provider.service.auth),
      });
      provider.onRefresh = () => {
        world.secrets.set("IMPORT_TASKS_MAIN", "written-meanwhile");
      };
      const result = yield* Effect.exit(
        importLive.handler({
          client_id: clientId,
          refresh_token: "secret://IMPORT_TASKS_MAIN",
          service: "tasks",
        })
      );
      provider.onRefresh = undefined;
      return result;
    })
  );
  provider.rotates = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(provider.refreshes - renewals, 1);
  assert.match(
    failure(exit.value).message,
    /kept beside the export, under its name followed by _RENEWED/u
  );
  assert.equal(world.secrets.get("IMPORT_TASKS_MAIN"), "written-meanwhile");
  const aside = world.secrets.get("IMPORT_TASKS_MAIN_RENEWED");
  assert.ok(aside !== undefined && aside !== refreshToken);
});

test("a spent export is removed when the renewed sign-in is kept beside it", async () => {
  provider.rotates = true;
  provider.person = { email: "fa@example.com", id: "u-6" };
  const { clientId, refreshToken } = await elsewhere();
  const world = makeWorld();
  world.secrets.set("IMPORT_TASKS_MAIN", refreshToken);
  const { close, run } = open(world);
  const wider = {
    ...provider.service,
    auth: {
      ...provider.service.auth,
      scopes: [...provider.service.auth.scopes, "admin"],
    },
  };
  const exit = await run(
    Effect.gen(function* spent() {
      yield* services.set(wider.id, wider);
      yield* operatorClients.set("tasks", {
        client_id: clientId,
        signs_in_at: signsInAt(provider.service.auth),
      });
      // The export cannot be written back: the store refuses that one write.
      provider.onRefresh = () => {
        world.failNextWrite = true;
      };
      const result = yield* Effect.exit(
        importLive.handler({
          client_id: clientId,
          refresh_token: "secret://IMPORT_TASKS_MAIN",
          service: "tasks",
        })
      );
      provider.onRefresh = undefined;
      return result;
    })
  );
  provider.rotates = false;
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.match(
    failure(exit.value).message,
    /kept beside the export, under its name followed by _RENEWED/u
  );
  assert.equal(
    world.secrets.has("IMPORT_TASKS_MAIN"),
    false,
    "the spent export is gone"
  );
  assert.ok(world.secrets.has("IMPORT_TASKS_MAIN_RENEWED"));
});

test("a dry run says what an import needs and would do, renews nothing and shows no value", async () => {
  provider.person = { email: "gu@example.com", id: "u-7" };
  const { clientId, refreshToken } = await elsewhere();
  const world = makeWorld();
  world.secrets.set("IMPORT_TASKS_MAIN", refreshToken);
  world.secrets.set("TASKS_KEY", refreshToken);
  const { close, run } = open(world);
  const before = {
    asked: provider.tokenRequests,
    calls: provider.apiCalls.length,
  };
  const exit = await run(
    Effect.gen(function* dryRun() {
      yield* services.set(keeps.id, keeps);
      const plan = (reference: string) =>
        checkImportLive.handler({
          client_id: clientId,
          refresh_token: reference,
          service: "tasks",
        });
      const noApp = yield* plan("secret://IMPORT_TASKS_MAIN");
      yield* operatorClients.set("tasks", {
        client_id: clientId,
        signs_in_at: signsInAt(keeps.auth),
      });
      return {
        notAnExport: yield* plan("secret://TASKS_KEY"),
        noApp,
        ready: yield* plan("secret://IMPORT_TASKS_MAIN"),
      };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  const { noApp, notAnExport, ready } = exit.value;
  const failedChecks = (plan: typeof ready) =>
    plan.checks.filter((check) => !check.ok).map((check) => check.check);
  assert.equal(ready.ready, true);
  assert.equal(ready.account, "main");
  assert.equal(ready.replaces, false);
  assert.deepEqual(failedChecks(noApp), ["app"]);
  assert.deepEqual(failedChecks(notAnExport), ["export"]);
  assert.equal(provider.tokenRequests, before.asked, "nothing was renewed");
  assert.equal(
    provider.apiCalls.length,
    before.calls,
    "the service was not called"
  );
  assert.ok(
    !JSON.stringify([noApp, notAnExport, ready]).includes(refreshToken),
    "no value in the answer"
  );
  // Nor the reference it was given: the dry run names no secret.
  assert.doesNotMatch(
    JSON.stringify([noApp, notAnExport, ready]),
    /secret:\/\/|IMPORT_TASKS_MAIN|TASKS_KEY/u
  );
  assert.ok(world.secrets.has("IMPORT_TASKS_MAIN"), "the export stays");
});

test("a dry run binds nothing: an app set before apps were bound stays unbound", async () => {
  provider.person = { email: "ha@example.com", id: "u-8" };
  const { clientId, refreshToken } = await elsewhere();
  const world = makeWorld();
  world.secrets.set("IMPORT_TASKS_MAIN", refreshToken);
  const { close, run } = open(world);
  const exit = await run(
    Effect.gen(function* unbound() {
      yield* services.set(keeps.id, keeps);
      yield* operatorClients.set("tasks", { client_id: clientId });
      const plan = yield* checkImportLive.handler({
        client_id: clientId,
        refresh_token: "secret://IMPORT_TASKS_MAIN",
        service: "tasks",
      });
      return { app: yield* operatorClients.get("tasks"), plan };
    })
  );
  await close();
  assert.ok(Exit.isSuccess(exit));
  assert.equal(exit.value.plan.ready, true);
  assert.ok(Option.isSome(exit.value.app));
  assert.equal(exit.value.app.value.signs_in_at, undefined);
});
