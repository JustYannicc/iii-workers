import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { Clock, Effect, Layer, Logger, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { waitFor } from "iii-effect";
import { test } from "vitest";
import type { TestContext } from "vitest";

import { decodeDestinations } from "../src/destinations.ts";
import { HistoryIdSecretName } from "../src/environment.ts";
import { ManagementKeys } from "../src/management.ts";
import { settings } from "../src/settings.ts";
import { responseEnding } from "../src/socket-usage.ts";
import { historyAccountId } from "../src/usage/history-ids.ts";
import { HistoryStore } from "../src/usage/history-store.ts";
import { historySource } from "../src/usage/history-sync.ts";
import { ownWriter } from "../src/usage/own-writer.ts";
import { usageFeed, usageFeedLayer } from "../src/usage/usage-feed.ts";
import { FIXTURE_NOW as now } from "./fixtures.ts";
import { harness, instance, KEY } from "./harness.ts";
import { managerUrl, pricesUrl } from "./history-fixtures.ts";
import { assertTotals } from "./history-totals.ts";

const source = historySource(instance.name, managerUrl);
const route = { source, zone: "UTC" };
const model = "gpt-example";
const account = "0123456789abcdef";
const turn = {
  account,
  model,
  at: new Date(now).toISOString(),
  input: 100,
  output: 30,
};
const endpoint = "/v8/management/observability/usage/queue?count=200";

interface Reply {
  status: number;
  body: unknown;
}

const fixture = async (ctx: TestContext, plain = false) => {
  const dir = mkdtempSync(path.join(tmpdir(), "feed-"));
  const socket = path.join(dir, "management");
  const off = path.join(dir, "off");
  const file = path.join(dir, "history.sqlite");
  const requests: string[] = [];
  const messages: string[] = [];
  const reply: Reply = { status: 200, body: [] };
  const door = createServer((req, res) => {
    req.resume();
    requests.push(`${req.method} ${req.url}`);
    res.writeHead(
      req.headers.authorization === `Bearer ${KEY}` ? reply.status : 401
    );
    res.end(JSON.stringify(reply.body));
  });
  ctx.onTestFinished(() => {
    door.closeAllConnections();
    door.close();
    rmSync(dir, { recursive: true, force: true });
  });
  door.listen(socket);
  await once(door, "listening");
  const url = "http://127.0.0.1:9";
  const worker = harness(
    {},
    {
      historyFile: file,
      instances: [{ ...instance, url, history: { url: managerUrl } }],
      destinations: decodeDestinations(
        JSON.stringify({
          main: {
            socketsOffFile: off,
            management: {
              origin: url,
              secrets: ["TEST_MANAGEMENT_KEY"],
              ...(!plain && { socket }),
            },
          },
        })
      ),
    }
  );
  const layer = Layer.mergeAll(
    worker.layer,
    worker.beside,
    ManagementKeys.layer,
    settings.of(worker.config),
    Layer.succeed(HistoryIdSecretName)(undefined),
    Logger.layer([
      Logger.make(({ message, cause }) => {
        messages.push(JSON.stringify({ message, cause }));
      }),
    ])
  );
  return { file, layer, requests, reply, messages, off, seen: worker.seen };
};

const recording = Effect.gen(function* start() {
  const store = yield* HistoryStore;
  const writer = yield* ownWriter(store, () => route);
  const add = (responseKey: string, output = turn.output, durationMs = 0) =>
    Effect.gen(function* save() {
      const ending = responseEnding({
        type: "response.completed",
        response: {
          model,
          usage: {
            input_tokens: turn.input,
            input_tokens_details: { cached_tokens: 75 },
            output_tokens: output,
          },
        },
      });
      assert.ok(ending?.tokens);
      assert.equal(ending.model, model);
      writer.record(route, {
        client: "fixture",
        conversation: "fixture",
        instance: instance.name,
        durationMs,
        method: "GET",
        path: "/v1/responses",
        outcome: "completed",
        status: 101,
        streamed: true,
        websocket: true,
        model: ending.model,
        responseKey,
        tokens: ending.tokens,
      });
      assert.ok(yield* writer.flush);
    });
  const status = store("status", { source, pricesUrl, timeZone: "UTC" });
  return { add, status };
});

const advance = (tick: Effect.Success<typeof usageFeed>, ms = 15_000) =>
  TestClock.adjust(ms).pipe(Effect.andThen(tick));

test("only a counting instance with a management socket reads the queue", async (ctx) => {
  const door = await fixture(ctx, true);
  await Effect.runPromise(
    Effect.gen(function* plainOrigin() {
      const { add } = yield* recording;
      yield* add("one");
      const tick = yield* usageFeed;
      yield* tick;
      assert.deepEqual(door.seen, []);
      assert.deepEqual(door.requests, []);
    }).pipe(Effect.provide(door.layer))
  );
});

test("a resolved model and cache-inclusive input identify a long turn and a late row", async (ctx) => {
  const door = await fixture(ctx);
  await Effect.runPromise(
    Effect.gen(function* match() {
      const tick = yield* usageFeed;
      yield* tick;
      assert.equal(door.requests.length, 0);
      const { add, status } = yield* recording;
      yield* TestClock.adjust("1 minute");
      yield* add("long", 30, 58_000);
      assert.notEqual((yield* status).unattributedChatGPTSince, undefined);
      writeFileSync(door.off, "");
      yield* tick;
      assert.equal(door.requests.length, 0);
      assert.deepEqual(door.seen, []);
      rmSync(door.off);
      door.reply.body = [{ ...turn, model: "gpt-requested-alias" }];
      yield* tick;
      assert.notEqual((yield* status).unattributedChatGPTSince, undefined);
      door.reply.body = [
        turn,
        { ...turn, output: 31, at: new Date(now + 75_000).toISOString() },
      ];
      yield* advance(tick);
      assert.equal((yield* status).unattributedChatGPTSince, undefined);
      assert.equal((yield* status).rows, 1);
      yield* add("late", 31);
      assert.notEqual((yield* status).unattributedChatGPTSince, undefined);
      door.reply.body = [];
      yield* advance(tick);
      assert.equal((yield* status).unattributedChatGPTSince, undefined);
      assert.deepEqual(
        door.requests,
        Array.from({ length: 3 }, () => `GET ${endpoint}`)
      );
      using db = new DatabaseSync(door.file, { readOnly: true });
      assertTotals(db, source);
      assert.deepEqual(
        {
          ...db
            .prepare("SELECT account,lab,requests,input,output FROM days")
            .get(),
        },
        { account, lab: "codex", requests: 2, input: 200, output: 61 }
      );
    }).pipe(Effect.provide(door.layer))
  );
});

test("a slow first frame can match, but a second possible turn rules it out", async (ctx) => {
  const door = await fixture(ctx);
  await Effect.runPromise(
    Effect.gen(function* slowStart() {
      const tick = yield* usageFeed;
      const { add } = yield* recording;
      yield* add("quick");
      yield* TestClock.adjust(20_135);
      yield* add("slow");
      yield* add("unique", 31);
      door.reply.body = [turn, { ...turn, output: 31 }];
      yield* tick;
      using db = new DatabaseSync(door.file, { readOnly: true });
      assertTotals(db, source);
      assert.deepEqual(
        db
          .prepare("SELECT account FROM events ORDER BY output")
          .all()
          .map((row) => row.account),
        ["", "", account]
      );
    }).pipe(Effect.provide(door.layer))
  );
});

test("equal rows, competing records, wrong counts and late starts stay unattributed", async (ctx) => {
  const door = await fixture(ctx);
  await Effect.runPromise(
    Effect.gen(function* ambiguous() {
      const tick = yield* usageFeed;
      const { add } = yield* recording;
      yield* add("first");
      yield* add("second");
      yield* add("third", 31);
      yield* add("fourth", 32);
      yield* add("fifth", 33);
      door.reply.body = [
        turn,
        { ...turn, output: 31 },
        { ...turn, output: 31, account: "aaaaaaaaaaaaaaaa" },
        { ...turn, input: 25, output: 32 },
        { ...turn, at: new Date(now - 21_001).toISOString(), output: 33 },
      ];
      yield* tick;
      door.reply.body = [];
      yield* advance(tick);
      using db = new DatabaseSync(door.file, { readOnly: true });
      assertTotals(db, source);
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM events WHERE account = ''").get()
          ?.n,
        5
      );
    }).pipe(Effect.provide(door.layer))
  );
});

