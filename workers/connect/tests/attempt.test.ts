import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call, serve } from "iii-effect";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { accountAttemptLive } from "../src/attempts.ts";
import { accountAttempt } from "../src/contracts.ts";
import { signInLive } from "../src/functions.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { callbackPageLive, startPageLive } from "../src/routes.ts";
import {
  expectEnded,
  landed,
  posted,
  expectWaiting,
} from "./attempt-checks.ts";
import { makeWorld, open, POSTED } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const service = provider.service.id;

for (const worker of ["harness", "gateway", "notes", "browser:console-1"]) {
  test(`only the page can read an attempt (caller ${worker})`, async () => {
    const made = makeWorld({ caller: { worker } });
    const live = serve(accountAttemptLive).pipe(Layer.provideMerge(made.layer));
    const result = await Effect.runPromiseExit(
      call(accountAttempt, { attempt: "unknown" }).pipe(Effect.provide(live))
    );
    if (worker === "browser:console-1") {
      assert.ok(Exit.isSuccess(result), String(result));
      assert.deepEqual(result.value, { service: "", state: "gone" });
    } else {
      assert.ok(Exit.isFailure(result));
      const [failure] = result.cause.reasons;
      assert.ok(failure?._tag === "Fail");
      assert.equal(failure.error._tag, "CallFailed");
    }
  });
}

test("a link never opened stops waiting", async () => {
  const { close, run } = open(makeWorld());
  const result = await run(
    Effect.gen(function* expires() {
      yield* services.set(service, provider.service);
      const { attempt } = yield* signInLive.handler({ service });
      yield* expectWaiting(attempt, service);
      yield* TestClock.adjust("10 minutes");
      assert.deepEqual(yield* accountAttemptLive.handler({ attempt }), {
        service: "",
        state: "gone",
      });
    }).pipe(Effect.provide(TestClock.layer()))
  );
  await close();
  assert.ok(Exit.isSuccess(result), String(result));
});

for (const decline of [false, true]) {
  test(`the OAuth callback reports ${decline ? "decline" : "success"} on the original link`, async () => {
    const { close, run } = open(makeWorld());
    const result = await run(
      Effect.gen(function* callback() {
        yield* services.set(service, provider.service);
        const {
          attempt,
          page,
          query: original,
        } = yield* posted({ account: "work", service });
        yield* expectWaiting(attempt, service);
        const back = provider.consent(page.headers?.location ?? "");
        assert.notEqual(back.state, attempt);
        const query = decline
          ? {
              error: "access_denied",
              error_description: "vendor-words",
              state: back.state ?? "",
            }
          : back;
        yield* callbackPageLive.handler({ headers: {}, query_params: query });
        // A duplicate callback must not change the result.
        yield* callbackPageLive.handler({ headers: {}, query_params: query });
        // Reopening the original link can start a fresh sign-in but cannot reset the old result.
        yield* startPageLive.handler({ ...POSTED, query_params: original });
        const answer = yield* expectEnded(
          attempt,
          service,
          decline ? { key: "sign-in.declined" } : { account: "work" }
        );
        assert.ok(!JSON.stringify(answer).includes("vendor-words"));
      })
    );
    await close();
    assert.ok(Exit.isSuccess(result), String(result));
  });
}

const APPS = "https://example.com/apps";

test.for([true, false])(
  "a refused right leads to the app where a person registered it (%s), in connect's words alone",
  async (registered) => {
    const { close, run } = open(makeWorld());
    const result = await run(
      Effect.gen(function* refused() {
        yield* services.set(service, {
          ...provider.service,
          connecting: { app_from: { url: APPS } },
        });
        if (registered) {
          yield* operatorClients.set(service, { client_id: "given" });
        }
        const { attempt, page } = yield* posted({ account: "work", service });
        const { state = "" } = provider.consent(page.headers?.location ?? "");
        const answered = yield* callbackPageLive.handler({
          headers: {},
          query_params: {
            error: "invalid_scope",
            error_description: "vendor-words",
            state,
          },
        });
        const back = yield* landed(answered);
        assert.equal(back.status_code, 400);
        assert.equal(back.body.includes(`href="${APPS}"`), registered);
        assert.equal(back.body.includes("may lack some of them"), registered);
        const answer = yield* expectEnded(attempt, service, {
          key: registered
            ? "sign-in.app-lacks-rights"
            : "sign-in.not-completed",
        });
        assert.ok(
          !JSON.stringify([answered, back, answer]).includes("vendor-words")
        );
        assert.ok(
          Exit.isFailure(yield* Effect.exit(findAccount(service, "work")))
        );
      })
    );
    await close();
    assert.ok(Exit.isSuccess(result), String(result));
  }
);

test("a removed service ends its link on the first 404", async () => {
  const { run, close } = open(makeWorld());
  const result = await run(
    Effect.gen(function* removed() {
      yield* services.set(service, provider.service);
      const { attempt, url } = yield* signInLive.handler({ service });
      yield* services.remove(service);
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: Object.fromEntries(new URL(url).searchParams),
      });
      assert.equal(page.status_code, 404);
      yield* expectEnded(attempt, service, { key: "sign-in.unavailable" });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(result), String(result));
});

test("an unavailable MCP client ends its link on the 502", async () => {
  const { run, close } = open(makeWorld());
  const result = await run(
    Effect.gen(function* unavailable() {
      yield* services.set(service, {
        ...provider.service,
        auth: { server: "example", type: "mcp" },
      });
      const { attempt, page } = yield* posted({ service });
      assert.equal(page.status_code, 502);
      yield* expectEnded(attempt, service, { key: "sign-in.not-reached" });
    })
  );
  await close();
  assert.ok(Exit.isSuccess(result), String(result));
});
