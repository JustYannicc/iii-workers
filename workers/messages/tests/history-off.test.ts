// The history off: with MESSAGES_DATABASE unset or blank, the hub as index.ts builds it (hub.ts)
// starts, serves every read, delivery and the backfill's function, and nothing reaches the
// database worker: any call of `database::…` is recorded and fails. Reads go to the backends,
// deliveries raise their event and keep nothing, no cron trigger runs the backfill, and
// messages::backends::list says the history is off. A connection the database worker does not
// have is not off: the history is unavailable and says so, naming it.
import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer, Option, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  CallFailed,
  eventText,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { fromCron } from "iii-effect-adapters/testing/schedule";
import { stateList } from "iii-effect/state";
import { test } from "vitest";

import { backendContracts } from "../src/backend.ts";
import { listFunctions } from "../src/backends.ts";
import { backfill } from "../src/backfill.ts";
import {
  accountsList,
  backendsList,
  chatsList,
  deliver,
  get,
  list,
  onMessage,
  search,
} from "../src/contracts.ts";
import { GAPS } from "../src/gaps.ts";
import { OFF_REASON } from "../src/history-state.ts";
import { hub } from "../src/hub.ts";
import type { Message } from "../src/model.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { chatOnWhatsApp } from "./support/chat.ts";

const b = backendContracts("alpha");

const said = (id: string, minute: number): Message => ({
  account: "acc",
  attachments: [],
  chat: "room",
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

/** The connection a call of the database worker names, as the adapter sends it (`db`). */
const DbNamed = Schema.Struct({ db: Schema.optionalKey(Schema.String) });
const decodeDb = Schema.decodeUnknownOption(DbNamed);

/** The database worker's answer for a connection it does not have. */
const unknownDb = (functionId: string, db: string) =>
  new CallFailed({
    code: "invocation_failed",
    functionId,
    message: `handler error: ${JSON.stringify({ code: "UNKNOWN_DB", message: `unknown database: ${db}` })}`,
  });

/**
 * The hub over the environment `env`, with the backend `alpha` behind it. Every call of the
 * database worker is recorded and refused as a connection the worker lacks.
 */
const setup = (env: Record<string, string>) => {
  const database: { functionId: string; db: string }[] = [];
  const asked: string[] = [];
  const searched: (typeof b.search.input.Type)[] = [];
  const observers: string[] = [];
  const events: WideEvent[] = [];
  const backend = serve(
    implement(listFunctions, () =>
      Effect.succeed({
        functions: [{ function_id: "messages-alpha::accounts::list" }],
      })
    ),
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
    implement(b.chats, () => {
      asked.push(b.chats.id);
      return Effect.succeed({ chats: [], has_more: false });
    }),
    chatOnWhatsApp(b),
    implement(b.list, () => {
      asked.push(b.list.id);
      return Effect.succeed({
        has_more: true,
        messages: [said("m2", 2), said("m1", 1)],
        older: "page-2",
      });
    }),
    implement(b.get, (input) => {
      asked.push(b.get.id);
      return Effect.succeed({ message: said(input.message, 1) });
    }),
    implement(b.search, (input) => {
      asked.push(b.search.id);
      searched.push(input);
      return Effect.succeed({ has_more: false, messages: [said("m1", 1)] });
    })
  );
  const live = Layer.mergeAll(hub, backend).pipe(
    Layer.provide(settings.of(defaults)),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "messages-alpha" },
        intercept: (sent, proceed) => {
          if (!sent.functionId.startsWith("database::")) {
            return proceed;
          }
          const db = decodeDb(sent.payload).pipe(
            Option.flatMap((named) => Option.fromNullishOr(named.db)),
            Option.getOrElse(() => "(none)")
          );
          database.push({ db, functionId: sent.functionId });
          return Effect.fail(unknownDb(sent.functionId, db));
        },
        name: "messages",
        onEvent: (event) => {
          events.push(event);
        },
        onObserve: ({ target }) => {
          observers.push(target);
        },
      })
    ),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env })))
  );
  type Provided = Layer.Success<typeof live>;
  const run = async <A, E>(effect: Effect.Effect<A, E, Provided>) =>
    await Effect.runPromise(Effect.scoped(effect.pipe(Effect.provide(live))));
  return { asked, database, events, observers, run, searched };
};

const OFF = { available: false, reason: OFF_REASON };

