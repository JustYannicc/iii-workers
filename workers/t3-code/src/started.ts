// Threads iii's agents start in T3. Each one uses the accounts behind T3's agents, so an agent that
// goes round in circles is stopped by a number, and a thread says who started it.
import { Clock, Effect, Option, Schema, Semaphore } from "effect";
import { call, CurrentInvocation, saidOnce } from "iii-effect";
import { stateGet, stateSet } from "iii-effect/state";

import { chatAbout } from "./chat/stock.ts";
import { TooManyThreads } from "./failures.ts";
import { settings } from "./settings.ts";
import type { T3List } from "./t3/list.ts";

const DAY = 86_400_000;
/** A thread T3 has just taken may not be in its list yet. */
const FRESH = 60_000;

const SLOT = { key: "by-agents", scope: "t3-code-started" };

const Started = Schema.Array(
  Schema.Struct({ at: Schema.Finite, thread: Schema.String })
);
const readStarted = Schema.decodeUnknownOption(Started);
type Record = typeof Started.Type;

/** Through these an agent calls: iii's own harness, and the doors for agents outside. */
const AGENTS = new Set(["harness", "mcp-apps", "mcp-server"]);

/**
 * Through these a person calls, or a schedule: a page of the console, the command line, and iii's
 * cron, whose ticks can come from the engine itself. Everyone else is counted: an agent's script or
 * workflow comes as another worker.
 */
const UNCOUNTED = /^(?:ade|browser:[\w-]+|cron|iii-cli:call|iii-engine)$/u;

const Marked = Schema.Struct({ __harness_session: Schema.String });
const readMark = Schema.decodeUnknownOption(Marked);

/** Who asks for a thread: an agent or another worker, and the chat it asks from. */
export const asker = Effect.gen(function* asking() {
  const invocation = yield* CurrentInvocation;
  const worker = invocation?.caller?.worker;
  const session = Option.getOrUndefined(readMark(invocation?.metadata));
  return {
    isAgent: worker !== undefined && AGENTS.has(worker),
    isCounted: worker === undefined || !UNCOUNTED.test(worker),
    session: worker === "harness" ? session?.__harness_session : undefined,
    worker,
  };
});
type Asker = Effect.Success<typeof asker>;

/** The line under the first message that says where the thread comes from. */
export const signature = ({ isAgent, isCounted, session, worker }: Asker) =>
  Effect.gen(function* signing() {
    if (worker === undefined) {
      return "";
    }
    if (!isCounted) {
      return "\n\n(Started from iii.)";
    }
    if (!isAgent) {
      return `\n\n(Started from iii by ${worker}.)`;
    }
    if (session === undefined) {
      return "\n\n(Started from iii by an agent.)";
    }
    const chat = yield* call(chatAbout, { session_id: session }).pipe(
      // Without its title the chat is still named by its id.
      Effect.orElseSucceed(() => null)
    );
    const title = chat?.meta.title ?? "";
    return `\n\n(Started from iii by an agent, in the chat ${title === "" ? session : `“${title}”`}.)`;
  });

const one = Semaphore.makeUnsafe(1);

const isRunning = (list: T3List, now: number) => (row: Record[number]) => {
  const thread = list.threads.get(row.thread);
  return thread === undefined
    ? now - row.at < FRESH
    : thread.activeRunId !== null;
};

/**
 * Runs `start` if iii's agents may have one more thread, and counts the thread, which T3 will know
 * as `threadId`.
 */
export const counted = <A, E extends { readonly _tag: string }, R>(
  list: T3List,
  threadId: string,
  start: Effect.Effect<A, E, R>
) =>
  one.withPermits(1)(
    Effect.gen(function* counting() {
      const now = yield* Clock.currentTimeMillis;
      const { agent_threads_daily, agent_threads_running } =
        yield* settings.get;
      const kept = Option.getOrElse(
        readStarted(yield* call(stateGet, SLOT)),
        (): Record => []
      ).filter(({ at }) => now - at < DAY);
      if (kept.some(({ thread }) => thread === threadId)) {
        // The same request again: it starts nothing, so no number stands against it.
        return yield* start;
      }
      const running = kept.filter(isRunning(list, now)).length;
      if (running >= agent_threads_running) {
        return yield* new TooManyThreads({
          limit: agent_threads_running,
          of: "running",
        });
      }
      if (kept.length >= agent_threads_daily) {
        return yield* new TooManyThreads({
          limit: agent_threads_daily,
          of: "today",
        });
      }
      const write = (value: Record) => call(stateSet, { ...SLOT, value });
      // Counted before it starts: one that cannot be counted does not start, and one T3 may have
      // taken stays counted.
      yield* write([...kept, { at: now, thread: threadId }]);
      return yield* start.pipe(
        Effect.tapError(({ _tag }) =>
          _tag === "T3Refused"
            ? write(kept).pipe(
                saidOnce("taking back a thread that did not start")
              )
            : Effect.void
        )
      );
    })
  );
