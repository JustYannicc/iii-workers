// When the next pass over the usage records starts after one that failed. The
// pool refuses every new request until a pass goes well, so a database that
// was only away for a moment must not cost the full pause.
import { Cause, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { PrivateSqlError } from "iii-effect-adapters/private-sql";
import { LedgerError } from "ledger/ingest";

import { unreachable } from "../routing/outage.ts";

const pause = Effect.sleep(5000);
// A pass can be what takes the database down. Then it gets its pause too.
const maxEarly = 3;

// The storage boundaries hide which fault it was. Only these can be an outage.
const unexplained = (cause: Cause.Cause<unknown>) => {
  const [only] = cause.reasons;
  if (
    cause.reasons.length !== 1 ||
    only === undefined ||
    !Cause.isFailReason(only)
  ) {
    return false;
  }
  const { error } = only;
  return error instanceof PrivateSqlError
    ? error.reason === "unavailable" || error.reason === "unknown"
    : error instanceof LedgerError && error.reason === "incomplete";
};

type Answer = "answers" | "away" | "refuses" | "silent";
const ask = SqlClient.SqlClient.use((sql) => sql`SELECT 1`).pipe(
  Effect.matchCause({
    onFailure: (cause): Answer => (unreachable(cause) ? "away" : "refuses"),
    onSuccess: (): Answer => "answers",
  }),
  Effect.timeoutOrElse({
    duration: 1000,
    orElse: () => Effect.succeed<Answer>("silent"),
  })
);
// About as long as the pause. A slow database can still serve a pass, which
// has far more patience than this question.
const maxSilent = 4;

// Four times a second at first, like a booking, and after 60 times once a second.
const untilBack = Effect.gen(function* waitForDatabase() {
  let asked = 0;
  let silent = 0;
  let answer = yield* ask;
  while (answer === "away" || answer === "silent") {
    silent = answer === "silent" ? silent + 1 : 0;
    if (silent === maxSilent) {
      break;
    }
    yield* Effect.sleep(asked < 60 ? 250 : 1000);
    asked += 1;
    answer = yield* ask;
  }
  return { answer, wasAway: asked > 0 };
});

/** Waits until the next pass may start. One per writer. */
export const nextPass = () => {
  // Passes that started without the pause since the last one that went well.
  let early = 0;
  return {
    afterSuccess: Effect.suspend(() => {
      early = 0;
      return Effect.sleep(1000);
    }),
    afterFailure: (cause: Cause.Cause<unknown>) =>
      Effect.gen(function* waitForNext() {
        if (early >= maxEarly || !unexplained(cause)) {
          return yield* pause;
        }
        const { answer, wasAway } = yield* untilBack;
        if (answer === "silent") {
          return;
        }
        // The outage can be over before anybody asks, so the first failure gets
        // one more pass. A second one without an outage is another fault.
        if (answer === "refuses" || (!wasAway && early > 0)) {
          return yield* pause;
        }
        early += 1;
      }),
  };
};