test("with MESSAGES_DATABASE unset the hub starts, serves list, get, search, deliveries and the backfill from the backends, and never calls the database worker", async () => {
  const { asked, database, events, observers, run } = setup({});
  await run(
    Effect.gen(function* offRun() {
      // What the hub forked at start runs first: with the history on, its first try to make
      // the tables, which the database worker would see.
      yield* Effect.yieldNow;
      const status = yield* call(backendsList, {});
      assert.deepEqual(status.history, OFF);

      // Listings record nothing.
      yield* call(accountsList, {});
      yield* call(chatsList, {});

      // list: the backend's page, its cursor the backend's (wrapped), followed through it.
      const page = yield* call(list, { chat: "alpha:room" });
      assert.deepEqual(
        page.messages.map((each) => each.id),
        ["m2", "m1"]
      );
      assert.equal(page.has_more, true);
      assert.ok(page.older !== undefined);
      yield* call(list, { chat: "alpha:room", cursor: page.older });

      // get: the backend answers.
      const one = yield* call(get, { chat: "alpha:room", message: "m1" });
      assert.equal(one.message.id, "m1");
      assert.equal(one.message.chat, "alpha:room");

      // search: the backends' own search, never "history unavailable".
      const found = yield* call(search, { query: "Ada Lovelace" });
      assert.deepEqual(
        found.messages.map((each) => each.id),
        ["m1"]
      );
      assert.deepEqual(found.unanswered, []);

      // deliver: the event is raised, nothing kept, no gap.
      const delivered = yield* call(deliver, {
        event: {
          account: "acc",
          chat: "room",
          event_id: "new/room/m3",
          from_me: false,
          kind: "new",
          message_id: "m3",
          network: "WhatsApp",
          sent_at: said("m3", 3).sent_at,
        },
      });
      assert.equal(delivered.event_id, "alpha:new/room/m3");
      const gone = yield* call(deliver, {
        event: {
          account: "acc",
          chat: "room",
          event_id: "deleted/room/m1",
          from_me: false,
          kind: "deleted",
          message_id: "m1",
          network: "WhatsApp",
          sent_at: said("m1", 1).sent_at,
        },
      });
      assert.equal(gone.event_id, "alpha:deleted/room/m1");
      assert.deepEqual(yield* call(stateList, { scope: GAPS }), []);

      // The backfill: no cron trigger observes for it; a scheduled tick and a call by hand both
      // answer that the history is off.
      assert.ok(!observers.includes(backfill.spec.id));
      const tick = new Date().toISOString();
      const ticked = yield* Effect.flip(
        call(
          backfill.spec,
          {
            input: {
              actual_time: tick,
              expression: "",
              scheduled_time: tick,
            },
          },
          fromCron(backfill)
        )
      );
      assert.ok(ticked._tag === "BackendUnavailable");
      assert.equal(ticked.reason, OFF_REASON);
      const byHand = yield* Effect.flip(call(backfill.spec, {}));
      assert.ok(byHand._tag === "BackendUnavailable");
      assert.equal(byHand.reason, OFF_REASON);
    })
  );
  assert.deepEqual(database, [], "the history is off: no database call");
  // The backend answered every read; get was asked for the one read only, not for deliveries.
  assert.deepEqual(asked.toSorted(), [
    b.chats.id,
    b.get.id,
    b.list.id,
    b.list.id,
    b.search.id,
  ]);
  const raised = events.filter((event) => event.action === onMessage.id);
  assert.equal(raised.length, 2);
  assert.match(eventText(events), /"kept":"history_off"/u);
});

test("a search hands the backends its times in UTC, as they give a message's, and refuses one that is no time", async () => {
  const { run, searched } = setup({});
  const query = "note";
  await run(
    call(search, {
      after: "2026-12-01T11:00:00+02:00",
      before: "2026-12-02",
      query,
    })
  );
  assert.deepEqual(searched, [
    {
      after: "2026-12-01T09:00:00.000Z",
      before: "2026-12-02T00:00:00.000Z",
      query,
    },
  ]);
  const refused = await run(
    Effect.flip(call(search, { after: "yesterday", query }))
  );
  assert.equal(refused._tag, "BadId");
  assert.equal(searched.length, 1);
});

test.each(["", "   ", "\t"])(
  "MESSAGES_DATABASE %j is off, never a default connection",
  async (blank) => {
    const { database, run } = setup({ MESSAGES_DATABASE: blank });
    const status = await run(call(backendsList, {}));
    assert.deepEqual(status.history, OFF);
    assert.deepEqual(database, []);
  }
);

test("MESSAGES_DATABASE naming a connection the database worker lacks: the history is unavailable, naming it, and nothing falls back to another", async () => {
  const { database, run } = setup({ MESSAGES_DATABASE: "nope" });
  const status = await run(
    Effect.gen(function* waiting() {
      let now = yield* call(backendsList, {});
      // The tables are tried in the background; wait for the first try's answer.
      while (now.history.reason?.includes("refused") !== true) {
        yield* Effect.yieldNow;
        now = yield* call(backendsList, {});
      }
      return now;
    })
  );
  assert.equal(status.history.available, false);
  assert.match(
    status.history.reason ?? "",
    /^history unavailable on connection "nope": the database refused it \(UnknownError\)$/u
  );
  assert.ok(database.length > 0);
  for (const each of database) {
    assert.equal(each.db, "nope");
  }
});
