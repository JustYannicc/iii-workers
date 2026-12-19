// What connect does with the services whoever runs the engine declares (declared-entries.ts):
// at start, each entry the file's judge took is registered through connect::services::register's
// own handler, as its owner would register it, so a declared description gets every check a
// registered one gets; then the copies are made current or taken back (declared-copies.ts). A
// refused entry is said once in connect's log, by its code, and stops nothing else.
// `connect::declared::status` answers where each entry stands, for whoever runs the engine.
import { Effect, Exit, Option } from "effect";
import {
  CurrentInvocation,
  EvlogLogger,
  implement,
  sayOnChange,
} from "iii-effect";

import { declaredStatus, registerService } from "./contracts.ts";
import { syncDeclared } from "./declared-copies.ts";
import { Declared, Declaring } from "./declared-entries.ts";
import type { Judged, Outcome, Taken } from "./declared-entries.ts";
import { listedWorkers, ownerState } from "./declared-rows.ts";
import { fromSaid } from "./failures.ts";
import { sayingOf } from "./said.ts";
import { registerServiceLive } from "./services.ts";

/** How an entry is said in connect's log: its place and id, never its description or a secret. */
const entryName = ({ id, index }: Judged) =>
  `Declared service ${index + 1}${id === null ? "" : ` (${id})`}`;

/** What a refusal is said as: its code, and the phrase's id for a refused description. */
const said = (outcome: Outcome): string | undefined =>
  outcome.reason === undefined
    ? undefined
    : `refused: ${outcome.reason}${outcome.phrase === undefined ? "" : ` (${outcome.phrase})`}`;

/** Register one entry's description as its owner would, through register's own handler. */
const registerOne = (judged: Taken) =>
  registerServiceLive.handler(judged.entry.description).pipe(
    Effect.provideService(CurrentInvocation, {
      caller: {
        function: undefined,
        invocation: undefined,
        worker: judged.owner,
      },
      functionId: registerService.id,
      invocationId: `declared-${judged.index}`,
      within: undefined,
    }),
    Effect.provideService(Declaring, true),
    Effect.exit,
    Effect.map((exit): Outcome => {
      if (Exit.isSuccess(exit)) {
        return {};
      }
      const failure = exit.cause.reasons.find(
        (reason) => reason._tag === "Fail"
      );
      return failure?._tag === "Fail" &&
        failure.error._tag === "ServiceRejected"
        ? {
            phrase: sayingOf(fromSaid(failure.error)).id,
            reason: "description_refused",
          }
        : { reason: "description_refused" };
    })
  );

/** An entry read as one, whatever the judge said of it. */
const asTaken = (judged: Judged): Taken | undefined =>
  judged.entry === undefined
    ? undefined
    : {
        ...judged,
        entry: judged.entry,
        id: judged.entry.description.id,
        owner: judged.entry.owner,
      };

/**
 * At start: register every entry the judge took, say each refusal once, then make the copies
 * current and take back those of entries no longer declared.
 */
export const registerDeclared = Effect.gen(function* registerDeclared() {
  const declarations = yield* Declared;
  yield* sayOnChange(
    "CONNECT_DESCRIPTIONS_FILE",
    declarations.file === "unreadable"
      ? "not JSON of { services: [...] }; nothing is declared"
      : undefined
  );
  for (const judged of declarations.entries) {
    const taken = asTaken(judged);
    const outcome: Outcome =
      taken === undefined || judged.reason !== undefined
        ? { reason: judged.reason ?? "entry_unreadable" }
        : yield* registerOne(taken);
    yield* Effect.sync(() => declarations.outcomes.set(judged.index, outcome));
    yield* sayOnChange(entryName(judged), said(outcome));
  }
  yield* syncDeclared();
});

const SAID_RUNNING = {
  not_running: "no",
  running: "yes",
  unknown: "unknown",
} as const;

/** Whether an entry's owner runs, as the status says it. */
const ownerRunning = (
  judged: Judged,
  listed: Effect.Success<typeof listedWorkers>
): "yes" | "no" | "unknown" => {
  const taken = asTaken(judged);
  if (taken !== undefined) {
    return SAID_RUNNING[ownerState(taken, listed)];
  }
  if (Option.isNone(listed)) {
    return "unknown";
  }
  return listed.value.some((worker) => worker.name === judged.owner)
    ? "yes"
    : "no";
};

/** One line of the status, filled one field at a time. */
type StatusLine = (typeof declaredStatus.output.Type)["services"][number];
type Line = { -readonly [K in keyof StatusLine]: StatusLine[K] };

export const declaredStatusLive = implement(declaredStatus, () =>
  Effect.gen(function* declaredStatusHandler() {
    const log = yield* EvlogLogger;
    const declarations = yield* Declared;
    const listed = yield* listedWorkers;
    const services = declarations.entries.map((judged) => {
      const outcome = declarations.outcomes.get(judged.index) ?? {
        reason: judged.reason ?? "not_registered_yet",
      };
      const line: Line = {
        id: judged.id,
        outcome: outcome.reason === undefined ? "accepted" : "refused",
        owner: judged.owner,
        owner_running: ownerRunning(judged, listed),
      };
      if (outcome.reason !== undefined) {
        line.reason = outcome.reason;
      }
      if (outcome.phrase !== undefined) {
        line.phrase = outcome.phrase;
      }
      if (judged.id !== null && declarations.workerRefused.has(judged.id)) {
        line.worker_refused = true;
      }
      return line;
    });
    log.set({
      connect: { declared: services.length, file: declarations.file },
    });
    return { file: declarations.file, services };
  })
);
