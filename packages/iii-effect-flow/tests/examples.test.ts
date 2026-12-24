// The README's two examples, run end to end: the morning briefing from a cron tick, and an
// expense from the event that submits it. The README shows these files as they are.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { Effect, Layer, Schema } from "effect";
import { call, implement, memoryState, serve } from "iii-effect";
import type { TestLayerOptions } from "iii-effect";
import { fire as fireJob } from "iii-effect-adapters/testing/schedule";
import { withJournalScopes } from "iii-effect-workflow/testing";
import { test } from "vitest";

import * as morning from "../examples/briefing.ts";
import * as expenses from "../examples/expenses.ts";
import { FlowPictureSchema } from "../src/picture.ts";
import { boot, newLedger, stored, until } from "./harness.ts";

const here = import.meta.dirname;
const readme = readFileSync(path.join(here, "..", "README.md"), "utf-8");

const engine =
  (settings?: unknown): TestLayerOptions["intercept"] =>
  ({ functionId, payload }, proceed) => {
    if (functionId === "configuration::ensure") {
      return Effect.succeed({ action: "preserved" });
    }
    if (functionId === "configuration::get") {
      return Effect.succeed({ id: slotId(payload).id, value: settings });
    }
    return proceed;
  };
const slotId = Schema.decodeUnknownSync(Schema.Struct({ id: Schema.String }));

test("the README shows each example as it is", () => {
  for (const file of ["briefing.ts", "expenses.ts"]) {
    const source = readFileSync(
      path.join(here, "..", "examples", file),
      "utf-8"
    );
    assert.ok(readme.includes(source), `README.md shows examples/${file}`);
  }
});

test("a morning: gathered, picked, written, read aloud after a failure, delivered once", async () => {
  const items = ["a", "b", "c"].map((id) => ({
    id,
    summary: `about ${id}`,
    title: id.toUpperCase(),
    url: `https://example.org/${id}`,
  }));
  // By key: the catch-up may start today's morning beside the one this test fires.
  const seen = {
    delivered: [] as string[],
    spoken: [] as string[],
    written: [] as string[],
  };
  const others = serve(
    implement(morning.recent, () => Effect.succeed({ items })),
    implement(morning.pick, () => Effect.succeed({ ids: ["a", "c"] })),
    implement(morning.write, ({ items: picked }) =>
      Effect.sync(() => {
        seen.written = picked.map((item) => item.id);
        return { text: "Good morning" };
      })
    ),
    implement(morning.speak, ({ idempotencyKey }) =>
      Effect.suspend(() => {
        const first = !seen.spoken.includes(idempotencyKey);
        seen.spoken.push(idempotencyKey);
        return first
          ? Effect.die(new Error("the voice was busy"))
          : Effect.succeed({ audio: "audio/1" });
      })
    ),
    implement(morning.deliver, ({ idempotencyKey }) =>
      Effect.sync(() => {
        seen.delivered.push(idempotencyKey);
        return { ok: true };
      })
    )
  );
  const state = memoryState();
  const app = await boot(Layer.merge(morning.BriefingLive, others), {
    intercept: engine(),
    ledger: newLedger(),
    state: withJournalScopes(state),
  });
  try {
    // 06:30 in Chicago on 8 December, as the cron worker sends it.
    const fire = "2026-12-08T12:30:00Z";
    await app.run(fireJob(morning.job, new Date(fire)));
    const key = "2026-12-08T12:30:00.000Z";
    await until(
      "the briefing delivered",
      () => stored(state, "flow.briefing.ended", key)?.stage === "delivered",
      () => stored(state, "flow.briefing", key)
    );
    assert.deepEqual(seen.written, ["a", "c"], "written from what was picked");
    const mine = (keys: readonly string[]) =>
      keys.filter((sent) => sent.startsWith(`briefing/${key}/`));
    assert.deepEqual(
      mine(seen.spoken),
      [`briefing/${key}/render/4`, `briefing/${key}/render/4`],
      "read aloud again, with the same key, after it failed"
    );
    assert.deepEqual(mine(seen.delivered), [`briefing/${key}/deliver/5`]);
    assert.equal(
      await app.run(morning.briefing.start(key, { fire: key })),
      false,
      "a morning starts once"
    );
  } finally {
    await app.close();
  }
});

test("the catch-up starts a missed morning, but not one too late to be any use", () => {
  const fire = Date.parse("2026-12-08T12:30:00Z");
  const hour = 60 * 60 * 1000;
  assert.equal(morning.due(fire + hour), "2026-12-08T12:30:00.000Z");
  assert.equal(morning.due(fire + 4 * hour), undefined);
  // In summer 06:30 in Chicago is 11:30 UTC.
  assert.equal(
    morning.due(Date.parse("2026-07-01T12:00:00Z")),
    "2026-07-01T11:30:00.000Z"
  );
});

test("an expense: paid under the limit, asked about over it, an event seen twice paid once", async () => {
  const asked: { key: string; answerWith: string }[] = [];
  const paid: string[] = [];
  const others = serve(
    implement(expenses.chatAsk, ({ answerWith, key }) =>
      Effect.sync(() => {
        asked.push({ answerWith, key });
        return { ok: true };
      })
    ),
    implement(expenses.notify, () => Effect.succeed({ ok: true })),
    implement(expenses.transfer, ({ idempotencyKey }) =>
      Effect.sync(() => {
        paid.push(idempotencyKey);
        return { ok: true };
      })
    )
  );
  const state = memoryState();
  const app = await boot(Layer.merge(expenses.ExpensesLive, others), {
    intercept: engine({ limit: 100, remindAfterHours: 24 }),
    ledger: newLedger(),
    state: withJournalScopes(state),
  });
  try {
    const submit = async (id: string, amount: number) =>
      await app.run(
        call(expenses.onExpense, { input: { amount, id, payee: "ana" } })
      );
    assert.deepEqual(await submit("small", 40), { started: true });
    assert.deepEqual(await submit("small", 40), { started: false });
    await until("the small one paid", () => paid.length === 1);
    await submit("big", 900);
    await until("a question about the big one", () => asked.length === 1);
    assert.equal(paid.length, 1, "not paid before the answer");
    const [question] = asked;
    assert.ok(question !== undefined);
    await app.run(
      call(expenses.expenses.functions.answer, {
        choice: "pay",
        key: question.key,
      }).pipe(Effect.orDie)
    );
    await until("the big one paid", () => paid.length === 2);
    assert.equal(stored(state, "flow.expenses.ended", "big")?.stage, "paid");
  } finally {
    await app.close();
  }
});

test("a flow's get carries its declaration as data, read back whole", () => {
  const { get } = expenses.expenses.functions;
  const picture = Schema.decodeUnknownSync(FlowPictureSchema)(get.flow);
  assert.equal(picture.start, "check");
  assert.deepEqual(
    picture.stages.map(({ calls, kind, name, next }) => [
      name,
      kind,
      next,
      calls,
    ]),
    [
      ["check", "work", ["approve", "pay"], []],
      ["approve", "ask", ["pay", "refused"], ["chat::notify"]],
      ["pay", "work", ["paid"], ["bank::transfer"]],
      ["paid", "end", [], []],
      ["refused", "end", [], []],
    ]
  );
  assert.equal(get.readOnly, true);
});
