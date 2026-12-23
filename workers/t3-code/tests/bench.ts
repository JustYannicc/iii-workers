// What the tests of the chats share: a T3 thread a test changes, a T3 that answers with it, and the
// worker between that T3 and the stand-in of iii's harness.
import { Effect, Layer, Redacted, Stream } from "effect";
import type { Schema, Scope } from "effect";
import { call, serve, testLayer, waitFor } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { memoryState } from "iii-effect/state";

import {
  answerLive,
  cancelLive,
  chatDeletedLive,
  describeLive,
  modelsLive,
  steerLive,
  turnEndedLive,
  turnLive,
} from "../src/chat/agent.ts";
import { chatsLayer } from "../src/chat/chats.ts";
import { describeAgent } from "../src/chat/contracts.ts";
import { settings } from "../src/settings.ts";
import { socketAddress } from "../src/t3/address.ts";
import { t3Layer } from "../src/t3/t3.ts";
import type { harness } from "./harness.ts";
import { project, snapshot, thread } from "./stand-in.ts";
import type { Answer } from "./stand-in.ts";

type Row = Readonly<Record<string, Schema.Json>>;

const AT = "2026-12-23T12:00:00.000Z";

/** A T3 thread this test changes: it answers as a snapshot and is sent on as events. */
export const thread3 = (id: string) => {
  const runs = new Map<string, Row>();
  const items = new Map<string, Row>();
  /** What T3 says of the thread itself. */
  const about = new Map<string, Schema.Json>([["title", "A thread"]]);
  let ordinal = 0;
  const run = (
    name: string,
    status: string,
    userMessageId: string,
    more: Row = {}
  ) => {
    const row = {
      id: name,
      ordinal: runs.size + 1,
      status,
      userMessageId,
      ...more,
    };
    runs.set(name, { ...row, ordinal: runs.get(name)?.ordinal ?? row.ordinal });
    return { payload: row, type: "run.updated" };
  };
  const item = (name: string, runId: string, more: Row) => {
    ordinal += 1;
    const row = {
      id: name,
      ordinal,
      providerTurnId: "turn-1",
      runId,
      status: "completed",
      title: null,
      updatedAt: AT,
      ...more,
    };
    items.set(name, { ...row, ordinal: items.get(name)?.ordinal ?? ordinal });
    return { payload: items.get(name) ?? row, type: "turn-item.updated" };
  };
  return {
    about: (more: Row) => {
      for (const [name, value] of Object.entries(more)) {
        about.set(name, value);
      }
      return {
        payload: Object.fromEntries(about),
        type: "thread.metadata-updated",
      };
    },
    id,
    item,
    run,
    says: (name: string, runId: string, text: string, streaming = false) =>
      item(name, runId, {
        messageId: name,
        streaming,
        text,
        type: "assistant_message",
      }),
    snapshot: () => ({
      kind: "snapshot",
      projection: {
        providerSessions: [
          { capabilities: { turns: { supportsActiveSteering: true } } },
        ],
        runs: [...runs.values()],
        thread: Object.fromEntries(about),
        turnItems: [...items.values()],
      },
      snapshotSequence: 1,
    }),
    writes: (messageId: string, runId: string, text: string, more: Row = {}) =>
      item(`item-${messageId}`, runId, {
        createdBy: "user",
        messageId,
        text,
        type: "user_message",
        ...more,
      }),
  };
};
export type Thread3 = ReturnType<typeof thread3>;

export const listed = ({ id }: Thread3, activeRunId: string | null) => ({
  ...thread,
  activeRunId,
  id,
  lastVisitedAt: null,
  status: activeRunId === null ? "completed" : "running",
  updatedAt: new Date().toISOString(),
});

/** T3 with `threads`, the first of them working on `activeRunId`. */
export const answering =
  (threads: readonly Thread3[], activeRunId: () => string | null): Answer =>
  ({ payload, tag }) => {
    if (tag === "orchestration.subscribeShell") {
      return {
        stream: [
          snapshot(
            [project],
            threads.map((one) => listed(one, activeRunId()))
          ),
        ],
      };
    }
    if (tag === "orchestration.subscribeThread") {
      const wanted = threads.find(({ id }) =>
        JSON.stringify(payload).includes(JSON.stringify(id))
      );
      return { stream: wanted === undefined ? [] : [wanted.snapshot()] };
    }
    return tag === "orchestration.launchThread"
      ? { value: { resumed: false, threadId: "new" } }
      : { value: { sequence: 9 } };
  };

export const worker = (
  url: string,
  stock: ReturnType<typeof harness>,
  state: ReturnType<typeof memoryState>,
  name = "harness",
  /** Each is one time iii comes back after it was away. */
  reconnects: Stream.Stream<void> = Stream.never
) =>
  serve(
    describeLive,
    modelsLive,
    turnLive,
    steerLive,
    cancelLive,
    answerLive,
    chatDeletedLive,
    turnEndedLive,
    ...stock.live
  ).pipe(
    Layer.provide(chatsLayer),
    Layer.provide(
      t3Layer({
        address: socketAddress(url),
        token: Effect.succeed(Redacted.make("good")),
      })
    ),
    Layer.provide(
      settings.of({
        agent_threads_daily: 20,
        agent_threads_running: 5,
        model: "",
        project: "",
        provider: "",
        shown_days: 7,
        shown_threads: 40,
        token: "secret://T3",
      })
    ),
    // Calls made inside an invocation name this worker: the harness, as on an engine.
    Layer.provideMerge(
      testLayer({ caller: { worker: name }, name, reconnects, state })
    )
  );

/** Until T3's list has come: before that a message is answered with why it was not sent. */
export const ready = Effect.gen(function* untilReady() {
  const context = yield* Effect.context<IIIWorker>();
  yield* waitFor(
    "T3's list",
    call(describeAgent, {}).pipe(
      Effect.map(({ state }) => state === "ready"),
      Effect.orElseSucceed(() => false),
      Effect.provide(context)
    )
  );
});

export const run = async <A, E>(effect: Effect.Effect<A, E, Scope.Scope>) =>
  await Effect.runPromise(Effect.scoped(effect));

export const textsIn = (stock: ReturnType<typeof harness>, sessionId: string) =>
  [...(stock.sessions.get(sessionId)?.entries.values() ?? [])].map(
    ({ content, role }) =>
      `${role}: ${content.map(({ text }) => text ?? "").join("")}`
  );

export const statusIn = (
  stock: ReturnType<typeof harness>,
  sessionId: string
) => stock.sessions.get(sessionId)?.turn?.status;

export const dispatched = (t3: {
  readonly asked: readonly { payload: unknown; tag: string }[];
}) =>
  t3.asked
    .filter(({ tag }) => tag === "orchestration.dispatchCommand")
    .map(({ payload }) => payload);
