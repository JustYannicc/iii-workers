// The Connections row and every direct start use the registered reason before doing any work.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { stateGet, stateList } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { findAccount, saveAccount, services } from "../src/accounts.ts";
import type { AccountRecord } from "../src/accounts.ts";
import { AmazonSignIns } from "../src/amazon-sign-in.ts";
import { Attempts } from "../src/attempts.ts";
import type { OAuthService, Service } from "../src/contracts.ts";
import { DeclaredAttempts } from "../src/declared-attempts.ts";
import { replaceConsentLive } from "../src/declared.ts";
import { DeviceSignIns } from "../src/device-sign-in.ts";
import { listAccountsLive, signInLive } from "../src/functions.ts";
import { checkImportLive } from "../src/import-check.ts";
import { importLive } from "../src/importer.ts";
import { link, linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { addClientLive } from "../src/oauth-client-functions.ts";
import { PinSignIns } from "../src/pin-sign-in.ts";
import {
  callbackPageLive,
  linkPageLive,
  pickPageLive,
  startPageLive,
} from "../src/routes.ts";
import { fromSaying, nameOf, say, sayingOf } from "../src/said.ts";
import { canSignInHereLive, signInHereLive } from "../src/sign-in-here.ts";
import { SignIns } from "../src/sign-in.ts";
import { webCanSignInLive, webSignInLive } from "../src/web-sign-in.ts";
import { expectEnded, expectWaiting, landed } from "./attempt-checks.ts";
import { inScope, makeWorld, open, POSTED, PUBLIC_URL } from "./harness.ts";
import { startProvider } from "./provider.ts";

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
    const description =
      functionId === stateGet.id && inScope("connect.services")(payload);
    // The page asking about an attempt connect does not hold, not a start.
    const asked =
      functionId === stateList.id && inScope("connect.sign-ins")(payload);
    if (!description && !asked) {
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

const visit = (query: Record<string, string>) =>
  startPageLive.handler({ headers: {}, query_params: query });

test("a blocked service ends only the matching link and leaves the declared start unused", async () => {
  const run = await opened();
  const result = await run(
    Effect.gen(function* blockedLinks() {
      const service = oauth.id;
      const account = "main";
      const links = yield* Attempts;
      const track = yield* links.link(service, account);
      const starts = yield* DeclaredAttempts;
      const attempt = yield* starts.begin({
        account,
        named: false,
        renew: false,
        service,
      });
      yield* links.link(service, account, attempt);
      yield* visit({ account: "other", service, track });
      yield* expectWaiting(track, service);
      assert.equal(
        (yield* visit({ service, account, track })).status_code,
        409
      );
      yield* expectEnded(track, service, { key: "connecting.not-yet" });
      yield* expectWaiting(attempt, service);
      assert.equal((yield* visit({ attempt })).status_code, 409);
      yield* expectEnded(attempt, service, { key: "connecting.not-yet" });
      assert.ok(Option.isSome(yield* starts.peek(attempt)));
    }).pipe(offline)
  );
  assert.ok(Exit.isSuccess(result), String(result));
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

const provider = await startProvider();
const office = { id: "office", name: "Office" };
const member = (id: string, name: string): OAuthService => ({
  ...provider.service,
  auth: { ...provider.service.auth, scopes: [`${id}.read`] },
  id,
  name,
  suite: office,
});
const mail = member("mail", "Mail");
const files = { ...member("files", "Files"), connecting: waiting };

const officeAccount = async (
  on: readonly string[],
  state?: Pick<AccountRecord, "status" | "reason" | "last_error" | "client_ref">
) => {
  const { run, close } = open(makeWorld());
  onTestFinished(close);
  const result = await run(
    Effect.gen(function* saved() {
      yield* services.set(mail.id, mail);
      yield* services.set(files.id, files);
      yield* saveAccount({
        account: "main",
        connected_at: "2026-01-01T00:00:00.000Z",
        identity: { id: provider.person.id, name: provider.person.email },
        on: Object.fromEntries(on.map((id) => [id, mail.api.base_url])),
        scopes: on.map((id) => `${id}.read`),
        service: office.id,
        status: "needs_sign_in",
        ...state,
      });
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
  return run;
};

const row = Effect.gen(function* row() {
  const [account] = (yield* listAccountsLive.handler({})).accounts;
  assert.ok(account?.services !== undefined);
  return account;
});

const start = (query: Record<string, string>) =>
  startPageLive.handler({ ...POSTED, query_params: query });

const reconnect = (query: Record<string, string>) =>
  Effect.gen(function* consent() {
    const page = yield* start(query);
    assert.equal(page.status_code, 302);
    const finished = yield* callbackPageLive
      .handler({
        headers: {},
        query_params: provider.consent(page.headers.location ?? ""),
      })
      .pipe(Effect.flatMap(landed));
    assert.equal(finished.status_code, 200);
    const account = yield* row;
    assert.equal(account.status, "connected");
    return account;
  });

const both = ["files", "mail"];
const scopes = ["files.read", "mail.read"];

test("renewal finishes with the waiting member and its scopes still on", async () => {
  const run = await officeAccount(both);
  const result = await run(
    reconnect({ account: "main", again: "1", service: "mail" })
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.deepEqual(result.value.services, both);
  assert.deepEqual(result.value.scopes.toSorted(), scopes);
  assert.deepEqual(provider.asked.toSorted(), scopes);
});

test("a tracked renewal keeps the chosen client and the waiting member's scopes", async () => {
  const run = await officeAccount(both);
  const result = await run(
    Effect.gen(function* chosen() {
      yield* addClientLive.handler({
        client_id: "first",
        name: "First",
        suite: office.id,
      });
      const second = yield* addClientLive.handler({
        client_id: "second",
        name: "Second",
        suite: office.id,
      });
      assert.equal(second.default, false);
      const { attempt, url } = yield* signInLive.handler({
        account: "main",
        again: true,
        client_ref: second.client_ref,
        service: mail.id,
      });
      const account = yield* reconnect(
        Object.fromEntries(new URL(url).searchParams)
      );
      yield* expectEnded(attempt, mail.id, { account: "main" });
      assert.deepEqual(account.services, both);
      assert.deepEqual(provider.asked.toSorted(), scopes);
      assert.equal(provider.clientIds.at(-1), "second");
      const saved = yield* findAccount(office.id, "main");
      assert.equal(saved.client_ref, second.client_ref);
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
});

test("the account link starts through Mail when Files sorts first but cannot start", async () => {
  const run = await officeAccount(both);
  const result = await run(
    Effect.gen(function* follow() {
      const url = new URL((yield* row).sign_in_url);
      assert.equal(url.searchParams.get("again"), "1");
      return yield* reconnect(Object.fromEntries(url.searchParams));
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.deepEqual(result.value.services, both);
});

test("a reconnect without again keeps a waiting member on", async () => {
  const run = await officeAccount(both);
  const result = await run(reconnect({ account: "main", service: "mail" }));
  assert.ok(Exit.isSuccess(result), String(result));
  assert.deepEqual(result.value.services, both);
  assert.deepEqual(result.value.scopes.toSorted(), scopes);
  assert.deepEqual(provider.asked.toSorted(), scopes);
});

test("explicitly starting or ticking Files still refuses even when already on", async () => {
  // The registered refusal takes precedence even if the account's client is gone.
  const run = await officeAccount(both, {
    client_ref: "missing",
    status: "needs_sign_in",
  });
  const result = await run(
    Effect.gen(function* explicit() {
      const account = "main";
      const refused = yield* (yield* SignIns)
        .begin(mail, account, ["files"])
        .pipe(Effect.flip);
      const direct = yield* start({ account, again: "1", service: "files" });
      const track = yield* (yield* Attempts).link("mail", account);
      const ticked = yield* start({
        account,
        track,
        again: "1",
        "on.files": "1",
        service: "mail",
      });
      yield* expectEnded(track, "mail", { key: "connecting.not-yet" });
      return { direct, refused, ticked };
    }).pipe(offline)
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.equal(result.value.refused.kind, "not_set_up");
  assert.equal(result.value.refused.reason, reason);
  for (const page of [result.value.direct, result.value.ticked]) {
    assert.equal(page.status_code, 409);
    assert.ok(page.body.includes(reason));
  }
});

test("a waiting member that was off stays off and its scopes are never requested", async () => {
  const run = await officeAccount(["mail"]);
  const result = await run(
    Effect.gen(function* off() {
      const query = { account: "main", service: "mail" };
      for (const again of ["0", "1"]) {
        const blocked = yield* start({ ...query, again, "on.files": "1" });
        assert.equal(blocked.status_code, 409);
        assert.ok(blocked.body.includes(reason));
      }
      return yield* reconnect(query);
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.deepEqual(result.value.services, ["mail"]);
  assert.deepEqual(result.value.scopes, ["mail.read"]);
  assert.deepEqual(provider.asked, ["mail.read"]);
});

test("a waiting service leaves the account's revoked sign-in and last error intact", async () => {
  const run = await officeAccount(["files"], {
    last_error: sayingOf(say("credentials.store-silent")),
    reason: sayingOf(
      say("credentials.no-longer-accepted", { service: nameOf(files) })
    ),
    status: "needs_sign_in",
  });
  const result = await run(row);
  assert.ok(Exit.isSuccess(result), String(result));
  assert.equal(
    result.value.reason,
    "Files no longer accepts the saved sign-in."
  );
  assert.equal(result.value.last_error, "the token store did not answer");
  assert.equal(
    result.value.sign_in_url,
    `${PUBLIC_URL}/connect/start?suite=office`
  );
});

test("a connected account with only a waiting service directs the person to Connections", async () => {
  const run = await officeAccount(["files"], { status: "connected" });
  const result = await run(
    Effect.gen(function* waitingOnly() {
      const account = yield* row;
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: Object.fromEntries(
          new URL(account.sign_in_url).searchParams
        ),
      });
      return { account, page };
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
  assert.equal(
    result.value.account.sign_in_url,
    `${PUBLIC_URL}/connect/start?suite=office`
  );
  assert.equal(result.value.account.status, "connected");
  assert.equal(result.value.account.reason, undefined);
  assert.match(result.value.page.body, /Connections/u);
  assert.doesNotMatch(result.value.page.body, /<form/u);
});

test("an account cannot renew through an off service named like its suite", async () => {
  const run = await officeAccount(["files"]);
  const result = await run(
    Effect.gen(function* sameId() {
      yield* services.set(office.id, member(office.id, office.name));
      const url = new URL((yield* row).sign_in_url);
      return {
        account: yield* visit(Object.fromEntries(url.searchParams)),
        service: yield* visit({ service: office.id }),
      };
    })
  );
  assert.ok(Exit.isSuccess(result), String(result));
  const { account, service } = result.value;
  assert.equal(account.status_code, 200);
  assert.equal(account.headers.location, undefined);
  assert.doesNotMatch(account.body, /<form/u);
  assert.match(account.body, /Connections/u);
  assert.match(service.body, /<form/u);
});