test("a full page waits for competing records and unfamiliar account ids use the history key", async (ctx) => {
  const door = await fixture(ctx);
  await Effect.runPromise(
    Effect.gen(function* pages() {
      const tick = yield* usageFeed;
      const { add } = yield* recording;
      yield* add("split");
      yield* add("protected", 31);
      const index = "fixture-account";
      door.reply.body = [
        turn,
        { ...turn, account: index, output: 31 },
        ...Array.from({ length: 198 }, () => ({ ...turn, output: 75 })),
      ];
      yield* tick;
      using db = new DatabaseSync(door.file, { readOnly: true });
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM events WHERE account <> ''").get()
          ?.n,
        0
      );
      door.reply.body = [
        { ...turn, account: "bbbbbbbbbbbbbbbb" },
        ...Array.from({ length: 199 }, () => ({ ...turn, output: 76 })),
      ];
      yield* advance(tick);
      assert.deepEqual(
        db
          .prepare("SELECT account FROM events ORDER BY output")
          .all()
          .map((row) => row.account),
        ["", historyAccountId(Redacted.make(Buffer.alloc(32, 1)), index)]
      );
      assertTotals(db, source);
      assert.doesNotMatch(door.messages.join(" "), /fixture-account/u);
    }).pipe(Effect.provide(door.layer))
  );
});

