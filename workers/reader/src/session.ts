// One wide event for a read across the calls that asked for it: a long read is started by one
// call and waited for by others, each a trace of its own. Every one of those calls' events
// points at this session, and the session's event says how the read ended (`reader.outcome`:
// success, failure, or stopped when the worker was stopped under it) and how many calls asked.
// It is kept in iii's state worker. A read the worker did not get to end, because the process
// was killed, leaves its session open: it comes out as idle, with no outcome.
import type { Effect } from "effect";
import { defineSession } from "iii-effect";

// Longer than the longest a read may be set to take (`mediaTimeoutMinutes` is at most two
// hours), so a read nobody polls is not ended under it.
export const readingSession = defineSession({
  idle: "3 hours",
  name: "reading",
});

/** What touching the session needs: the layer that keeps this process's sessions. */
export type ReadingSessions = Effect.Services<
  ReturnType<typeof readingSession.close>
>;
