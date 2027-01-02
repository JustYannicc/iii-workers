import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";

import { Redacted } from "effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import { responseUsage } from "../src/socket-usage.ts";
import type { TurnFacts } from "../src/turn-contract.ts";
import { usageReader } from "../src/usage.ts";
import {
  adoptZone,
  markAttempt,
  openHistory,
  pruneToSize,
  savePage,
} from "../src/usage/history-db.ts";
import {
  historySources,
  pruneBatch,
} from "../src/usage/history-maintenance.ts";
import { historyReads } from "../src/usage/history-read.ts";
import { countEvents } from "../src/usage/history-reconcile-db.ts";
import { readCoverage } from "../src/usage/history-status.ts";
import { normalizeManagerEvent } from "../src/usage/manager-event.ts";
import { ownEvent, ownTurn } from "../src/usage/own-event.ts";
import { saveOwn } from "../src/usage/own-history.ts";
import { FIXTURE_NOW as at } from "./fixtures.ts";
import { event, historyHarness, pricesUrl } from "./history-fixtures.ts";
import { assertTotals } from "./history-totals.ts";

const key = Redacted.make(Buffer.alloc(32, 1));
const index = "0123456789abcdef";
const source = "fixture-source";
const recording = { source, run: "first", zone: "UTC" };
const read = { source, pricesUrl, timeZone: "UTC", isEnded: true };
const facts: TurnFacts = {
  client: "fixture",
  conversation: "fixture",
  instance: "fixture",
  durationMs: 3,
  method: "POST",
  path: "/v1/responses",
  model: "gpt-example",
  outcome: "completed",
  proxyTrace: `20260203123456-${index}-request-1`,
  upstreamSent: true,
  status: 200,
  streamed: false,
  websocket: false,
};
const row = (changes: Partial<TurnFacts> = {}, time = at) => {
  const turn = ownTurn({ ...facts, ...changes }, time);
  assert.ok(turn);
  return ownEvent(key, turn);
};
const open = (ctx: TestContext) => {
  const db = openHistory(DatabaseSync, ":memory:", key);
  ctx.onTestFinished(() => {
    db.close();
  });
  return db;
};

test("Messages and Responses yield the same counters as their Manager Plus events", () => {
  const manager = { ...event(1, at), cache_creation_tokens: 5 };
  for (const messages of [true, false]) {
    const usage = messages
      ? {
          input_tokens: 85,
          cache_read_input_tokens: 10,
          cache_creation_input_tokens: 5,
          output_tokens: 20,
        }
      : {
          input_tokens: 100,
          input_tokens_details: { cached_tokens: 10, cache_write_tokens: 5 },
          output_tokens: 20,
          output_tokens_details: { reasoning_tokens: 4 },
        };
    const reader = usageReader(false);
    reader.feed(Buffer.from(JSON.stringify({ usage })));
    const tokens = { ...reader.done(), reasoning: reader.reasoning };
    const expected = normalizeManagerEvent(key, {
      ...manager,
      reasoning_tokens: messages ? 0 : 4,
    });
    const actual = row({
      path: messages ? "/v1/messages" : "/v1/responses",
      tokens,
    });
    assert.deepEqual(actual.tokens, expected.tokens);
    assert.equal(actual.known, 1);
    if (!messages) {
      const socket = responseUsage({ usage });
      assert.ok(socket);
      assert.deepEqual(
        row({ tokens: socket, websocket: true }).tokens,
        expected.tokens
      );
    }
  }
});

test("only shaped HTTP traces identify accounts and only provider counts are known", () => {
  assert.equal(row().account, index);
  assert.equal(row({ websocket: true }).account, "");
  for (const proxyTrace of [
    "",
    `x-${index}-request`,
    `20260203123456-${index.toUpperCase()}-request`,
    `20260203123456-${index}-`,
    `20260203123456-${index}0-abc`,
  ]) {
    assert.equal(row({ proxyTrace }).account, "");
  }
  assert.equal(row({ model: "grok-example" }).lab, "xai");
  assert.equal(row({ model: "gemini-example" }).lab, "antigravity");
  assert.equal(row({ model: "something else" }).lab, "");
  assert.equal(
    row({ usageEstimated: true, chargedInput: 90, chargedOutput: 10 }).known,
    0
  );
  const unknown = row({ usageUnknown: true, tokens: { input: 100 } });
  assert.equal(unknown.known, 0);
  assert.deepEqual(unknown.tokens, [0, 0, 0, 0, 0, 0]);
  assert.equal(ownTurn({ ...facts, upstreamSent: false }, at), undefined);
  assert.equal(ownTurn({ ...facts, model: "" }, at), undefined);
  assert.equal(
    ownTurn(
      {
        ...facts,
        cleanup: { answerCharacters: 1, characters: 1, result: "cleaned" },
      },
      at
    ),
    undefined
  );
});

test("a disconnect after successful headers has no failure status", () => {
  const disconnected = row({ outcome: "client-gone", status: 200 });
  assert.equal(disconnected.failed, true);
  assert.equal(disconnected.status, null);
  assert.equal(row({ outcome: "interrupted", status: 101 }).status, null);
  assert.equal(row({ status: 400 }).status, 400);
});

