import assert from "node:assert/strict";

import { Effect, Layer, Ref, Schema, Stream } from "effect";
import {
  call,
  CallFailed,
  eventText,
  memoryState,
  serve,
  testLayer,
  waitFor,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { claimNamespace } from "iii-effect/private-state";

import { list, onTurn } from "../src/contracts.ts";
import { listLive } from "../src/list.ts";
import { settings } from "../src/settings.ts";
import {
  ENDED,
  onTurnLive,
  STARTED,
  turnsNoted,
  Unwritten,
} from "../src/turns.ts";

export const sources = [
  "github::pr::checks",
  "github::pr::list",
  "github::pr::view",
  "harness::needs-you::list",
  "session::list",
];
const HOUR = 3_600_000;
/** What no answer, wide event or record may hold. */
export const content = "omitted text";
export const iso = (at: number) => new Date(at).toISOString();

/** Yesterday, as every test asks for it: a day that ended an hour ago. */
export const to = Date.now() - HOUR;
export const from = to - 24 * HOUR;
/** A moment of that day. */
export const at = (minutes: number) => from + minutes * 60_000;

export const chat = {
  session_id: "one",
  title: "Repair the lamp",
  updated_at: at(10),
  status: "done",
  harness: "claude-code",
  metadata: { surface: "console" },
  draft: content,
  description: content,
};
export const need = {
  id: "ny_q_3_two.q",
  kind: "question",
  root_session_id: "two",
  since_ms: at(20),
  harness: "codex",
  title: "Plan the trip",
  summary: content,
};
export const turn = {
  session_id: "one",
  turn_id: "t_1",
  status: "completed",
  terminal: true,
  timestamp: at(10),
  open_asks: 0,
  result: content,
  message_preview: content,
};
export const pull = {
  number: 1,
  author: { login: "bot" },
  state: "OPEN",
  createdAt: iso(at(50)),
  updatedAt: iso(at(60)),
  title: content,
};
export const merged = {
  ...pull,
  number: 2,
  state: "MERGED",
  createdAt: iso(0),
  mergedAt: iso(at(70)),
  body: content,
};

const Request = Schema.Struct({
  cursor: Schema.optionalKey(Schema.String),
  number: Schema.optionalKey(Schema.Int),
});
const decode = Schema.decodeUnknownSync(Request);
type Fixture = (input: typeof Request.Type) => Schema.Json | undefined;
export type Fixtures = Record<string, Fixture>;
const defaults = {
  "session::list": () => ({ sessions: [chat] }),
  "harness::needs-you::list": () => ({ items: [], revision: 1 }),
  "github::pr::list": () => ({ value: [] }),
  "github::pr::view": () => ({ value: merged }),
  "github::pr::checks": () => ({ value: [] }),
} satisfies Fixtures;

const swapped = Schema.decodeUnknownSync(
  Schema.Struct({ swapped: Schema.Boolean })
);
const accessors = ["get", "list", "compare-and-set"].map(
  (name) => `agent-activity::state::${name}`
);
const HEARD = { key: "listening", scope: "agent-activity.heard" };

const theDay = { from: iso(from), to: iso(to) };

/** One engine: what the worker keeps stays while workers come and go on it. */
export const engine = (overrides: Fixtures = {}, hasGithub = false) => {
  const kept = memoryState();
  const calls: string[] = [];
  const events: Parameters<typeof eventText>[0][number][] = [];
  const observed: string[] = [];
  const order: string[] = [];
  const fixtures = new Map<string, Fixture>(
    Object.entries({ ...defaults, ...overrides })
  );
  let isStateAway = false;
  let isReconnecting = false;
  const unwritten = Effect.runSync(Unwritten.make);
  const worker = Layer.suspend(() =>
    serve(listLive, onTurnLive).pipe(
      Layer.provide(
        settings.of({
          maximumHours: 48,
          github: hasGithub ? [{ repo: "sample/project", author: "bot" }] : [],
        })
      ),
      Layer.provideMerge(Layer.succeed(Unwritten, unwritten)),
      Layer.provideMerge(
        testLayer({
          name: "agent-activity",
          onEvent: (event) => {
            events.push(event);
          },
          reconnects: Stream.suspend(() =>
            isReconnecting ? Stream.succeed(undefined) : Stream.never
          ),
          onObserve: ({ source }) => {
            observed.push(source.function_id);
          },
          state: (id, payload) => {
            if (id === claimNamespace.id) {
              return {
                value: {
                  claimed: true,
                  functions: accessors,
                  scopes: ["agent-activity.turns", "agent-activity.heard"],
                },
              };
            }
            const answer = accessors.includes(id)
              ? kept(id.replace("agent-activity::", ""), payload)
              : undefined;
            return answer !== undefined && id.endsWith("compare-and-set")
              ? {
                  value: { ...swapped(answer.value), durable: true },
                }
              : answer;
          },
          intercept: ({ functionId, payload }, proceed) => {
            if (functionId === "agent-activity::state::get") {
              order.push(isStateAway ? "away" : "notes");
            }
            if (functionId === "session::list") {
              order.push("list");
            }
            if (functionId.startsWith("agent-activity::state::")) {
              return isStateAway
                ? Effect.fail(
                    new CallFailed({ functionId, code: "TIMEOUT", message: "" })
                  )
                : proceed;
            }
            if (functionId.startsWith("agent-activity::")) {
              return proceed;
            }
            // iii-effect's own question, soon after a worker connects: whose functions these are.
            if (functionId === "engine::functions::list") {
              return Effect.succeed({ functions: [] });
            }
            calls.push(functionId);
            const answer = fixtures.get(functionId)?.(decode(payload));
            return answer === undefined
              ? Effect.fail(
                  new CallFailed({
                    functionId,
                    code: "TIMEOUT",
                    message: content,
                  })
                )
              : Effect.succeed(answer);
          },
        })
      )
    )
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, IIIWorker | Unwritten>
  ) => await Effect.runPromise(effect.pipe(Effect.provide(worker)));
  const gaps = () => {
    const { value } = kept("state::get", HEARD) ?? {};
    return Schema.decodeUnknownSync(
      Schema.Struct({
        gaps: Schema.Array(Schema.Struct({ from: Schema.Int, to: Schema.Int })),
      })
    )(value).gaps;
  };
  const has = (key: string) =>
    JSON.stringify(kept("state::get", { key, scope: "agent-activity.turns" }));
  return {
    calls,
    events,
    observed,
    order,
    has,
    gaps,
    set: (id: string, fixture: Fixture) => {
      fixtures.set(id, fixture);
    },
    stateAway: (away: boolean) => {
      isStateAway = away;
    },
    /** As if the worker listened from `since` until now, but for `missed`. */
    listenedSince: (
      since: number,
      missed: readonly { from: number; to: number }[] = [],
      alive = Date.now()
    ) => {
      kept("state::set", {
        ...HEARD,
        value: { since, before: alive - 60_000, alive, gaps: missed },
      });
      Effect.runSync(Ref.set(unwritten.doubt, undefined));
    },
    /** As if the process ended: what it had not written is in no memory any more. */
    dies: () => {
      Effect.runSync(
        Ref.set(unwritten.doubt, { since: Number.POSITIVE_INFINITY })
      );
    },
    /** The worker starts on this engine and stops again. */
    start: async () => {
      await run(Effect.scoped(Layer.build(turnsNoted)).pipe(Effect.asVoid));
    },
    /** The worker runs until `done`; `isBack` says that its connection was lost and came back. */
    runUntil: async (what: string, done: () => boolean, isBack = false) => {
      isReconnecting = isBack;
      await run(
        Effect.scoped(
          Layer.build(turnsNoted).pipe(Effect.andThen(waitFor(what, done)))
        )
      );
    },
    /** The harness says a turn began, or how it ended; `observer` is who the engine delivers it for. */
    begins: async (began: Partial<typeof turn>) => {
      const { status: _s, terminal: _t, open_asks: _o, ...start } = turn;
      return await run(
        call(
          onTurn,
          { output: { ...start, ...began } },
          { metadata: { __test_observer: STARTED } }
        )
      );
    },
    ends: async (
      ended: Partial<typeof turn> & {
        parent?: Schema.Json;
        parent_session_id?: string;
      },
      observer = ENDED
    ) =>
      await run(
        call(
          onTurn,
          { output: { ...turn, ...ended } },
          { metadata: { __test_observer: observer } }
        )
      ),
    ask: async (window = theDay) => {
      const result = await run(Effect.result(call(list, window)));
      // Outside the handler, so that even a failure it caught fails this test.
      assert.deepEqual(
        calls.filter((id) => !sources.includes(id)),
        []
      );
      assert.ok(!eventText(events).includes(content));
      assert.ok(!JSON.stringify(result).includes(content));
      return result;
    },
  };
};

/** The day as asked on an engine whose worker listened long before it. */
export const read = async (overrides: Fixtures = {}, hasGithub = false) => {
  const made = engine(overrides, hasGithub);
  made.listenedSince(from - 25 * HOUR);
  const result = await made.ask();
  assert.equal(result._tag, "Success");
  return { ...result.success, calls: made.calls };
};
