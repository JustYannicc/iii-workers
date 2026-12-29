// One project: read which of the needed APIs are on and switch on the rest, as the first connected
// account Google lets. An account that may not is passed over for the next.
import type { ServiceAccountRow } from "connect/contracts";
import { Clock, Duration, Effect, Option, Schedule, Schema } from "effect";

import type { ProjectApis } from "./apis.contracts.ts";
import { MOST_AT_ONCE, readEnabling, startEnabling } from "./enable.ts";
import type { Operation } from "./enable.ts";
import { STATES_PATH } from "./needed-apis.ts";
import { operationRefusal, RefusalFields, refusalOf } from "./refusal.ts";
import type { Refusal } from "./refusal.ts";
import { enabling, services } from "./service.ts";

/** How long one operation is waited for; one that takes longer is read again by the next look. */
const MOST_WAIT = Duration.seconds(20);
const POLL = Duration.seconds(2);
/**
 * What tells a 403 about the account from one about an API: whoever may change a project may switch
 * this one on, and asking for it where it is on already, as it is where Google answers, does nothing.
 */
const PROBE = ["serviceusage.googleapis.com"];

type Project = typeof ProjectApis.Type;
type Tried = Project["accounts"][number];

/** This account did nothing for the project: the next one is tried. */
class PassedOver extends Schema.TaggedError<PassedOver>()("PassedOver", {
  refusal: RefusalFields,
}) {}

/** How one request to switch APIs on ended. */
type Ended =
  | { readonly state: "on" | "pending" }
  | { readonly state: "refused"; readonly refusal: Refusal };

const endedAs = (operation: typeof Operation.Type): Ended => {
  if (operation.done !== true) {
    return { state: "pending" };
  }
  return operation.error === undefined
    ? { state: "on" }
    : { refusal: operationRefusal(operation.error), state: "refused" };
};

/** Waits for the operation, within MOST_WAIT. One that cannot be read goes on without us. */
const finish = Effect.fnUntraced(function* finish(
  account: string,
  started: typeof Operation.Type
) {
  if (started.done === true) {
    return endedAs(started);
  }
  const read = yield* readEnabling(account, started.name).pipe(
    Effect.repeat({
      schedule: Schedule.spaced(POLL),
      until: ({ done }) => done === true,
    }),
    Effect.delay(POLL),
    Effect.timeoutOption(MOST_WAIT),
    Effect.result
  );
  const last =
    read._tag === "Success"
      ? Option.getOrElse(read.success, () => started)
      : started;
  return endedAs(last);
});

/** Asks Google to switch these on. Answers what to wait for, or that it was refused. */
const begin = (account: string, project: string, apis: readonly string[]) =>
  startEnabling(account, project, apis).pipe(
    Effect.match({
      onFailure: (failure): Effect.Effect<Ended> =>
        Effect.succeed({ refusal: refusalOf(failure), state: "refused" }),
      onSuccess: (operation) => finish(account, operation),
    })
  );

const switchOn = (account: string, project: string, apis: readonly string[]) =>
  begin(account, project, apis).pipe(Effect.flatten);

const States = Schema.Struct({
  services: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: Schema.String, state: Schema.String }))
  ),
});

const unreadOrPassedOver = (refusal: Refusal) =>
  refusal.kind === "refused" || refusal.kind === "not_allowed"
    ? Effect.succeed(undefined)
    : Effect.fail(new PassedOver({ refusal }));

/**
 * The APIs that are on in the project; undefined when Google refuses to say. That is no word on
 * what the account may change (one name in the list can be what it refuses), so what is needed is
 * asked for all the same, and the answer to that decides.
 */
const readOn = (account: string, project: string) =>
  services
    .send({
      account,
      method: "GET",
      params: { project },
      path: STATES_PATH,
      // Google's own: only these, not each API's quotas and documentation.
      query: { fields: "services(name,state)" },
    })
    .pipe(
      services.as(States),
      Effect.map(
        ({ services: rows = [] }): ReadonlySet<string> | undefined =>
          new Set(
            rows
              .filter(({ state }) => state === "ENABLED")
              .map(({ name }) => name.slice(name.lastIndexOf("/") + 1))
          )
      ),
      Effect.mapError(refusalOf),
      Effect.catch(unreadOrPassedOver)
    );

interface Switched {
  readonly on: string[];
  readonly pending: string[];
  readonly refused: Project["refused"][number][];
}

const note = (switched: Switched, apis: readonly string[], ended: Ended) => {
  if (ended.state === "refused") {
    const { kind: _kind, ...why } = ended.refusal;
    switched.refused.push(...apis.map((api) => ({ api, ...why })));
  } else {
    switched[ended.state].push(...apis);
  }
};

/** Asks for each by itself, one after the other, then waits for all of them together. */
const oneByOne = Effect.fnUntraced(function* oneByOne(
  account: string,
  project: string,
  apis: readonly string[]
) {
  const waiting: Effect.Effect<
    { api: string; single: Ended },
    never,
    Effect.Services<ReturnType<typeof finish>>
  >[] = [];
  for (const api of apis) {
    const single = yield* begin(account, project, [api]);
    waiting.push(single.pipe(Effect.map((ended) => ({ api, single: ended }))));
  }
  return yield* Effect.all(waiting, { concurrency: "unbounded" });
});

/**
 * Switches on `missing`, a batch at a time. Google's batch is all or nothing, so one it refuses is
 * asked for one by one, unless the refusal is one that passes or is about the account itself.
 */
