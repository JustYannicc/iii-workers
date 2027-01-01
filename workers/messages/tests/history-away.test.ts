// The hub without its database: it starts and serves, says why the history is unavailable, reads
// through the backend, refuses search, raises deliveries and keeps a gap for each chat in state.
// When the database answers again, the tables are made in the background, the gaps are read again
// and cleared, and reads come from the store. The database refuses through the engine (the test
// layer's intercept) with a message that quotes a row, which must reach nothing of the hub's.
import assert from "node:assert/strict";

import { Deferred, Effect, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  eventText,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { fire } from "iii-effect-adapters/testing/schedule";
import { stateGet, stateList } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import { backendContracts } from "../src/backend.ts";
import { listFunctions } from "../src/backends.ts";
import { backfill, fillGapsNow } from "../src/backfill.ts";
import {
  backendsList,
  deliver,
  get,
  list,
  NotRaised,
  search,
} from "../src/contracts.ts";
import { deliverLive, onMessageLive } from "../src/events.ts";
import { GAPS, gapsWaiting, settleGap } from "../src/gaps.ts";
import {
  historyLayer,
  historyReady,
  HistoryState,
} from "../src/history-state.ts";
import { BackendUnavailable } from "../src/model.ts";
import type { Message } from "../src/model.ts";
import { knownLayer } from "../src/networks.ts";
import {
  backendsListLive,
  getLive,
  listLive,
  searchLive,
} from "../src/reads.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { chatOnWhatsApp } from "./support/chat.ts";
import { postgresInMemory } from "./support/postgres.ts";

const b = backendContracts("alpha");

/** What the database worker says when PostgreSQL is away; it quotes a row, as PostgreSQL can. */
const QUOTED = "Failing row contains (a secret plan, hunter2)";
const refusal = (functionId: string) =>
  new CallFailed({
    code: "invocation_failed",
    functionId,
    message: `handler error: ${JSON.stringify({ code: "DRIVER_ERROR", message: `connection refused; ${QUOTED}` })}`,
  });

const said = (chat: string, id: string, minute: number): Message => ({
  account: "acc",
  attachments: [],
  chat,
  from_me: false,
  id,
  kind: "text",
  reactions: [],
  sender: { id: "ada", name: "Ada" },
  sent_at: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
  text: `note ${id}`,
});

const defaults: Settings = {
  agentsMayRead: {
    otherNetworks: false,
    signal: true,
    telegram: false,
    whatsapp: true,
    x: true,
  },
  attachmentHours: 24,
  backendSeconds: 5,
  backfillDays: 36_500,
  backfillPages: 10,
  historyGapDeletions: 100,
  historyGaps: 1000,
  historyPage: 3,
  historyRetryMostSeconds: 300,
  historyRetrySeconds: 5,
  mostFileMegabytes: 10,
  sendsPerHour: 60,
  sendsPerMinute: 6,
};

const handed = (
  kind: "new" | "deleted",
  chat: string,
  message: string,
  minute: number
) => ({
  event: {
    account: "acc",
    chat,
    event_id: `${kind}/${chat}/${message}`,
    from_me: false,
    kind,
    message_id: message,
    network: "WhatsApp",
    sent_at: new Date(Date.UTC(2026, 11, 1, 10, minute)).toISOString(),
  },
});

/**
 * The hub over a database that refuses every call while `down` holds, on a test clock; the
 * backend `alpha` serves `chats` (oldest first) in pages of three, newest first.
 */
const setup = (
  chats: Record<string, Message[]>,
  chosen: Partial<Settings> = {}
) => {
  const database = postgresInMemory();
  onTestFinished(database.close);
  const down = { on: true };
  const events: WideEvent[] = [];
  const asked: string[] = [];
  // Done with the first backfill run that cleared a gap.
  const backfilled = Deferred.makeUnsafe<WideEvent>();
  const backend = [
    implement(b.accounts, () =>
      Effect.succeed({
        accounts: [
          {
            backend: "alpha",
            id: "acc",
            network: "WhatsApp",
            status: "connected" as const,
          },
        ],
      })
    ),
    implement(b.chats, () => Effect.succeed({ chats: [], has_more: false })),
    chatOnWhatsApp(b),
    implement(b.list, (input) => {
      asked.push(b.list.id);
      const all = (chats[input.chat] ?? []).toReversed();
      const from = input.cursor === undefined ? 0 : Number(input.cursor);
      const page = all.slice(from, from + 3);
      return Effect.succeed(
        from + 3 < all.length
          ? { has_more: true, messages: page, older: String(from + 3) }
          : { has_more: false, messages: page }
      );
    }),
    implement(b.get, (input) => {
      asked.push(b.get.id);
      const found = chats[input.chat]?.find(
        (each) => each.id === input.message
      );
      return found === undefined
        ? Effect.die("no such message")
        : Effect.succeed({ message: found });
    }),
  ];
  const live = Layer.mergeAll(
    serve(
      deliverLive,
      onMessageLive,
      listLive,
      getLive,
      searchLive,
      backendsListLive,
      implement(listFunctions, () =>
        Effect.succeed({
          functions: [{ function_id: "messages-alpha::accounts::list" }],
        })
      ),
      ...backend
    ),
    backfill.layer
  ).pipe(
    Layer.provideMerge(historyLayer("messages", fillGapsNow)),
    Layer.provideMerge(knownLayer),
    Layer.provideMerge(sqlClient({ dialect: "postgres" })),
    Layer.provideMerge(database.layer),
    Layer.provide(settings.of({ ...defaults, ...chosen })),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "messages-alpha" },
        intercept: (sent, proceed) =>
          down.on && sent.functionId.startsWith("database::")
            ? Effect.fail(refusal(sent.functionId))
            : proceed,
        name: "messages",
        onEvent: (event) => {
          events.push(event);
          if (
            event.action === backfill.spec.id &&
            JSON.stringify(event).includes('"gaps_filled":1')
          ) {
            Deferred.doneUnsafe(backfilled, Effect.succeed(event));
          }
        },
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );
  type Provided = Layer.Success<typeof live>;
  const run = async <A, E>(effect: Effect.Effect<A, E, Provided>) =>
    await Effect.runPromise(Effect.orDie(effect).pipe(Effect.provide(live)));
  /** The hub's own wide events, as text: the stand-in's are the database worker's own log. */
  const hubText = () =>
    eventText(
      events.filter((event) => !String(event.action).startsWith("database::"))
    );
  return { asked, backfilled, database, down, events, hubText, run };
};

