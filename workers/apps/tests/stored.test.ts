// What is on disk today must still be read by every later version: an automation that no longer
// decodes would be gone from the person's list. Add a new shape beside these; never change one.
import assert from "node:assert/strict";

import { Effect, Option } from "effect";
import type { Schema } from "effect";
import { call, memoryState } from "iii-effect";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { stateSet } from "iii-effect/state";
import { test } from "vitest";

import {
  getAutomation,
  listAutomations,
} from "../src/automations/contracts.ts";
import { ownAutomations } from "../src/own-automations.ts";
import { summaryOf } from "../src/shapes.ts";
import { makeWorld, onWorld } from "./engine.ts";

const FIRST = {
  changedAt: 1_798_000_000_000,
  createdAt: 1_798_000_000_000,
  description: "Reads what arrives.",
  id: "invoices-3f2a1c",
  name: "Invoices",
  on: true,
  removed: false,
  revision: 1,
  since: 1_798_000_000_000,
  steps: [
    {
      function: "mail::read",
      id: "mail",
      kind: "call",
      title: "Read it",
      with: { id: "{{event.message_id}}" },
    },
    {
      id: "invoice",
      kind: "if",
      title: "An invoice?",
      when: { contains: "invoice", value: "{{mail.subject}}" },
      yes: [
        {
          id: "ok",
          kind: "ask",
          options: ["Yes", "No"],
          question: "Pay?",
          title: "Ask",
        },
        {
          answer: { text: "a line" },
          id: "line",
          kind: "think",
          prompt: "Say it",
          title: "Write",
        },
        { id: "end", kind: "stop", title: "Done" },
      ],
    },
    {
      as: "file",
      id: "files",
      kind: "each",
      list: "{{mail.files}}",
      steps: [],
      title: "Files",
    },
    {
      as: "row",
      id: "rows",
      kind: "collect",
      list: "{{mail.rows}}",
      text: "{{row.name}}",
      title: "Rows",
    },
  ],
  trigger: {
    event: "mail::on-received",
    kind: "event",
    where: { place: "inbox" },
  },
};
const FIRST_END = {
  automation: FIRST.id,
  endedAt: 1_798_000_009_000,
  id: "0123456789abcdef0123456789abcdef",
  name: "Invoices",
  startedAt: 1_798_000_001_000,
  state: "failed",
  why: "Read it: no such mail",
};

test("automations and runs stored by the first version are still there and watched", async () => {
  const memory = memoryState();
  const put = (scope: string, key: string, value: Schema.Json) =>
    memory(stateSet.id, { key, scope, value });
  put("apps.automations", FIRST.id, FIRST);
  put(`apps.over.${FIRST.id}`, FIRST_END.id, FIRST_END);
  put("apps.last", FIRST.id, FIRST_END);
  const world = makeWorld(withJournalScopes(memory));
  await onWorld(
    world,
    Effect.gen(function* upgrading() {
      const { automations } = yield* call(listAutomations, {});
      assert.equal(automations[0]?.lastRun?.why, FIRST_END.why);
      const [shown] = Option.getOrThrow(yield* ownAutomations);
      assert.ok(shown !== undefined);
      // Asked by nobody the worker knows: of such an old run it cannot tell whose words these are.
      assert.match(summaryOf(shown).lastRun?.why ?? "", /on the Apps page/u);
      const { automation, runs } = yield* call(getAutomation, { id: FIRST.id });
      assert.deepEqual(automation, FIRST);
      assert.equal(runs.length, 1);
      assert.equal(world.sent.length, 0);
    })
  );
});

test("the latest runs say how many older runs are still stored", async () => {
  const memory = memoryState();
  memory(stateSet.id, {
    key: FIRST.id,
    scope: "apps.automations",
    value: FIRST,
  });
  for (let index = 0; index < 22; index += 1) {
    const id = String(index).padStart(32, "0");
    memory(stateSet.id, {
      key: id,
      scope: `apps.over.${FIRST.id}`,
      value: { ...FIRST_END, id, startedAt: FIRST_END.startedAt + index },
    });
  }
  const world = makeWorld(withJournalScopes(memory));
  await onWorld(
    world,
    Effect.gen(function* history() {
      const { runs, runsLeft } = yield* call(getAutomation, { id: FIRST.id });
      assert.equal(runs.length, 20);
      assert.equal(runsLeft, 2);
      assert.equal(runs[0]?.startedAt, FIRST_END.startedAt + 21);
    })
  );
});
