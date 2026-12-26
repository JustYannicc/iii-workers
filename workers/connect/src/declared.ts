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

import { membersOf, namedAccount, suiteOf } from "./accounts.ts";
import {
  declaredStatus,
  registerService,
  replaceConsent,
} from "./contracts.ts";
import { DeclaredAttempts } from "./declared-attempts.ts";
import { syncDeclared } from "./declared-copies.ts";
import { copies, leftOf } from "./declared-copy-records.ts";
import { oneChange } from "./declared-copy-writes.ts";
import { deliveriesFor, takeOverDeliveries } from "./declared-deliveries.ts";
import { Declared, declaredOwners, Declaring } from "./declared-entries.ts";
import type { Judged, Outcome, Taken } from "./declared-entries.ts";
import { copyNameOf } from "./declared-gate.ts";
import { listedWorkers, ownerState } from "./declared-rows.ts";
import { fromSaid, signInFailed } from "./failures.ts";
import { nameOf, say, sayingOf } from "./said.ts";
import { releaseUndeclared } from "./service-owners.ts";
import { registerServiceLive } from "./services.ts";
import { findForStart } from "./start-service.ts";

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
      // Connect itself says who the owner is, from the declaration.
      recognised: Effect.succeed("recognised" as const),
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
 * One entry the judge took: refused when deliveries a person allowed stand in its way, else
 * registered, and those of its own that are already its copy handed over.
 */
const registerTaken = Effect.fnUntraced(function* registerTaken(taken: Taken) {
  // A declaration joins no suite another service already holds, unless the file declares them all.
  const declarations = yield* Declared;
  const named = new Set(declarations.entries.map(({ id }) => id));
  const suite = taken.entry.description.suite?.id ?? taken.id;
  const others = (yield* membersOf(suite)).filter(({ id }) => !named.has(id));
  if (others.length > 0) {
    return { reason: "suite_shared" } satisfies Outcome;
  }
  const found = yield* deliveriesFor(taken.entry.description, taken.handover);
  if ("reason" in found) {
    return { reason: found.reason } satisfies Outcome;
  }
  const outcome = yield* registerOne(taken);
  if (outcome.reason === undefined && taken.handover !== undefined) {
    yield* oneChange(
      takeOverDeliveries(taken.id, taken.handover, found.handed, found.done)
    );
  }
  return outcome;
});

/**
 * At start: register every entry the judge took, say each refusal once, then make the copies
 * current and take back those of entries no longer declared.
 */
export const registerDeclared = Effect.gen(function* registerDeclared() {
  const declarations = yield* Declared;
  yield* sayOnChange(
    "CONNECT_DESCRIPTIONS_FILE",
    declarations.file === "unreadable"
      ? "missing, or not JSON of { services: [...] }; what was declared before is held as it is"
      : undefined
  );
  // The owners an entry gone from the file set go with it: only on a file that read cleanly, so a
  // file missing or broken takes nothing back.
  if (declarations.file === "read") {
    yield* releaseUndeclared(
      new Set(
        declarations.entries.flatMap(({ id }) => (id === null ? [] : [id]))
      )
    );
  }
  for (const judged of declarations.entries) {
    const taken = asTaken(judged);
    const outcome: Outcome =
      taken === undefined || judged.reason !== undefined
        ? { reason: judged.reason ?? "entry_unreadable" }
        : yield* registerTaken(taken);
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
    // Copies left under a name a declaration moved away from, by service: a count, never a name.
    const leftovers = new Map<string, number>();
    for (const copy of yield* copies.list) {
      const left = leftOf(copy).length;
      if (left > 0) {
        leftovers.set(copy.service, (leftovers.get(copy.service) ?? 0) + left);
      }
    }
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
      if (judged.entry?.deliver_on_allow !== undefined) {
        line.deliver = "on_allow";
      }
      if (judged.id !== null && declarations.workerRefused.has(judged.id)) {
        line.worker_refused = true;
      }
      const refusedInto =
        judged.id === null
          ? undefined
          : declarations.suiteRefused.get(judged.id);
      if (refusedInto !== undefined) {
        line.suite_refused = [...refusedInto].toSorted();
      }
      const left = judged.id === null ? undefined : leftovers.get(judged.id);
      if (left !== undefined) {
        line.leftover_copies = left;
      }
      return line;
    });
    // A file that did not read names nothing: what a declaration took before is held, and said so.
    const held: Line[] = [];
    if (declarations.file !== "read") {
      for (const each of yield* declaredOwners.list) {
        const line: Line = {
          id: each.service,
          outcome: "refused",
          owner: each.worker,
          owner_running: ownerRunning(
            { id: each.service, index: -1, owner: each.worker },
            listed
          ),
          reason: "file_unreadable",
        };
        const refusedInto = declarations.suiteRefused.get(each.service);
        if (refusedInto !== undefined) {
          line.suite_refused = [...refusedInto].toSorted();
        }
        held.push(line);
      }
    }
    log.set({
      connect: { declared: services.length, file: declarations.file },
    });
    return { file: declarations.file, services: [...services, ...held] };
  })
);

/**
 * A consent to replace the key someone else keeps where one account's copy goes, for connect's own
 * page: bound to that copy's name, used once by the paste or sign-in that presents it.
 */
export const replaceConsentLive = implement(replaceConsent, (input) =>
  Effect.gen(function* replaceConsentHandler() {
    const log = yield* EvlogLogger;
    const service = yield* findForStart(input.service);
    log.set({ connect: { consent: service.id } });
    // The copy goes under the stored name, also where the account was named by its title.
    const named =
      input.account === undefined
        ? Option.none()
        : yield* namedAccount(suiteOf(service), input.account);
    const name = yield* copyNameOf(
      service,
      Option.isSome(named) ? named.value.account : input.account
    );
    if (Option.isNone(name)) {
      return yield* signInFailed(
        "not_set_up",
        say("declared.no-copy", { service: nameOf(service) })
      );
    }
    const consent = yield* (yield* DeclaredAttempts).consent(
      service.id,
      name.value
    );
    return { consent };
  })
);
