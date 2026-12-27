// What the pool answers in each state of its store. One table, one test for each
// cell. `answers` in vault-marks.ts is the code's side of it. The sign-out
// column is in proxy-disconnect-vault.test.ts, against the real journal.
import "iii-effect/private";
import assert from "node:assert/strict";

import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import {
  accountsNamed,
  countingStore,
  openWriter,
  pass,
  run,
} from "./vault-store-fixture.ts";

const minute = 60_000;
const accounts = accountsNamed(3);
const [account = ""] = accounts;
const notSent = '{"status":"not_rotated","reason":"not_sent"}';
const busy = '{"status":"not_rotated","reason":"drain_timeout"}';

type Store = ReturnType<typeof countingStore>;
type Pool = Effect.Success<ReturnType<typeof openWriter>>;

// Each record was last read 46 minutes ago, so it is due, and the store has
// been asked since the trouble began. `unknown` is a writer nobody asked yet.
const states = {
  fine: () => {},
  limited: (store: Store) => {
    store.trouble("limited");
  },
  refused: (store: Store) => {
    store.trouble("auth_failed");
  },
  unreachable: (store: Store) => {
    store.trouble("unreachable");
  },
  not_understood: (store: Store) => {
    store.trouble("not_understood");
  },
  silent: (store: Store) => {
    store.trouble("unreachable");
    store.loseStatus();
  },
  unknown: () => {},
} as const;
type State = keyof typeof states;

const questions = {
  request: (pool: Pool) => pool.use(account),
  "a live answer on a replaced record": (pool: Pool, store: Store) =>
    Effect.gen(function* live() {
      const known = pool.mark(store.valueNow(account) ?? "");
      store.rotate(account, "x".repeat(64), 1);
      const { status } = yield* pool.ask(account, known);
      return status;
    }),
  renewal: (pool: Pool) =>
    pool.claim(account).pipe(Effect.map(({ status, body }) => body || status)),
  "renewal of a busy account": (pool: Pool) =>
    Effect.gen(function* outlasted() {
      pool.streaming.add(account);
      return (yield* pool.claim(account)).body;
    }),
  "sign-in": (pool: Pool) =>
    pool.signIn(account).pipe(Effect.map(({ status }) => status)),
  readiness: (pool: Pool) => pool.ready,
};
type Question = keyof typeof questions;

// 200 brings the new record, 410 says that it was replaced: both end the live
// answer. A plain 403 would not for three minutes.
const table: Record<State, Record<Question, boolean | number | string>> = {
  fine: {
    request: true,
    "a live answer on a replaced record": 200,
    renewal: "swapped",
    "renewal of a busy account": busy,
    "sign-in": 200,
    readiness: true,
  },
  limited: {
    request: true,
    "a live answer on a replaced record": 410,
    renewal: notSent,
    "renewal of a busy account": notSent,
    "sign-in": 403,
    readiness: true,
  },
  refused: {
    request: false,
    "a live answer on a replaced record": 410,
    renewal: notSent,
    "renewal of a busy account": notSent,
    "sign-in": 403,
    readiness: false,
  },
  unreachable: {
    request: true,
    "a live answer on a replaced record": 410,
    renewal: notSent,
    "renewal of a busy account": notSent,
    "sign-in": 403,
    readiness: true,
  },
  not_understood: {
    request: true,
    "a live answer on a replaced record": 410,
    renewal: notSent,
    "renewal of a busy account": notSent,
    "sign-in": 403,
    readiness: true,
  },
  silent: {
    request: true,
    "a live answer on a replaced record": 410,
    renewal: notSent,
    "renewal of a busy account": notSent,
    "sign-in": 403,
    readiness: true,
  },
  unknown: {
    request: true,
    "a live answer on a replaced record": 200,
    renewal: "swapped",
    "renewal of a busy account": busy,
    "sign-in": 200,
    readiness: true,
  },
};

const isState = (name: string): name is State => name in states;
const isQuestion = (name: string): name is Question => name in questions;
const cells = Object.keys(states)
  .filter(isState)
  .flatMap((state) =>
    Object.keys(questions)
      .filter(isQuestion)
      .map((question) => ({ state, question, answer: table[state][question] }))
  );

test.each(cells)(
  "the store is $state, asked is $question",
  async ({ state, question, answer }) => {
    const given = await run(
      Effect.gen(function* cell() {
        const store = countingStore(accounts);
        const pool = yield* openWriter(accounts, store);
        if (state === "unknown") {
          yield* pool.inventory;
        } else {
          assert.equal(yield* pool.ready, true);
          yield* pool.inventory;
          yield* pass(46 * minute);
          states[state](store);
          yield* pool.ready;
          yield* pass(15_000);
          yield* pool.ready;
        }
        const before = store.total();
        const said = yield* questions[question](pool, store);
        // In doubt it tries a read now and then: vault-not-understood.test.ts.
        if (!["fine", "unknown", "silent", "not_understood"].includes(state)) {
          assert.equal(store.total(), before, "the store was asked");
        }
        return said;
      }).pipe(Effect.scoped, Effect.provide(TestClock.layer()))
    );
    assert.equal(given, answer);
  }
);
