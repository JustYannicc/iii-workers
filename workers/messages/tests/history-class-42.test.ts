// PostgreSQL's class 42 on the history's store. An undefined table (42P01) or column (42703) says
// the store is not set up: reads go to the backend, the status names that code and nothing else,
// and the history is used again once the store is back. Every other class-42 code (42601, a bare
// 42, 42804) is a statement that is wrong: list and get fail, and the status does not say away.
// The missing table and column are real: the stand-in's PostgreSQL answers with its own SQLSTATE.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import { layer as sqlClient } from "iii-effect-adapters/sql-client";
import { onTestFinished, test } from "vitest";

import { backendContracts } from "../src/backend.ts";
import { listFunctions } from "../src/backends.ts";
import { backendsList, get, list } from "../src/contracts.ts";
import { historyLayer, historyReady } from "../src/history-state.ts";
import { BackendUnavailable } from "../src/model.ts";
import type { Message } from "../src/model.ts";
import { knownLayer } from "../src/networks.ts";
import { backendsListLive, getLive, listLive } from "../src/reads.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { chatOnWhatsApp } from "./support/chat.ts";
import { postgresInMemory } from "./support/postgres.ts";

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

const room = [1, 2, 3, 4, 5].map((minute) => said(`m${minute}`, minute));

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

/** Text a reader of the database's message could mistake for a code, and a row it quotes. */
const BAIT =
  'SQLSTATE 42P01 relation "messages" does not exist; Failing row contains (hunter2)';

/** The database worker's refusal of a PostgreSQL statement, with `inner_code` as given. */
const refusal = (functionId: string, innerCode: string | undefined) =>
  new CallFailed({
    code: "invocation_failed",
    functionId,
    message: `handler error: ${JSON.stringify(
      innerCode === undefined
        ? { code: "DRIVER_ERROR", driver: "postgres", message: BAIT }
        : {
            code: "DRIVER_ERROR",
            driver: "postgres",
            inner_code: innerCode,
            message: BAIT,
          }
    )}`,
  });

/** What the engine does with a database call: run it, or refuse it with one code. */
interface Refusing {
  on: boolean;
  code: string | undefined;
}

/** The backend `alpha` serving `room`, newest first in pages of three; `asked` counts its reads. */
const backendOf = (asked: string[]) => [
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
    const all = room.toReversed();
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
    const found = room.find((each) => each.id === input.message);
    return found === undefined
      ? Effect.die("no such message")
      : Effect.succeed({ message: found });
  }),
];

/** The hub's reads over PostgreSQL in memory; while `refusing.on`, every database call fails. */
const setup = () => {
  const database = postgresInMemory();
  onTestFinished(database.close);
  const refusing: Refusing = { code: undefined, on: false };
  const asked: string[] = [];
  const live = serve(
    listLive,
    getLive,
    backendsListLive,
    implement(listFunctions, () =>
      Effect.succeed({
        functions: [{ function_id: "messages-alpha::accounts::list" }],
      })
    ),
    ...backendOf(asked)
  ).pipe(
    Layer.provideMerge(historyLayer("messages", Effect.void)),
    Layer.provideMerge(knownLayer),
    Layer.provideMerge(sqlClient({ dialect: "postgres" })),
    Layer.provideMerge(database.layer),
    Layer.provide(settings.of(defaults)),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "messages-alpha" },
        intercept: (sent, proceed) =>
          refusing.on && sent.functionId.startsWith("database::")
            ? Effect.fail(refusal(sent.functionId, refusing.code))
            : proceed,
        name: "messages",
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );
  type Provided = Layer.Success<typeof live>;
  const run = async <A, E>(effect: Effect.Effect<A, E, Provided>) =>
    await Effect.runPromise(Effect.orDie(effect).pipe(Effect.provide(live)));
  /** Runs `statement` on the store's PostgreSQL directly, as an operator would. */
  const alter = (statement: string) =>
    Effect.promise(async () => {
      const db = await database.pg;
      await db.exec(statement);
    });
  return { alter, asked, refusing, run };
};

const ids = (page: { readonly messages: readonly Message[] }) =>
  page.messages.map((each) => each.id);

