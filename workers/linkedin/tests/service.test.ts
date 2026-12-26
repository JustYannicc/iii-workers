// How a LinkedIn account is added: the worker registers its `web_session` service with Connect,
// under the site's own id, and where the site lives: LinkedIn, or for a proof a stand-in on this
// machine, never another public host.
import assert from "node:assert/strict";

import { registerService } from "connect/contracts";
import { Deferred, Effect, Layer, Logger } from "effect";
import { TestClock } from "effect/testing";
import { CallFailed, implement, serve, testLayer } from "iii-effect";
import { test } from "vitest";
import { CONTRACT, register } from "web-sessions/contracts";

import manifest from "../package.json" with { type: "json" };
import { web } from "../src/service.ts";
import { PACE_MS, settings } from "../src/settings.ts";
import { describeLinkedIn, originFrom, registered } from "../src/site.ts";

type Registered = typeof registerService.input.Type;

test("the worker registers LinkedIn with Connect as the web_session service of the site's own id", async () => {
  const described = await Effect.runPromise(
    Effect.gen(function* registering() {
      const seen = yield* Deferred.make<Registered>();
      const connect = serve(
        implement(registerService, (service) =>
          Deferred.succeed(seen, service).pipe(
            Effect.as({
              service: service.id,
              sign_in_url: `https://engine.example.com/connect/start?service=${service.id}`,
            })
          )
        )
      );
      const worker = web.registered.pipe(
        Layer.provideMerge(connect),
        Layer.provideMerge(testLayer({ name: manifest.name }))
      );
      return yield* Deferred.await(seen).pipe(
        Effect.provide(worker),
        Effect.scoped
      );
    })
  );
  const site = describeLinkedIn(5000).id;
  assert.equal(described.id, site);
  assert.equal(described.id, manifest.name);
  assert.deepEqual(described.auth, { site, type: "web_session" });
  assert.ok("api" in described);
  assert.equal(described.api.base_url, "https://www.linkedin.com");
});

test("web-sessions not answering at start is said once over every retry, and once when it answers", async () => {
  const lines: string[] = [];
  const said = Logger.make(({ logLevel, message }) => {
    lines.push(`${logLevel}: ${String(message)}`);
  });
  let away = true;
  let tries = 0;
  const worker = registered.pipe(
    Layer.provideMerge(
      serve(
        implement(register, (site) =>
          Effect.succeed({ contract: CONTRACT, site: site.id })
        )
      )
    ),
    Layer.provide(settings.of({ pace_ms: PACE_MS, save_wait_ms: 15_000 })),
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId }, proceed) => {
          if (functionId !== register.id) {
            return proceed;
          }
          tries += 1;
          return away
            ? Effect.fail(
                new CallFailed({
                  code: "function_not_found",
                  functionId,
                  message: "web-sessions is away",
                })
              )
            : proceed;
        },
        name: manifest.name,
      })
    ),
    Layer.provideMerge(Layer.merge(TestClock.layer(), Logger.layer([said])))
  );
  await Effect.runPromise(
    Effect.gen(function* comesBack() {
      for (const _ of [1, 2, 3, 4]) {
        yield* TestClock.adjust("5 seconds");
      }
      assert.ok(tries >= 4, `tried ${tries} times`);
      assert.deepEqual(lines, [
        "Warn: registering LinkedIn with web-sessions failed: CallFailed (function_not_found)",
      ]);
      away = false;
      yield* TestClock.adjust("5 seconds");
    }).pipe(Effect.provide(worker), Effect.scoped)
  );
  assert.deepEqual(lines.slice(1), [
    "Info: registering LinkedIn with web-sessions works again",
  ]);
});

test("LINKEDIN_SITE_ORIGIN moves the site only to a loopback stand-in", () => {
  assert.deepEqual(originFrom(undefined), {
    ignored: undefined,
    origin: "https://www.linkedin.com",
  });
  assert.deepEqual(originFrom(""), {
    ignored: undefined,
    origin: "https://www.linkedin.com",
  });
  assert.deepEqual(originFrom("http://127.0.0.1:4731"), {
    ignored: undefined,
    origin: "http://127.0.0.1:4731",
  });
  assert.deepEqual(originFrom("http://localhost:8080"), {
    ignored: undefined,
    origin: "http://localhost:8080",
  });
  for (const elsewhere of [
    "https://www.linkedin.example.com",
    "http://127.0.0.1.example.com:80",
    "http://0.0.0.0:80",
    "https://127.0.0.1:443",
    "http://localhost:80/path",
  ]) {
    assert.deepEqual(originFrom(elsewhere), {
      ignored: elsewhere,
      origin: "https://www.linkedin.com",
    });
  }
});
