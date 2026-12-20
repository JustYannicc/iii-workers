import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, CallFailed, serve, testLayer } from "iii-effect";

import { list } from "../src/contracts.ts";
import { listLive } from "../src/list.ts";
import { settings } from "../src/settings.ts";

export const sources = [
  "approval::list-pending",
  "github::pr::checks",
  "github::pr::list",
  "github::pr::view",
  "harness::ask::list",
  "harness::observers::list",
  "session::list",
];

const window = { from: 1000, to: 10_000 };
const content = "omitted text";
export const iso = (at: number) => new Date(at).toISOString();
export const session = {
  session_id: "one",
  updated_at: 1000,
  status: "done",
  draft: content,
};
export const approval = {
  session_id: "two",
  turn_id: "turn",
  function_call_id: "call",
  pending_at: 2000,
  arguments_excerpt: content,
};
export const question = {
  session_id: "three",
  turn_id: "turn",
  question_id: "question",
  state: "open",
  asked_at: 3000,
  questions: [content],
};
export const report = {
  observer_id: "cr_1",
  created_at: 4000,
  function_id: "harness::child-report",
  args: { report: "all", session_id: "child", name: content },
  once: true,
  fires: 0,
};
export const pull = {
  number: 1,
  author: { login: "bot" },
  state: "OPEN",
  createdAt: iso(5000),
  updatedAt: iso(6000),
  title: content,
  url: content,
};
export const merged = {
  ...pull,
  number: 2,
  state: "MERGED",
  createdAt: iso(0),
  mergedAt: iso(7000),
  body: content,
};
const pending = {
  bucket: "pending",
  startedAt: iso(6000),
  completedAt: null,
  link: content,
};
const failed = {
  bucket: "fail",
  startedAt: iso(5000),
  completedAt: iso(8000),
  description: content,
};

const Request = Schema.Struct({
  state: Schema.optionalKey(Schema.String),
  cursor: Schema.optionalKey(Schema.String),
  session_id: Schema.optionalKey(Schema.String),
});
const decode = Schema.decodeUnknownSync(Request);
type Fixture = (input: typeof Request.Type) => Schema.Json | undefined;
type Fixtures = Record<string, Fixture>;
const defaults = {
  "session::list": () => ({
    sessions: [
      session,
      {
        ...session,
        session_id: "broken",
        updated_at: 9000,
        status: "error",
        status_reason: content,
      },
      { ...session, session_id: "four", updated_at: 4000 },
    ],
  }),
  "approval::list-pending": () => ({ pending: [approval] }),
  "harness::ask::list": ({ state }) => ({
    entries: state === "open" ? [question] : [],
  }),
  "harness::observers::list": (input) => ({
    observers: input.session_id === "four" ? [report] : [],
  }),
  "github::pr::list": () => ({ value: [pull, merged] }),
  "github::pr::view": () => ({ value: merged }),
  "github::pr::checks": () => ({ value: [pending, failed] }),
} satisfies Fixtures;

export const run = async (
  overrides: Fixtures = {},
  interval = window,
  enabled = true
) => {
  const calls: string[] = [];
  const events: unknown[] = [];
  const fixtures = new Map<string, Fixture>(
    Object.entries({ ...defaults, ...overrides })
  );
  const worker = serve(listLive).pipe(
    Layer.provide(
      settings.of({
        maximumHours: 1,
        github: enabled ? [{ repo: "sample/project", author: "bot" }] : [],
      })
    ),
    Layer.provideMerge(
      testLayer({
        name: "agent-activity",
        onEvent: (event) => {
          events.push(event);
        },
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId === list.id) {
            return proceed;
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
  );
  const result = await Effect.runPromise(
    Effect.result(call(list, interval)).pipe(Effect.provide(worker))
  );
  // Assert outside the handler so even a caught failure fails this test.
  assert.deepEqual(
    calls.filter((id) => !sources.includes(id)),
    []
  );
  assert.ok(!JSON.stringify({ events, result }).includes(content));
  return { calls, result };
};

export const read = async (overrides: Fixtures = {}, enabled = true) => {
  const { calls, result } = await run(overrides, window, enabled);
  assert.equal(result._tag, "Success");
  return { ...result.success, calls };
};