const notSetUp = [
  {
    code: "42P01",
    restore: "ALTER TABLE messages_aside RENAME TO messages",
    what: "a missing table",
    without: "ALTER TABLE messages RENAME TO messages_aside",
  },
  {
    code: "42703",
    restore: "ALTER TABLE messages RENAME COLUMN body_aside TO body",
    what: "a missing column",
    without: "ALTER TABLE messages RENAME COLUMN body TO body_aside",
  },
] as const;

for (const { code, restore, what, without } of notSetUp) {
  test(`${what} (${code}) counts as the history away: list and get read through, the status names the code, and the history is used again once it is back`, async () => {
    const { alter, asked, run } = setup();
    await run(
      Effect.gen(function* away() {
        yield* historyReady;
        // Up: m2 is asked of the backend once and kept.
        yield* call(get, { chat: "alpha:room", message: "m2" });
        yield* alter(without);

        const asksBefore = asked.length;
        const page = yield* call(list, { chat: "alpha:room" });
        assert.deepEqual(ids(page), ["m5", "m4", "m3"]);
        const one = yield* call(get, { chat: "alpha:room", message: "m2" });
        assert.equal(one.message.text, "note m2");
        // Both were the backend's answers: the store holds only m2.
        assert.ok(asked.slice(asksBefore).includes(b.list.id));
        assert.equal(asked.at(-1), b.get.id);
        const status = yield* call(backendsList, {});
        assert.deepEqual(status.history, {
          available: false,
          reason: `history unavailable on connection "messages": history is away (database code ${code})`,
        });

        // The store is back: the next statement that works clears the status, reads come from it.
        yield* alter(restore);
        const asksBack = asked.length;
        const stored = yield* call(get, { chat: "alpha:room", message: "m2" });
        assert.equal(stored.message.text, "note m2");
        assert.equal(asked.length, asksBack);
        const back = yield* call(backendsList, {});
        assert.deepEqual(back.history, { available: true });
        const listed = yield* call(list, { chat: "alpha:room" });
        assert.deepEqual(ids(listed), ["m5", "m4", "m3"]);
        // That page was kept: m4 now comes from the store.
        const asksKept = asked.length;
        yield* call(get, { chat: "alpha:room", message: "m4" });
        assert.equal(asked.length, asksKept);
      })
    );
  });
}

for (const code of ["42601", "42", "42804"]) {
  test(`another class-42 code (${code}) stays loud: list and get fail, and the status does not say away`, async () => {
    const { asked, refusing, run } = setup();
    await run(
      Effect.gen(function* loud() {
        yield* historyReady;
        yield* call(get, { chat: "alpha:room", message: "m2" });
        refusing.on = true;
        refusing.code = code;
        const asksBefore = asked.length;

        const listed = yield* Effect.result(call(list, { chat: "alpha:room" }));
        const got = yield* Effect.result(
          call(get, { chat: "alpha:room", message: "m2" })
        );
        for (const failed of [listed, got]) {
          assert.ok(
            failed._tag === "Failure" &&
              failed.failure instanceof BackendUnavailable
          );
          assert.equal(failed.failure.backend, "history");
          assert.equal(
            failed.failure.reason,
            "the message history could not be read or written: the database refused it (SqlSyntaxError)"
          );
        }
        assert.equal(asked.length, asksBefore);
        const status = yield* call(backendsList, {});
        assert.deepEqual(status.history, { available: true });
      })
    );
  });
}

const unnamed = [
  ["an unrecognized code", "08006"],
  ["a code only in the message", undefined],
] as const;

for (const [what, code] of unnamed) {
  test(`${what} counts as away by its kind, and no code or message text is said`, async () => {
    const { refusing, run } = setup();
    await run(
      Effect.gen(function* away() {
        yield* historyReady;
        refusing.on = true;
        refusing.code = code;
        const page = yield* call(list, { chat: "alpha:room" });
        assert.deepEqual(ids(page), ["m5", "m4", "m3"]);
        const status = yield* call(backendsList, {});
        assert.deepEqual(status.history, {
          available: false,
          reason:
            'history unavailable on connection "messages": the database refused it (UnknownError)',
        });
      })
    );
  });
}