/** Waits until the first try to make the tables has failed and said so. */
/** The history's state; these tests turn it on. */
const historyOn = Effect.gen(function* reading() {
  const history = yield* HistoryState;
  assert.ok(history.on);
  return history;
});

const firstTryFailed = Effect.gen(function* waiting() {
  const { now } = yield* historyOn;
  while ((yield* Ref.get(now)).failed === undefined) {
    yield* Effect.yieldNow;
  }
});

/** Moves the test clock on until the tables exist: the backoff's wait passes, whenever it began. */
const untilReady = Effect.gen(function* waiting() {
  const { ready } = yield* historyOn;
  while (!(yield* Deferred.isDone(ready))) {
    yield* TestClock.adjust("1 minute");
  }
});

const gapOf = (chat: string) => call(stateGet, { key: chat, scope: GAPS });

test("without its database the hub serves: status says why, list and get read through, search is unavailable, deliveries raise and leave a gap, and no database text leaks", async () => {
  const room = [1, 2, 3, 4, 5].map((minute) =>
    said("room", `m${minute}`, minute)
  );
  const { asked, backfilled, database, down, events, hubText, run } = setup({
    room,
  });
  await run(
    Effect.gen(function* away() {
      yield* firstTryFailed;
      const status = yield* call(backendsList, {});
      assert.equal(status.history.available, false);
      assert.match(
        status.history.reason ?? "",
        /^history unavailable on connection "messages": the database refused it \((?:UnknownError|ConnectionError)\)$/u
      );
      // Reads go to the backend; nothing is kept.
      const page = yield* call(list, { chat: "alpha:room" });
      assert.deepEqual(
        page.messages.map((each) => each.id),
        ["m5", "m4", "m3"]
      );
      assert.equal(page.messages[0]?.chat, "alpha:room");
      assert.ok(page.has_more);
      const older = yield* call(list, {
        chat: "alpha:room",
        cursor: page.older ?? "",
      });
      assert.deepEqual(
        older.messages.map((each) => each.id),
        ["m2", "m1"]
      );
      const one = yield* call(get, { chat: "alpha:room", message: "m2" });
      assert.equal(one.message.text, "note m2");
      // Search needs the store.
      const searched = yield* Effect.result(call(search, { query: "note" }));
      assert.ok(
        searched._tag === "Failure" &&
          searched.failure instanceof BackendUnavailable
      );
      assert.equal(searched.failure.backend, "history");
      assert.match(searched.failure.reason, /^history unavailable: /u);
      // A delivery is raised all the same, and its chat waits to be read again.
      const delivered = yield* call(deliver, handed("new", "room", "m4", 4));
      assert.equal(delivered.event_id, "alpha:new/room/m4");
      assert.deepEqual(yield* gapOf("alpha:room"), {
        chat: "alpha:room",
        deleted: [],
        from_ms: Date.UTC(2026, 11, 1, 10, 4),
      });
      // The backfill pauses.
      yield* fire(backfill);
      assert.ok(hubText().includes('"history_away":true'));
      // Nothing of what the database said reached a failure, the status or a wide event.
      const leaks = [
        JSON.stringify(status),
        JSON.stringify(searched),
        hubText(),
      ];
      for (const text of leaks) {
        assert.ok(!text.includes("secret plan"), text);
        assert.ok(!text.includes("hunter2"), text);
        assert.ok(!text.includes("connection refused"), text);
      }

      // The database answers again: the tables are made, the gap is read again and cleared.
      down.on = false;
      yield* untilReady;
      const cleared = yield* Deferred.await(backfilled);
      assert.ok(JSON.stringify(cleared).includes('"gap_pages":1'));
      assert.equal(yield* gapOf("alpha:room"), null);
      const db = yield* Effect.promise(async () => await database.pg);
      const kept = yield* Effect.promise(
        async () =>
          await db.query<{ id: string }>(
            "SELECT id FROM messages WHERE chat = 'alpha:room' ORDER BY sent_ms"
          )
      );
      assert.deepEqual(
        kept.rows.map((row) => row.id),
        ["m3", "m4", "m5"]
      );
      const back = yield* call(backendsList, {});
      assert.deepEqual(back.history, { available: true });
      // Reads come from the store: m4 is there, so its backend is not asked.
      const asksBefore = asked.length;
      const stored = yield* call(get, { chat: "alpha:room", message: "m4" });
      assert.equal(stored.message.text, "note m4");
      assert.equal(asked.length, asksBefore);
      const found = yield* call(search, { query: "m5" });
      assert.deepEqual(
        found.messages.map((each) => each.id),
        ["m5"]
      );
    })
  );
  assert.equal(
    events.filter((event) => event.action === "messages::on-message").length,
    1
  );
});

