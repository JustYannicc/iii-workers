import assert from "node:assert/strict";

import { Effect } from "effect";
import { test } from "vitest";

import { WriterSignals } from "../src/team/writer-signals.ts";
import type { WriterRecorder } from "../src/team/writer-signals.ts";
import { owner } from "./team-managed-owner.ts";
import { postgres } from "./team-postgres.ts";
import { proxySocket } from "./team-takeover.ts";
import { configFor, directory, vaultFixture } from "./team-vault-fixture.ts";
import { collectSignals } from "./writer-signals.ts";

test("a running writer reports what its route check found, and a slow page only when all else passed", async () => {
  const told: Parameters<NonNullable<WriterRecorder["outside"]>>[0][] = [];
  const recorder: WriterRecorder = {
    ...collectSignals().signals,
    outside: (what) => {
      told.push(what);
    },
  };
  await Effect.runPromise(
    Effect.gen(function* exercise() {
      const config = configFor(yield* directory);
      yield* proxySocket(config);
      const vault = yield* vaultFixture;
      const { status, elapsed, scheduler, pauseAccess } = yield* owner(
        config,
        vault,
        1
      );
      const probe = Effect.promise(async () => await status.probe());
      // A line that comes back needs a new proof. Its next look is a second away.
      const comeBack = Effect.gen(function* comeBack() {
        vault.route.up = false;
        assert.equal(yield* probe, "starting");
        assert.equal(told.at(-1), "office_route");
        vault.route.up = true;
        yield* elapsed.adjust("3 seconds");
      });
      yield* comeBack;
      yield* scheduler.adjust("1 second");
      assert.equal(yield* probe, undefined);
      assert.equal(told.at(-1), undefined);
      yield* comeBack;
      vault.route.fetching = elapsed.adjust("1200 millis");
      const late = status.probe();
      yield* scheduler.adjust("1 second");
      assert.equal(yield* Effect.promise(async () => await late), undefined);
      assert.equal(told.at(-1), "address_check");
      // The page is still slow. Now Access does not answer either.
      yield* comeBack;
      const access = pauseAccess();
      const answer = status.probe();
      yield* scheduler.adjust("1 second");
      yield* Effect.promise(async () => await access);
      assert.equal(
        yield* Effect.promise(async () => await answer),
        "access_unavailable"
      );
      assert.equal(told.at(-1), undefined);
    }).pipe(
      Effect.scoped,
      Effect.provideService(WriterSignals, recorder),
      Effect.provide(postgres)
    )
  );
});