test("one unexpected field discards the whole page and silences that door until restart", async (ctx) => {
  const door = await fixture(ctx);
  await Effect.runPromise(
    Effect.gen(function* stopped() {
      const tick = yield* usageFeed;
      const { add, status } = yield* recording;
      yield* add("one");
      door.reply.body = [turn, { ...turn, source: "private@example.com" }];
      yield* tick;
      door.reply.body = [turn];
      yield* advance(tick, 600_000);
      assert.equal(door.requests.length, 1);
      assert.notEqual((yield* status).unattributedChatGPTSince, undefined);
      assert.equal(
        door.messages.filter((line) => line.includes("stopped reading")).length,
        1
      );
      assert.doesNotMatch(
        door.messages.join(" "),
        /example\.com|0123456789abcdef|gpt-example/u
      );
    }).pipe(Effect.provide(door.layer))
  );
  await Effect.runPromise(
    Effect.gen(function* restarted() {
      const { add, status } = yield* recording;
      yield* add("one");
      const tick = yield* usageFeed;
      yield* tick;
      assert.equal(door.requests.length, 2);
      assert.equal((yield* status).unattributedChatGPTSince, undefined);
      assert.equal((yield* status).rows, 1);
    }).pipe(Effect.provide(door.layer))
  );
});

test("older doors wait ten minutes and other failures warn once and retry next tick", async (ctx) => {
  const door = await fixture(ctx);
  await Effect.runPromise(
    Effect.gen(function* backoff() {
      const { add } = yield* recording;
      yield* add("one");
      const tick = yield* usageFeed;
      door.reply.status = 403;
      yield* tick;
      yield* advance(tick, 599_999);
      assert.equal(door.requests.length, 1);
      door.reply.status = 404;
      yield* advance(tick, 1);
      yield* advance(tick, 599_999);
      assert.equal(door.requests.length, 2);
      assert.equal(door.messages.length, 0);
      door.reply.status = 502;
      door.reply.body = { error: "private@example.com" };
      yield* advance(tick, 1);
      yield* advance(tick);
      assert.equal(door.requests.length, 4);
      assert.equal(door.messages.length, 1);
      assert.doesNotMatch(door.messages.join(" "), /example\.com/u);
    }).pipe(Effect.provide(door.layer))
  );
});

const armed = Effect.gen(function* alarm() {
  const deadline = (yield* Clock.currentTimeMillis) + 15_000;
  yield* TestClock.testClockWith((clock) =>
    waitFor("the next usage read", () =>
      clock.stateUnsafe().sleeps.some(([at]) => at === deadline)
    )
  );
});

test("the scoped reader polls every 15 seconds and forgets unmatched records", async (ctx) => {
  const door = await fixture(ctx);
  await Effect.runPromise(
    Effect.gen(function* timed() {
      const { add } = yield* recording;
      yield* add("one");
      door.reply.body = [{ ...turn, output: 31 }];
      yield* Layer.build(usageFeedLayer);
      yield* armed;
      yield* TestClock.adjust(14_999);
      assert.equal(door.requests.length, 0);
      yield* TestClock.adjust(1);
      yield* armed;
      assert.equal(door.requests.length, 1);
      door.reply.body = [];
      for (let i = 0; i < 4; i += 1) {
        yield* TestClock.adjust(15_000);
        yield* armed;
      }
      yield* add("late", 31, 75_000);
      yield* TestClock.adjust(15_000);
      yield* armed;
      assert.equal(door.requests.length, 6);
      using db = new DatabaseSync(door.file, { readOnly: true });
      assert.equal(
        db.prepare("SELECT count(*) AS n FROM events WHERE account = ''").get()
          ?.n,
        2
      );
    }).pipe(Effect.scoped, Effect.provide(door.layer))
  );
});
