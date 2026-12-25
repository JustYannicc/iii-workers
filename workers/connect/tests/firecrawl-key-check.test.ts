import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Schema } from "effect";
import { CurrentInvocation, serve } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { service as firecrawl } from "../../firecrawl/src/service.ts";
import { getCreditsLive } from "../../firecrawl/src/web.ts";
import { listAccountsLive, requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";

const link = (key: string) =>
  linkNewKeyLive
    .handler({ key, service: "firecrawl" })
    .pipe(Effect.flatMap(asAccount));

const account = (name: string) =>
  listAccountsLive.handler({}).pipe(
    Effect.map(({ accounts }) => {
      const row = accounts.find((item) => item.account === name);
      assert.ok(row);
      return row;
    })
  );

test("a zero-credit read checks only the selected Firecrawl key, once", async () => {
  const requests: string[] = [];
  let status = 403;
  const server = createServer((req, res) => {
    const expected = status === 401 ? "synthetic-first" : "synthetic-second";
    requests.push(
      req.headers.authorization === `Bearer ${expected}`
        ? `${req.method} ${req.url}`
        : "wrong account"
    );
    res.writeHead(status, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        status === 200
          ? { success: true, data: { remainingCredits: 0 } }
          : { success: false, error: "Unavailable" }
      )
    );
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const address = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
    server.address()
  );
  const { service } = firecrawl;
  const api = { ...service.api, base_url: `http://127.0.0.1:${address.port}` };
  const world = makeWorld({ caller: { worker: "firecrawl" } });
  const { run, close } = open(world);
  onTestFinished(close);
  const result = await run(
    Effect.gen(function* creditUsage() {
      yield* registerServiceLive.handler({ ...service, api }).pipe(
        Effect.provideService(CurrentInvocation, {
          caller: {
            worker: "firecrawl",
            function: undefined,
            invocation: undefined,
          },
          functionId: "connect::services::register",
          invocationId: "test",
          recognised: Effect.succeed("recognised" as const),
          within: undefined,
        })
      );
      // Firecrawl is away while the keys are given: both are kept, and neither is known to work.
      status = 500;
      const first = yield* link("synthetic-first");
      const second = yield* link("synthetic-second");
      assert.notEqual(first.account, second.account);
      assert.equal(first.key_unchecked, true);
      assert.equal(second.key_unchecked, true);
      assert.equal(
        requests.length,
        2,
        "each key was tried once as it was given"
      );
      requests.length = 0;
      const linked = world.events.length;
      const read = getCreditsLive.handler({ account: second.account });
      for (const code of [403, 404, 500]) {
        status = code;
        assert.equal((yield* Effect.flip(read))._tag, "ServiceRefused");
        const pending = yield* account(second.account);
        assert.equal(pending.status, "connected");
        assert.equal(pending.key_unchecked, true);
      }
      assert.equal(world.events.length, linked);
      status = 200;
      assert.equal((yield* read).remaining, 0);
      const checked = yield* account(second.account);
      assert.equal(checked.status, "connected");
      assert.equal(checked.key_unchecked, undefined);
      assert.equal((yield* account(first.account)).key_unchecked, true);
      yield* read;
      assert.deepEqual(
        world.events.slice(linked).map((event) => event.account),
        [second.account]
      );

      status = 401;
      const refused = yield* Effect.flip(
        getCreditsLive.handler({ account: first.account })
      );
      assert.equal(refused._tag, "SignInRequired");
      assert.equal((yield* account(first.account)).status, "needs_sign_in");
      assert.deepEqual(yield* account(second.account), checked);
      assert.deepEqual(
        requests,
        Array.from({ length: 6 }, () => "GET /v2/team/credit-usage")
      );
    }).pipe(Effect.provide(serve(requestLive)))
  );
  assert.ok(Exit.isSuccess(result), String(result));
});
