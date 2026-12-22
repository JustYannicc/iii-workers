import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { claudeWeeks } from "health-contract/claude-weeks-source";
import { call, CallFailed, eventText, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import {
  teamClaudeWeeks,
  TeamNotConfigured,
  UnexpectedTeamAnswer,
} from "../src/contracts.ts";
import { teamClaudeWeeksLive } from "../src/team/panel-claude-weeks.ts";
import { notConfigured } from "../src/team/pending-sources.ts";
import { configured, undecoded } from "./team-world.ts";

const read = async (
  answer: { readonly groups: readonly unknown[] } | CallFailed,
  pool = configured
) => {
  const events: WideEvent[] = [];
  const asked: unknown[] = [];
  const layer = serve(teamClaudeWeeksLive).pipe(
    Layer.provide(pool),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "browser:tab" },
        name: "gateway",
        onEvent: (event) => {
          events.push(event);
        },
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId !== claudeWeeks.id) {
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
    call(undecoded(teamClaudeWeeks), {}).pipe(
      Effect.result,
      Effect.provide(layer)
    )
  );
  assert.deepEqual(asked, pool === configured ? [{}] : []);
  assert.doesNotMatch(eventText(events), /planted|expiresAt|resets|groups/u);
  return result;
};

test("the relay rejects private fields even inside a group or reset", async () => {
  const group = { accounts: 1, blocked: "sonnet", alternative: "opus" };
  const reset = { accounts: 1, family: "sonnet", at: null };
  const view = {
    expiresAt: Date.now() + 60_000,
    incomplete: false,
    groups: [group],
    resets: [reset],
  };
  assert.equal(teamClaudeWeeks.observable, false);
  const result = await read(view);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, view);
  const hidden = await read(view, notConfigured);
  assert.ok(
    hidden._tag === "Failure" && hidden.failure instanceof TeamNotConfigured
  );
  const failure = await read(
    new CallFailed({
      code: "planted",
      message: "planted",
      functionId: claudeWeeks.id,
    })
  );
  assert.ok(failure._tag === "Failure");
  assert.doesNotMatch(JSON.stringify(failure.failure), /planted/u);
  const invalid = [
    { groups: [{ ...group, alternative: "sonnet" }] },
    { resets: [] },
    { resets: [{ ...reset, accounts: 2 }] },
    { resets: [{ ...reset, at: 1 }] },
    { account: "planted" },
    { groups: [{ ...group, team: "planted" }] },
    { resets: [{ ...reset, bucket: "planted" }] },
    { groups: [{ ...group, alternative: "planted" }] },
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
