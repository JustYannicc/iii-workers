import assert from "node:assert/strict";

import {
  AccountNotFound,
  getAccount,
  registerService,
} from "connect/contracts";
import { withConnect } from "connect/testing";
import { Deferred, Effect, Layer } from "effect";
import { call, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { accountStatus } from "../src/contracts.ts";
import { accountStatusLive } from "../src/functions.ts";
import { service } from "../src/service.ts";

const functions = serve(accountStatusLive);

test("the worker registers npm and its identity check with Connect", async () => {
  const description = await Effect.runPromise(
    Effect.gen(function* registration() {
      const seen = yield* Deferred.make<typeof registerService.input.Type>();
      const connect = serve(
        implement(registerService, (input) =>
          Deferred.succeed(seen, input).pipe(
            Effect.as({ service: input.id, sign_in_url: "" })
          )
        )
      );
      const registered = service.registered.pipe(
        Layer.provideMerge(connect),
        Layer.provideMerge(testLayer({ name: manifest.name }))
      );
      return yield* Deferred.await(seen).pipe(
        Effect.provide(registered),
        Effect.scoped
      );
    })
  );
  assert.ok("api" in description);
  assert.deepEqual(manifest.connections.needs, ["account"]);
  assert.equal(description.id, "npm");
  assert.deepEqual(description.api, {
    base_url: "https://registry.npmjs.org",
    limits: "none",
  });
  assert.deepEqual(description.auth, {
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    type: "api_key",
  });
  assert.deepEqual(description.identity, {
    id: "username",
    name: "username",
    path: "/-/whoami",
  });
  // The token asked for can publish, by itself, for as long as npm allows.
  assert.match(
    description.connecting?.key_from?.how ?? "",
    /Bypass two-factor.*Read and write \(publish and stage\).*90 days/u
  );
  assert.equal(accountStatus.readOnly, true);
});

test("the default lookup returns only saved status, without asking the registry", async () => {
  const events: string[] = [];
  const checked = "2026-01-01T10:00:00.000Z";
  const { run, sent } = withConnect(
    functions,
    () => assert.fail("unexpected request"),
    {
      account: {
        account: "personal",
        checked_at: checked,
        identity: { id: "fixture-id", name: "fixture-identity" },
        labels: ["fixture-label"],
      },
      onEvent: (event) => {
        events.push(JSON.stringify(event));
      },
      service: service.service,
    }
  );
  const result = await run(call(accountStatus, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    account: "personal",
    checked_at: checked,
    has_check_error: false,
    status: "connected",
  });
  assert.deepEqual(sent, []);
  assert.ok(events.length > 0);
  assert.doesNotMatch(events.join(""), /fixture-/u);
});

test("a named account that needs attention stays signed out", async () => {
  const { run, sent } = withConnect(
    functions,
    () => assert.fail("unexpected request"),
    {
      account: { last_error: "fixture-error", status: "needs_sign_in" },
      service: service.service,
    }
  );
  const result = await run(call(accountStatus, { account: "work" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    account: "work",
    has_check_error: true,
    status: "needs_sign_in",
  });
  assert.deepEqual(sent, []);
});

test("an unchecked key is never reported as connected", async () => {
  const { run } = withConnect(
    functions,
    () => assert.fail("unexpected request"),
    {
      account: { key_unchecked: true, status: "connected" },
      service: service.service,
    }
  );
  const result = await run(call(accountStatus, {}));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.status, "unchecked");
});

test("a missing npm account keeps Connect's setup link and never selects a fallback", async () => {
  const link = "https://example.com/connect/start?service=npm&account=other";
  const lookup = implement(getAccount, (input) => {
    assert.deepEqual(input, { account: "other", service: "npm" });
    return Effect.fail(
      new AccountNotFound({
        account: "other",
        available: ["work"],
        service: "npm",
        sign_in_url: link,
      })
    );
  });
  const result = await Effect.runPromise(
    call(accountStatus, { account: "other" }).pipe(
      Effect.result,
      Effect.provide(
        serve(accountStatusLive, lookup).pipe(Layer.provideMerge(testLayer()))
      )
    )
  );
  assert.ok(
    result._tag === "Failure" && result.failure instanceof AccountNotFound
  );
  assert.equal(result.failure.sign_in_url, link);
  assert.deepEqual(result.failure.available, ["work"]);
});
