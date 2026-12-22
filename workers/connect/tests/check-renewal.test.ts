import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { TestClock } from "effect/testing";
import { onTestFinished, test } from "vitest";

import { findAccount, services, signsInAt } from "../src/accounts.ts";
import { checkAll, retryChecks } from "../src/check.ts";
import type { OAuthService } from "../src/contracts.ts";
import { requestLive } from "../src/functions.ts";
import { operatorClients } from "../src/oauth-clients.ts";
import { connect, makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const desk: OAuthService = {
  ...provider.service,
  auth: { ...provider.service.auth, client: { type: "operator" } },
  id: "desk",
  name: "Desk",
};

test.each(["check", "request"])(
  "a missed client secret read during a %s recovers within the renewal cooldown",
  async (source) => {
    const world = makeWorld();
    const { run, close } = open(world);
    onTestFinished(close);
    world.secrets.set("DESK_CLIENT_SECRET", "synthetic");
    const exit = await run(
      Effect.gen(function* recover() {
        yield* services.set(desk.id, desk);
        yield* operatorClients.set(desk.id, {
          client_id: "desk-app",
          client_secret: "secret://DESK_CLIENT_SECRET",
          signs_in_at: signsInAt(desk.auth),
        });
        yield* connect(provider, "main", desk);
        yield* TestClock.adjust("2 hours");
        const before = provider.refreshRequests;
        world.refuseReads.add("DESK_CLIENT_SECRET");
        yield* source === "request"
          ? Effect.flip(
              requestLive.handler({
                service: "desk",
                account: "main",
                method: "GET",
                path: "/api/me",
              })
            )
          : checkAll(true);
        const missed = yield* findAccount(desk.id, "main");
        assert.equal(missed.last_error, undefined);
        assert.equal(missed.check_retry?.attempts, 1);
        assert.equal(provider.refreshRequests, before);
        world.refuseReads.clear();
        assert.deepEqual((yield* retryChecks("store")).checked, ["desk:main"]);
        assert.equal(provider.refreshRequests, before + 1);
        assert.equal(
          (yield* findAccount(desk.id, "main")).check_retry,
          undefined
        );
      }).pipe(Effect.provide(TestClock.layer()))
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  }
);