test("a gap a delivery was merged into meanwhile is not cleared by the reading before it", async () => {
  const { run } = setup({});
  await run(
    Effect.gen(function* racing() {
      yield* call(deliver, handed("new", "a", "a1", 1));
      const [read] = yield* gapsWaiting;
      assert.ok(read !== undefined);
      // Newer, so neither the time nor anything else of the gap is another.
      yield* call(deliver, handed("new", "a", "a2", 2));
      assert.equal(yield* settleGap(read, undefined), false);
      const [still] = yield* gapsWaiting;
      assert.ok(still !== undefined);
      assert.equal(yield* settleGap(still, undefined), true);
      assert.deepEqual(yield* gapsWaiting, []);
    })
  );
});

test("the gaps are bounded: chats past historyGaps and deletions past historyGapDeletions are not raised, so their backend hands them over again", async () => {
  const { run } = setup({}, { historyGapDeletions: 1, historyGaps: 2 });
  await run(
    Effect.gen(function* bounded() {
      yield* call(deliver, handed("new", "a", "a2", 2));
      yield* call(deliver, handed("new", "b", "b1", 1));
      // A second message in a chat merges into its gap, at the earliest time.
      yield* call(deliver, handed("new", "a", "a1", 1));
      assert.deepEqual(yield* gapOf("alpha:a"), {
        chat: "alpha:a",
        deleted: [],
        from_ms: Date.UTC(2026, 11, 1, 10, 1),
        merged: 1,
      });
      const third = yield* Effect.result(
        call(deliver, handed("new", "c", "c1", 1))
      );
      assert.ok(third._tag === "Failure" && third.failure instanceof NotRaised);
      assert.equal(third.failure.code, "not_stored");
      assert.equal(third.failure.landed, "no");
      assert.match(third.failure.reason, /historyGaps/u);
      yield* call(deliver, handed("deleted", "a", "a1", 1));
      assert.deepEqual(yield* gapOf("alpha:a"), {
        chat: "alpha:a",
        deleted: ["a1"],
        from_ms: Date.UTC(2026, 11, 1, 10, 1),
        merged: 2,
      });
      const another = yield* Effect.result(
        call(deliver, handed("deleted", "a", "a2", 2))
      );
      assert.ok(
        another._tag === "Failure" && another.failure instanceof NotRaised
      );
      assert.match(another.failure.reason, /historyGapDeletions/u);
      const waiting = yield* call(stateList, { scope: GAPS });
      assert.equal(waiting.length, 2);
    })
  );
});

test("a database that goes away after the tables were made: a deletion becomes a gap, and its content leaves the store once it is back", async () => {
  const room = [1, 2, 3].map((minute) => said("room", `m${minute}`, minute));
  const { backfilled, database, down, run } = setup({ room });
  await run(
    Effect.gen(function* deleting() {
      // Up first: m2 is stored with its text.
      down.on = false;
      yield* historyReady;
      yield* call(deliver, handed("new", "room", "m2", 2));
      // The database goes away after the tables were made: the deletion is a gap.
      down.on = true;
      yield* call(deliver, handed("deleted", "room", "m2", 2));
      assert.deepEqual(yield* gapOf("alpha:room"), {
        chat: "alpha:room",
        deleted: ["m2"],
        from_ms: Date.UTC(2026, 11, 1, 10, 2),
      });
      const away = yield* call(backendsList, {});
      assert.equal(away.history.available, false);
      down.on = false;
      yield* fire(backfill);
      yield* Deferred.await(backfilled);
      assert.equal(yield* gapOf("alpha:room"), null);
      const db = yield* Effect.promise(async () => await database.pg);
      const row = yield* Effect.promise(
        async () =>
          await db.query<{ deleted: boolean; text: string | null }>(
            "SELECT deleted, body->>'text' AS text FROM messages WHERE chat = 'alpha:room' AND id = 'm2'"
          )
      );
      assert.deepEqual({ ...row.rows[0] }, { deleted: true, text: null });
      const back = yield* call(backendsList, {});
      assert.deepEqual(back.history, { available: true });
    })
  );
});
