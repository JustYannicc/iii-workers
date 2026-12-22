import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { planningStatus } from "health-contract/planning-status-source";
import { call, CallFailed, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import {
  teamPlanningStatus,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "../src/contracts.ts";
import { teamPlanningStatusLive } from "../src/team/panel-planning-status.ts";
import { notConfigured } from "../src/team/pending-sources.ts";
import { configured, undecoded } from "./team-world.ts";

const read = async (
  answer: { readonly expiresAt: number } | CallFailed,
  pool = configured
) => {
  const events: WideEvent[] = [];
  const asked: unknown[] = [];
  const layer = serve(teamPlanningStatusLive).pipe(
    Layer.provide(pool),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "browser:tab" },
        name: "gateway",
        onEvent: (event) => {
          events.push(event);
        },
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== planningStatus.id) {
            return proceed;
          }
          asked.push(payload);
          return answer instanceof CallFailed
            ? Effect.fail(answer)
            : Effect.succeed(answer);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    call(undecoded(teamPlanningStatus), {}).pipe(
      Effect.result,
      Effect.provide(layer)
    )
  );
  assert.deepEqual(asked, pool === configured ? [{}] : []);
  assert.doesNotMatch(eventText(events), /planted|expiresAt|timing|storage/u);
  return result;
};

test("planning advice has a closed vocabulary and stays out of unconfigured gateways", async () => {
  const now = Date.now();
  const view = { expiresAt: now + 60_000, timing: 19, storage: true };
  assert.equal(teamPlanningStatus.observable, false);
  const ok = await read(view);
  assert.ok(ok._tag === "Success");
  assert.deepEqual(ok.success, view);
  const hidden = await read(view, notConfigured);
  assert.ok(
    hidden._tag === "Failure" && hidden.failure instanceof TeamNotConfigured
  );
  const failed = await read(
    new CallFailed({
      functionId: planningStatus.id,
      message: "planted",
      code: "planted",
    })
  );
  assert.ok(failed._tag === "Failure");
  assert.doesNotMatch(JSON.stringify(failed.failure), /planted/u);
  const invalid = [
    { account: "planted" },
    { timing: "planted" },
    { timing: 14 },
    { timing: 26 },
    { timing: 17.5 },
    { storage: "planted" },
    { expiresAt: now - 1 },
    { expiresAt: now + 300_000 },
  ];
  const refused = await Promise.all(
    invalid.map(async (extra) => await read({ ...view, ...extra }))
  );
  for (const refusal of refused) {
    assert.ok(
      refusal._tag === "Failure" &&
        refusal.failure instanceof UnexpectedTeamAnswer
    );
  }
});