const switchOnAll = Effect.fnUntraced(function* switchOnAll(
  account: string,
  project: string,
  missing: readonly string[]
) {
  const switched: Switched = { on: [], pending: [], refused: [] };
  let mayChange = false;
  let refusedAll: Refusal | undefined;
  const batches = Array.from(
    { length: Math.ceil(missing.length / MOST_AT_ONCE) },
    (_, at) => missing.slice(at * MOST_AT_ONCE, (at + 1) * MOST_AT_ONCE)
  );
  for (const batch of batches) {
    const ended = yield* switchOn(account, project, batch);
    if (ended.state !== "refused") {
      mayChange = true;
      note(switched, batch, ended);
      continue;
    }
    const { refusal } = ended;
    if (refusal.kind === "sign_in_needed" && !mayChange) {
      return yield* new PassedOver({ refusal });
    }
    if (refusal.kind === "not_allowed" && !mayChange) {
      const probe = yield* switchOn(account, project, PROBE);
      if (probe.state === "refused" && probe.refusal.kind === "not_allowed") {
        return yield* new PassedOver({ refusal });
      }
      mayChange = probe.state !== "refused";
    }
    const splits = refusal.kind === "not_allowed" || refusal.kind === "refused";
    if (batch.length === 1 || !splits) {
      refusedAll ??= refusal;
      note(switched, batch, ended);
      continue;
    }
    for (const { api, single } of yield* oneByOne(account, project, batch)) {
      if (single.state === "refused") {
        refusedAll ??= single.refusal;
      } else {
        mayChange = true;
      }
      note(switched, [api], single);
    }
  }
  // Nothing went through and nothing says the account may change the project.
  if (!mayChange && refusedAll?.kind === "not_allowed") {
    return yield* new PassedOver({ refusal: refusedAll });
  }
  return switched;
});

/** Everything one account does for the project, or why it is passed over. */
const asAccount = Effect.fnUntraced(function* asAccount(
  row: ServiceAccountRow,
  project: string,
  needed: readonly string[]
) {
  const { account } = row;
  // Reading is a service of its own, which the account may have left out.
  const read = row.services.includes(services.id)
    ? yield* readOn(account, project)
    : undefined;
  const on = read ?? new Set<string>();
  const missing = needed.filter((api) => !on.has(api));
  const switched = yield* switchOnAll(account, project, missing);
  return {
    already_on: needed.filter((api) => on.has(api)),
    read_first: read !== undefined,
    switched,
  };
});

const listed = (apis: readonly string[]) => apis.join(", ");

/**
 * What the person reads when no connected account may change the project. Google answers the same
 * 403 where Service Usage itself is off, which nothing here can switch on.
 */
const nobodyMay = (project: string, tried: readonly Tried[]) => {
  const connect = `No connected Google account can change Google Cloud project ${project}: connect the Google account that owns it, with ${enabling.service.name} turned on.`;
  return tried.some(({ result }) => result === "not_allowed")
    ? `${connect} If it is connected already, switch on the Service Usage API there once: https://console.cloud.google.com/apis/library/serviceusage.googleapis.com?project=${project}`
    : connect;
};

/** Switches on what `needed` lacks in the project, as the first of `accounts` that may. */
export const ensureProject = Effect.fn("google-cloud.ensureProject")(
  function* ensureProject(
    project: string,
    needed: readonly string[],
    accounts: readonly ServiceAccountRow[]
  ) {
    const tried: Tried[] = [];
    const at = new Date(yield* Clock.currentTimeMillis).toISOString();
    for (const row of accounts) {
      if (row.status !== "connected") {
        tried.push({
          account: row.account,
          reason: "This account has to sign in again on Connections.",
          result: "sign_in_needed",
        });
        continue;
      }
      const done = yield* Effect.result(asAccount(row, project, needed));
      if (done._tag === "Failure") {
        const { kind, ...why } = done.failure.refusal;
        tried.push({ account: row.account, result: kind, ...why });
        continue;
      }
      const { already_on, read_first, switched } = done.success;
      const base = {
        accounts: [...tried, { account: row.account, result: "used" as const }],
        already_on,
        checked_at: at,
        project_number: project,
        read_first,
        refused: switched.refused,
        switched_on: switched.on,
        switching_on: switched.pending,
      };
      if (switched.refused.length > 0) {
        return {
          ...base,
          message: `Google did not confirm that it switched on ${listed(switched.refused.map(({ api }) => api))} in project ${project}; it is tried again by itself.`,
          outcome: "incomplete",
        } satisfies Project;
      }
      if (switched.pending.length > 0) {
        return {
          ...base,
          message: `Google is still switching on ${listed(switched.pending)} in project ${project}.`,
          outcome: "switching_on",
        } satisfies Project;
      }
      return { ...base, outcome: "all_on" } satisfies Project;
    }
    const silent = tried.some(
      ({ result }) => result === "failed" || result === "refused"
    );
    return {
      accounts: tried,
      already_on: [],
      checked_at: at,
      message: silent
        ? `Google did not say which APIs are on in project ${project}; it is asked again by itself.`
        : nobodyMay(project, tried),
      outcome: silent ? "unavailable" : "no_account",
      project_number: project,
      read_first: false,
      refused: [],
      switched_on: [],
      switching_on: [],
    } satisfies Project;
  }
);