test("duplicate deliveries roll up once and account corrections move only the day", (ctx) => {
  const db = open(ctx);
  const ws = {
    websocket: true,
    responseKey: "1".repeat(32),
    tokens: { input: 30, output: 2 },
  };
  const turns = [row({ status: 429 }), row(ws)];
  assert.equal(saveOwn(db, recording, turns, at + 1), 2);
  assertTotals(db, source);
  assert.equal(
    saveOwn(
      db,
      recording,
      [row({ status: 429 }, at + 2), row(ws, at + 2)],
      at + 3
    ),
    0
  );
  assert.equal(db.prepare("SELECT sum(requests) AS n FROM hours").get()?.n, 2);
  assertTotals(db, source);
  assert.equal(
    db.prepare("SELECT status FROM events WHERE failed").get()?.status,
    429
  );
  assert.equal(
    historyReads.status(db, read).unattributedChatGPTSince,
    new Date(at).toISOString()
  );
  db.prepare("UPDATE events SET account = ? WHERE account = ''").run(index);
  assertTotals(db, source);
  assert.equal(
    historyReads.status(db, read).unattributedChatGPTSince,
    undefined
  );
  const days = db.prepare("SELECT * FROM days").all();
  assert.equal(days.length, 1);
  assert.equal(days[0]?.account, index);
  assert.equal(days[0]?.requests, 2);
  assert.equal(days[0]?.total, 32);
  assert.equal(days[0]?.limited, 1);
  assert.equal(db.prepare("SELECT sum(total) AS n FROM hours").get()?.n, 32);
});

test("the last account lab wins and neither a switch nor a restart fills a gap", (ctx) => {
  const db = open(ctx);
  adoptZone(db, source, "UTC");
  markAttempt(db, source, at);
  const earlier = at - 86_400_000;
  const imported = [1, 2].map((n) =>
    normalizeManagerEvent(key, {
      ...event(n, n === 1 ? earlier : at - 38),
      auth_index: index,
      auth_provider_snapshot: n === 1 ? "claude" : "xai",
    })
  );
  savePage(
    db,
    source,
    { from: earlier, to: at - 10, position: null },
    imported,
    null,
    at
  );
  saveOwn(db, recording, [row()], at + 1);
  saveOwn(db, recording, [], at + 10);
  const next = { ...recording, run: "second" };
  saveOwn(db, next, [row({ proxyTrace: "another" }, at + 20)], at + 21);
  const input = { ...read, counting: { run: next.run, now: at + 30 } };
  const status = historyReads.status(db, input);
  assert.equal(status.liveRows, 2);
  assert.equal(status.importedRows, 2);
  assert.equal(status.sources[1]?.kind, "gateway");
  assert.equal(status.sources[0]?.lastAt, new Date(at - 38).toISOString());
  assert.equal(status.endedAt, undefined);
  assert.equal(
    historyReads.status(db, read).endedAt,
    new Date(at + 21).toISOString()
  );
  assert.equal(
    db.prepare("SELECT lab FROM events WHERE at = ?").get(at)?.lab,
    "xai"
  );
  assert.deepEqual(readCoverage(db, source), [
    { from: earlier, to: at - 10 },
    { from: at, to: at + 10 },
    { from: at + 20, to: at + 21 },
  ]);
  const range = { from: earlier, to: at + 30 };
  assert.equal(countEvents(db, source, range), 2);
  const overview = historyReads.overview(db, input, range);
  assert.equal(overview.partial, true);
  assert.equal(overview.asOf, new Date(range.to).toISOString());
  const day = Math.floor(at / 86_400_000);
  assert.equal(
    historyReads.utcDays(db, input, { first: day, last: day }).until,
    range.to
  );
});

test("gateway-only history is retained and pruned without an import cursor", (ctx) => {
  const db = open(ctx);
  saveOwn(db, recording, [row()], at + 1);
  assert.deepEqual(historySources(db), [source]);
  assert.equal(pruneBatch(db, source, at + 2), false);
  assertTotals(db, source);
  assert.equal(historyReads.status(db, read).rows, 0);
  assert.deepEqual(readCoverage(db, source), []);
  assert.equal(db.prepare("SELECT * FROM utc_days").get(), undefined);
});

test("the file limit prunes gateway rows and their coverage without an import", (ctx) => {
  const { path } = historyHarness(ctx, { adminKey: null, rows: [] });
  const db = openHistory(DatabaseSync, path, key);
  ctx.onTestFinished(() => {
    db.close();
  });
  const rows = Array.from({ length: 1000 }, (_, i) =>
    row({ proxyTrace: `trace-${i}`, model: `gpt-example-${i}` }, at + i)
  );
  saveOwn(db, recording, rows, at + rows.length);
  const limit = 300 * 1024;
  const result = pruneToSize(db, path, limit, limit);
  assert.ok(result.rowsPruned > 0);
  assert.ok(result.bytesAfter <= limit);
  assertTotals(db, source);
  assert.equal(
    historyReads.status(db, read).liveRows,
    rows.length - result.rowsPruned
  );
  assert.deepEqual(readCoverage(db, source), [
    { from: at + result.rowsPruned, to: at + rows.length },
  ]);
});
