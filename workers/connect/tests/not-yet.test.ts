// The Connections row and every direct start use the registered reason before doing any work.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { stateGet } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { saveAccount, services } from "../src/accounts.ts";
import { AmazonSignIns } from "../src/amazon-sign-in.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { DeclaredAttempts } from "../src/declared-attempts.ts";
import { replaceConsentLive } from "../src/declared.ts";
import { DeviceSignIns } from "../src/device-sign-in.ts";
import { signInLive } from "../src/functions.ts";
import { checkImportLive } from "../src/import-check.ts";
import { importLive } from "../src/importer.ts";
import { link, linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { PinSignIns } from "../src/pin-sign-in.ts";
import { linkPageLive, pickPageLive, startPageLive } from "../src/routes.ts";
import { fromSaying } from "../src/said.ts";
import { setClientLive } from "../src/services.ts";
import { canSignInHereLive, signInHereLive } from "../src/sign-in-here.ts";
import { SignIns } from "../src/sign-in.ts";
import { webCanSignInLive, webSignInLive } from "../src/web-sign-in.ts";
import { inScope, makeWorld, open, POSTED } from "./harness.ts";

const reason =
  "We need to confirm which fields identify the account before you can sign in.";
const waiting = { not_yet: reason };
const ready: OAuthService = {
  api: { base_url: "https://api.example.com" },
  auth: {
    authorization_endpoint: "https://login.example.com/authorize",
    client: { type: "operator" },
    issuer: "https://login.example.com",
    scopes: ["read"],
    token_endpoint: "https://login.example.com/token",
    type: "oauth2",
  },
  id: "tasks",
  identity: { id: "id", name: "email", path: "/me" },
  name: "Tasks",
};
const oauth = { ...ready, connecting: waiting };
const key: Service = {
  api: ready.api,
  auth: { in: "header", name: "x-key", type: "api_key" },
  connecting: waiting,
  id: "notes",
  name: "Notes",
};
const web: Service = {
  ...key,
  auth: { site: "news", type: "web_session" },
  id: "news",
  name: "News",
};
const reference = { secret: "secret://NOTES_KEY", service: key.id };
const exported = {
  account: "main",
  client_id: "client",
  refresh_token: "secret://IMPORT_TASKS",
  service: oauth.id,
};

/** After registration a refused start needs only the description, even for a saved key. */
const opened = async () => {
  const other: string[] = [];
  const world = makeWorld({}, ({ functionId, payload }, proceed) => {
    if (functionId !== stateGet.id || !inScope("connect.services")(payload)) {
      other.push(functionId);
    }
    return proceed;
  });
  const { close, run } = open(world);
  onTestFinished(close);
  const saved = await run(
    Effect.forEach([oauth, key, web], (service) =>
      services.set(service.id, service)
    )
  );
  assert.ok(Exit.isSuccess(saved), String(saved));
  other.length = 0;
  onTestFinished(() => {
    assert.deepEqual(other, []);
    assert.equal(world.reads, 0);
    assert.equal(world.writes, 0);
    assert.deepEqual(world.events, []);
  });
  return run;
};

const offline = Effect.provideService(FetchHttpClient.Fetch, async () => {
  await Promise.resolve();
  throw new Error("unexpected HTTP request");
});

test("sign-in, browser, web, import and key starts all refuse with the registered reason", async () => {
  const run = await opened();
  const result = await run(
    Effect.gen(function* starts() {
      const service = oauth.id;
      return [
        yield* signInLive.handler({ service }).pipe(Effect.flip),
        yield* signInHereLive.handler({ service }).pipe(Effect.flip),
        yield* webSignInLive.handler({ service: web.id }).pipe(Effect.flip),
        yield* importLive.handler(exported).pipe(Effect.flip),
        yield* linkKeyLive.handler(reference).pipe(Effect.flip),
        yield* linkNewKeyLive
          .handler({ key: "synthetic-key", service: key.id })
          .pipe(Effect.flip),
        yield* linkNewKeyLive.handler({ service: key.id }).pipe(Effect.flip),
        yield* link(reference).pipe(Effect.flip),
        yield* replaceConsentLive
          .handler({ service: key.id })
          .pipe(Effect.flip),
      ];
    }).pipe(offline)
  );
  assert.ok(Exit.isSuccess(result), String(result));
  for (const failure of result.value) {
    assert.equal(failure._tag, "SignInFailed");
    assert.equal(failure.kind, "not_set_up");
    assert.equal(failure.reason, reason);
    assert.equal(failure.said?.id, "connecting.not-yet");
    assert.equal(fromSaying(failure.said).text, reason);
    assert.ok(!JSON.stringify(failure.said).includes(reason));
  }
});

test("HTTP starts, vault pick and link answer 409, leaving a pending attempt unused", async () => {
  const run = await opened();
  const result = await run(
    Effect.gen(function* pages() {
      const service = oauth.id;
      const attempts = yield* DeclaredAttempts;
      const attempt = yield* attempts.begin({
        account: "main",
        named: false,
        renew: false,
        service,
      });
      const answers = [
        yield* startPageLive.handler({
          headers: {},
          query_params: { service },
        }),
        yield* startPageLive.handler({
          ...POSTED,
          query_params: { account: "main", service },
        }),
        yield* startPageLive.handler({
          headers: {},
          query_params: { attempt },
        }),
        yield* startPageLive.handler({
          ...POSTED,
          query_params: { attempt, go: "1" },
        }),
        yield* linkPageLive.handler({
          ...POSTED,
          query_params: { ...reference, account: "main" },
        }),
        yield* pickPageLive.handler({
          headers: {},
          query_params: { service: key.id },
        }),
      ];
      return { answers, kept: yield* attempts.peek(attempt) };
    }).pipe(offline)
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.ok(Option.isSome(result.value.kept));
  for (const page of result.value.answers) {
    assert.equal(page.status_code, 409);
    assert.ok(page.body.includes(reason));
    assert.doesNotMatch(page.body, /Try again|OAuth|<form/u);
  }
});

test("readiness checks stop before the browser, keeper or import store", async () => {
  const run = await opened();
  const result = await run(
    Effect.gen(function* checks() {
      return {
        browser: yield* canSignInHereLive.handler({ service: oauth.id }),
        web: yield* webCanSignInLive.handler({ service: web.id }),
        dry: yield* checkImportLive.handler(exported),
      };
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.deepEqual(result.value.browser, { ready: false, reason });
  assert.deepEqual(result.value.web, { ready: false, reason });
  assert.equal(result.value.dry.ready, false);
  assert.equal(result.value.dry.checks[0]?.detail, reason);
});

test("even an internal start checks the description before selecting a sign-in method", async () => {
  const run = await opened();
  const result = await run(
    Effect.gen(function* methods() {
      return [
        yield* (yield* SignIns).begin(oauth, "main").pipe(Effect.flip),
        yield* (yield* DeviceSignIns)
          .begin(oauth, "main", undefined, undefined)
          .pipe(Effect.flip),
        yield* (yield* PinSignIns).begin(oauth, "main").pipe(Effect.flip),
        yield* (yield* AmazonSignIns).begin(oauth, "main").pipe(Effect.flip),
      ];
    }).pipe(offline)
  );
  assert.ok(Exit.isSuccess(result), String(result));
  for (const failure of result.value) {
    assert.equal(failure.reason, reason);
  }
});

test("a ready service starts as before, but a waiting member cannot be added to its sign-in", async () => {
  const { run, close } = open(makeWorld());
  onTestFinished(close);
  const result = await run(
    Effect.gen(function* suite() {
      const office = { id: "office", name: "Office" };
      const service = ready.id;
      yield* services.set(service, { ...ready, suite: office });
      yield* services.set("files", {
        ...oauth,
        id: "files",
        name: "Files",
        suite: office,
      });
      yield* setClientLive.handler({ client_id: "client", service });
      const start = (query: Record<string, string>) =>
        startPageLive.handler({
          ...POSTED,
          query_params: { account: "main", service, ...query },
        });
      return {
        blocked: yield* start({ "on.files": "1" }),
        started: yield* start({}),
      };
    }).pipe(offline)
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.equal(result.value.blocked.status_code, 409);
  assert.ok(result.value.blocked.body.includes(reason));
  assert.equal(result.value.started.status_code, 302);
  assert.match(
    result.value.started.headers.location ?? "",
    /^https:\/\/login\.example\.com\/authorize\?/u
  );
});

test("a service the account already has on that cannot connect yet does not block its reconnect", async () => {
  const { run, close } = open(makeWorld());
  onTestFinished(close);
  const result = await run(
    Effect.gen(function* reconnect() {
      const office = { id: "office", name: "Office" };
      const service = ready.id;
      yield* services.set(service, { ...ready, suite: office });
      yield* services.set("files", {
        ...oauth,
        auth: { ...oauth.auth, scopes: ["files.read"] },
        id: "files",
        name: "Files",
        suite: office,
      });
      yield* setClientLive.handler({ client_id: "client", service });
      yield* saveAccount({
        account: "main",
        connected_at: "2026-01-01T00:00:00.000Z",
        identity: { id: "u1", name: "ada@example.com" },
        on: { files: ready.api.base_url, [service]: ready.api.base_url },
        scopes: ["read", "files.read"],
        service: office.id,
        status: "needs_sign_in",
      });
      return yield* startPageLive.handler({
        ...POSTED,
        query_params: { account: "main", again: "1", service },
      });
    }).pipe(offline)
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.equal(result.value.status_code, 302);
  const location = new URL(result.value.headers.location ?? "");
  assert.equal(location.origin, "https://login.example.com");
  assert.doesNotMatch(location.searchParams.get("scope") ?? "", /files\.read/u);
});
