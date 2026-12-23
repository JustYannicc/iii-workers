// An engine, or connect itself, that answers late or not at all says nothing of an account: only its
// service's own answer does. And a start with many accounts to check asks for one at a time.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Effect, Exit } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { CallFailed } from "iii-effect";
import { stateGet, stateSwap } from "iii-effect/state";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { checkFirst, checkNow, retryChecks } from "../src/check.ts";
import type { Service } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { keepClientSecretLive } from "../src/oauth-client-functions.ts";
import { SignIns } from "../src/sign-in.ts";
import { inScope } from "./harness.ts";
import { clientId } from "./id-token-provider.ts";
import { paste, row, search, signsIn, stage } from "./proof-stage.ts";

/** What an engine too busy to answer leaves of a call after 30 seconds. */
const late = new CallFailed({
  code: "TIMEOUT",
  functionId: "state::get",
  message: "invocation timed out after 30000ms",
});

/** Which record's calls time out now, and whether only its writes do. */
interface Slow {
  scope?: string | undefined;
  writesOnly?: boolean;
}

/** A stage whose engine stops answering for one kind of record while `slow.scope` names it. */
const withSlow = () => {
  const slow: Slow = {};
  const made = stage(({ functionId, payload }, proceed) =>
    slow.scope !== undefined &&
    (functionId === stateSwap.id ||
      (functionId === stateGet.id && slow.writesOnly !== true)) &&
    inScope(slow.scope)(payload)
      ? Effect.fail(late)
      : proceed
  );
  return { ...made, slow };
};

test("noes that connect could not write down for a slow engine count for nothing once it is back", async () => {
  const { answers, run, slow } = withSlow();
  await run(
    Effect.gen(function* busy() {
      yield* paste(search);
      const { account } = yield* row;
      const record = yield* findAccount(search.id, account);
      yield* checkFirst(record);
      answers.reply = { status: 403 };
      slow.scope = "connect.accounts";
      slow.writesOnly = true;
      for (const _no of [1, 2, 3]) {
        yield* TestClock.adjust("5 minutes");
        assert.ok(Exit.isFailure(yield* Effect.exit(checkNow(record))));
      }
      slow.scope = undefined;
      assert.equal((yield* row).proof, "proved");
      // The first that is written is the first.
      yield* checkNow(record);
      assert.equal((yield* row).proof, "unreachable");
    })
  );
});

test("an engine too slow to say whose a client secret is never makes it a missing one", async () => {
  const { answers, run, slow } = withSlow();
  answers.tokenLasts = 3600;
  await run(
    Effect.gen(function* busy() {
      yield* services.set(signsIn.id, signsIn);
      yield* keepClientSecretLive.handler({
        client_id: clientId,
        secret: "made-up-client-secret",
        service: signsIn.id,
      });
      const signIns = yield* SignIns;
      const url = yield* signIns.begin(signsIn, "main");
      const state = new URL(url).searchParams.get("state") ?? "";
      yield* checkFirst(
        (yield* signIns.finish({ code: "example", state })).record
      );
      yield* TestClock.adjust("2 hours");
      slow.scope = "connect.key-bindings";
      const use = requestLive.handler({
        method: "GET",
        path: "/v1/thing",
        service: signsIn.id,
      });
      assert.ok(Exit.isFailure(yield* Effect.exit(use)));
      const { proof, status, trouble } = yield* row;
      assert.deepEqual(
        [status, proof, trouble],
        ["connected", "proved", undefined]
      );
      slow.scope = undefined;
      assert.equal((yield* use).status, 200);
    })
  );
});

test("a start with thirty accounts to check asks for one after the other, and a second round waits for the first", async () => {
  const { asked, run, world } = stage();
  await run(
    Effect.gen(function* starts() {
      const known = Array.from({ length: 30 }, (_each, index): Service => ({
        ...search,
        api: { ...search.api, check: { path: `/v1/of-${index}` } },
        id: `search-${index}`,
      }));
      for (const service of known) {
        const linked = yield* paste(service);
        assert.ok("account" in linked);
        world.changeAccount(service.id, linked.account, (record) => {
          const { proved_at: _proved, ...rest } = record;
          return { ...rest, last_error: { args: {}, id: "check.offline" } };
        });
      }
      asked.length = 0;
      let running = 0;
      let most = 0;
      yield* Effect.all([retryChecks("start"), retryChecks("timer")], {
        concurrency: "unbounded",
      }).pipe(
        Effect.provideService(FetchHttpClient.Fetch, async (input) => {
          const { url } = new Request(input);
          running += 1;
          most = Math.max(most, running);
          await setImmediate();
          running -= 1;
          asked.push(url);
          const answer = Response.json({});
          Object.defineProperty(answer, "url", { value: url });
          return answer;
        })
      );
      assert.equal(asked.length, 30);
      assert.equal(most, 1);
    })
  );
});
