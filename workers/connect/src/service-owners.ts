// Which worker a service belongs to, and which services are offered now.
//
// A service id belongs to one worker for good. Any worker can call connect::services::register, so
// without this one could re-register another's service, move it into another suite or change its
// addresses, and the next sign-in a person makes would go there. An id connect has never seen goes
// to the first worker that registers it; one it already describes but nobody owns (registered
// before owners were kept, or whose pin was taken away) only to a worker named for it: named
// exactly like the id, or the id is its name and a dash and more (luma registers luma-feed), and
// once accounts use it, only to the worker named exactly like it. After
// that, another worker's registration is refused whether the owner runs or not, and so is
// a call that names no worker; connect::services::remove forgets a description but never its
// owner, and keeps one nobody owns whose suite has accounts. Only whoever runs the engine moves an id to another worker (a worker renamed), by naming
// it in CONNECT_SERVICE_OWNERS, the environment the server definition gives connect, which no
// worker can write.
//
// The calling worker is recognised by its connection (calling-worker.ts and iii-effect's
// callerName), the owner kept by its name. Owning an id does not stop another worker registering a
// new id in the same suite: what a person turns on for an account is theirs to check on the page.
import { Context, Effect, Layer, Option, Schema } from "effect";
import {
  appCaller,
  call,
  callerIs,
  callerName,
  CurrentInvocation,
  EvlogLogger,
  implement,
} from "iii-effect";

import type { AccountRecord } from "./accounts.ts";
import { accountsOf, onOf, services, suiteOf } from "./accounts.ts";
import { workersList } from "./callees.ts";
import { CallingWorker } from "./calling-worker.ts";
import { isGitHubCli, removeService, UnknownService } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import {
  closedToWorkers,
  Declared,
  declaredOwners,
  Declaring,
  declaredFor,
  workerRefused,
} from "./declared-entries.ts";
import { takeBackService } from "./deliver.ts";
import { notOwner, serviceKept, serviceRejected } from "./failures.ts";
import { coveredAnywhere, isOwnId } from "./own-services.ts";
import { collection } from "./records.ts";
import { registering } from "./registering.ts";
import { nameOf, say } from "./said.ts";
import type { RegisteredName } from "./said.ts";
import { WORKER } from "./token-store.ts";

const Owner = Schema.Struct({ service: Schema.String, worker: Schema.String });
const owners = collection("connect.service-owners", Owner);

/**
 * The owners whoever runs the engine names, by service id, from CONNECT_SERVICE_OWNERS (JSON such
 * as {"todoist": "todoist-2"}). They win over the first registrant: this is how an id moves.
 */
export const parsePinnedOwners = (
  given: string | undefined
): Readonly<Record<string, string>> => {
  try {
    const parsed: unknown = JSON.parse(given ?? "{}");
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? Object.fromEntries(
          Object.entries(parsed).filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === "string" && entry[1] !== ""
          )
        )
      : {};
  } catch {
    return {};
  }
};

/** Why CONNECT_SERVICE_OWNERS is ignored, when it is set and is not JSON by service id. */
export const pinsProblem = (given: string | undefined): string | undefined => {
  if (given === undefined || given.trim() === "") {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(given);
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? undefined
      : "CONNECT_SERVICE_OWNERS is not a JSON object by service id; no owner is pinned";
  } catch {
    return "CONNECT_SERVICE_OWNERS is not JSON; no owner is pinned";
  }
};

/** At start, says so in the log when the operator's pins cannot be read. */
export const pinsChecked = Layer.effectDiscard(
  Effect.suspend(() => {
    const problem = pinsProblem(process.env.CONNECT_SERVICE_OWNERS);
    return problem === undefined ? Effect.void : Effect.logWarning(problem);
  })
);

export const PinnedOwners = Context.Reference<Readonly<Record<string, string>>>(
  "connect/PinnedOwners",
  { defaultValue: () => parsePinnedOwners(process.env.CONNECT_SERVICE_OWNERS) }
);

/**
 * Who owns an id: the worker a declaration names (CONNECT_DESCRIPTIONS_FILE), else the operator's
 * pin, else the first worker that registered it.
 */
export const ownerOf = Effect.fn("connect.ownerOf")(function* ownerOf(
  id: string
) {
  const declared = yield* declaredFor(id);
  if (declared !== undefined) {
    return Option.some(declared.owner);
  }
  const pinned = (yield* PinnedOwners)[id];
  return pinned === undefined
    ? (yield* owners.get(id)).pipe(Option.map((owner) => owner.worker))
    : Option.some(pinned);
});

export const storedOwners = owners.list.pipe(
  Effect.map(
    (entries) =>
      new Map(entries.map(({ service, worker }) => [service, worker]))
  )
);

/** The same of many ids at once, those nobody owns left out: what is stored is read once for them all. */
export const ownersOf = Effect.fn("connect.ownersOf")(function* ownersOf(
  ids: readonly string[],
  recorded?: ReadonlyMap<string, string>
) {
  const pinned = yield* PinnedOwners;
  const stored = recorded ?? (yield* storedOwners);
  const found = new Map<string, string>();
  for (const id of ids) {
    const owner =
      (yield* declaredFor(id))?.owner ?? pinned[id] ?? stored.get(id);
    if (owner !== undefined) {
      found.set(id, owner);
    }
  }
  return found;
});

/** The worker stored as an id's owner, a pin aside: none for an id only pinned, or owned by nobody. */
export const recordedOwnerOf = (id: string) =>
  owners.get(id).pipe(Effect.map(Option.map((owner) => owner.worker)));

// What engine::workers::list says of a worker that runs: a connected one, or one of the
// engine's own modules, which run in its process.
export const RUNNING: ReadonlySet<string> = new Set(["connected", "available"]);

/** Keep the full answer for declared owners, whose version matters too. */
export const workersNow = call(workersList, {}).pipe(
  Effect.tapCause((cause) =>
    Effect.logWarning(
      "engine::workers::list did not answer, assuming every worker runs",
      cause
    )
  ),
  Effect.map(({ workers }) => workers),
  Effect.option
);

/**
 * Whether a worker is named for a service id: named exactly like it, or the id is the worker's
 * name followed by a dash, as a worker that serves more than one service names its others
 * (google-contacts registers google-contacts-directory, luma registers luma-feed).
 */
export const namedFor = (worker: string | undefined, id: string) =>
  worker !== undefined && (worker === id || id.startsWith(`${worker}-`));

/**
 * What connect already knows of an id: its description, and whether accounts use it (an account
 * turned it on, or its suite has accounts). Removing a description keeps the accounts, so an id an
 * account turned on is never new again.
 */
const seenBefore = Effect.fnUntraced(function* seenBefore(id: string) {
  const described = yield* services.get(id);
  const all = yield* accountsOf();
  const withAccounts =
    all.some((record) => onOf(record)[id] !== undefined) ||
    (Option.isSome(described) &&
      all.some((record) => record.service === suiteOf(described.value)));
  return { described: Option.isSome(described), withAccounts };
});

/**
 * Whether the calling worker may serve this web-sessions site: the worker named like the site, as
 * web-sessions names a site for its worker, or the one the operator pins to the site's id
 * (CONNECT_SERVICE_OWNERS). A handler run outside any invocation, as tests do, may.
 */
export const servesSite = Effect.fn("connect.servesSite")(function* servesSite(
  site: string
) {
  const invocation = yield* CurrentInvocation;
  if (invocation === undefined) {
    return true;
  }
  const caller = yield* callerName;
  const pinned = (yield* PinnedOwners)[site];
  return caller !== undefined && (pinned ?? site) === caller;
});

/**
 * A declared id is its owner's for good, and only the declaration writes it: a worker's
 * registration of it is refused, whether that worker is the owner or not, and before or after.
 * Whether the id is declared, once the declaration's own registration has stored its owner.
 */
const claimDeclared = Effect.fnUntraced(function* claimDeclared(
  id: string,
  name: RegisteredName | undefined
) {
  const declared = yield* declaredFor(id);
  // An id the file names is closed to workers whatever the judge made of its entry, and so is one
  // a declaration took before while no readable file says otherwise.
  if (
    declared === undefined &&
    (yield* closedToWorkers(id)) &&
    !(yield* Declaring)
  ) {
    yield* workerRefused(id);
    return yield* serviceRejected(
      say("services.declared", { service: name ?? nameOf({ id }) })
    );
  }
  if (declared === undefined) {
    return false;
  }
  if (!(yield* Declaring)) {
    yield* workerRefused(id);
    return yield* serviceRejected(
      say("services.declared", { service: name ?? nameOf({ id }) })
    );
  }
  const before = yield* recordedOwnerOf(id);
  if (Option.isSome(before) && before.value !== declared.owner) {
    yield* workerRefused(id);
  }
  yield* owners.set(id, { service: id, worker: declared.owner });
  // Remembered as the declaration's, so the owner goes with the entry (releaseUndeclared).
  yield* declaredOwners.set(
    id,
    declared.handover?.onAllow === true ||
      isGitHubCli(declared.entry.description)
      ? {
          copy_only: suiteOf(declared.entry.description),
          service: id,
          worker: declared.owner,
        }
      : { service: id, worker: declared.owner }
  );
  return true;
});

/**
 * At start, the owners a declaration set whose entry the file no longer names: forgotten, as the
 * file is the authority both ways, unless the id has changed hands since.
 */
export const releaseUndeclared = Effect.fn("connect.releaseUndeclared")(
  function* releaseUndeclared(named: ReadonlySet<string>) {
    for (const each of yield* declaredOwners.list) {
      if (named.has(each.service)) {
        continue;
      }
      const owner = yield* owners.get(each.service);
      if (Option.isSome(owner) && owner.value.worker === each.worker) {
        yield* owners.remove(each.service);
      }
      yield* declaredOwners.remove(each.service);
    }
  }
);

/**
 * Let the calling worker register this service id. An id somebody owns (stored, or pinned by
 * whoever runs the engine) is that worker's alone. An id nobody owns yet but that connect already
 * describes (registered before owners were kept, or whose pin was taken away) goes only to a
 * worker named for it (namedFor), since a service worker is named for its service; any other
 * worker needs a pin; once it or its suite has accounts, only the worker named exactly like it. An
 * account that has turned an id on counts as connect having seen it, even after its description
 * was removed. Only an id connect has never seen goes to the first worker that registers it. A
 * call the engine names no worker for is refused.
 */
export const claim = Effect.fn("connect.claim")(function* claim(
  id: string,
  /** The name it registers under, for connect's words; without one it is "this service". */
  name?: RegisteredName
) {
  const invocation = yield* CurrentInvocation;
  // Not being able to tell is no refusal: the call fails, and the worker registers again.
  const calling = yield* CallingWorker.use((worker) => worker.now);
  if (invocation !== undefined && calling._tag === "unknown") {
    return yield* Effect.die(
      new Error("the engine did not say which worker is registering")
    );
  }
  const caller =
    invocation !== undefined && calling._tag === "worker"
      ? calling.name
      : undefined;
  // The service being registered, by its registered name: never a worker's name or an id.
  const service =
    name === undefined
      ? say("service-owners.this")
      : say("service-owners.named", { service: name });
  if (yield* claimDeclared(id, name)) {
    return;
  }
  // On an engine every registration comes from a worker the engine names; one it names nobody for
  // (a connection that never gave a name) could otherwise overwrite a named worker's description
  // while that one is still taking the id. Only a handler run outside any invocation, as tests do,
  // registers without a name, and owns nothing.
  if (invocation !== undefined && caller === undefined) {
    return yield* serviceRejected(
      say("service-owners.no-worker-name", { who: service })
    );
  }
  const owner = yield* ownerOf(id);
  if (Option.isSome(owner)) {
    if (owner.value !== caller) {
      return yield* serviceRejected(
        say("service-owners.belongs", { who: service })
      );
    }
    // A pinned id keeps no owner of its own: the pinned worker's registration forgets one stored
    // before, so when the pin goes the rule below (the worker named like the id) applies again.
    if ((yield* PinnedOwners)[id] !== undefined) {
      yield* owners.remove(id);
    }
    return;
  }
  const { described, withAccounts } = yield* seenBefore(id);
  // An id with accounts goes only to the worker named exactly like it: a shorter name that begins
  // it (google for google-contacts) must not take it first.
  if (withAccounts && caller !== id) {
    return yield* serviceRejected(
      say("service-owners.accounts-no-owner", { who: service })
    );
  }
  if (described && !namedFor(caller, id)) {
    return yield* serviceRejected(
      say("service-owners.no-owner", { who: service })
    );
  }
  if (caller === undefined) {
    return;
  }
  // Written only if no owner is there yet: of two workers taking a new id at once, the first wins
  // and the other is refused.
  if (!(yield* owners.create(id, { service: id, worker: caller }))) {
    const first = yield* owners.get(id);
    if (Option.isNone(first) || first.value.worker !== caller) {
      return yield* serviceRejected(
        say("service-owners.belongs", { who: service })
      );
    }
  }
});

/** A refused declaration still has a row. When the file is unreadable, previous declarations do too. */
const declaredIds = Effect.fnUntraced(function* declaredIds(
  known: readonly Service[],
  assumeRunning: boolean
) {
  const { entries, file } = yield* Declared;
  const ids = new Set(entries.flatMap(({ id }) => (id === null ? [] : [id])));
  if (file === "read") {
    return ids;
  }
  if (assumeRunning) {
    // Visibility needed no owner list in this case. Only check the ids actually displayed.
    const closed = yield* Effect.filter(
      known,
      ({ id }) => closedToWorkers(id),
      { concurrency: 8 }
    );
    return new Set(closed.map(({ id }) => id));
  }
  for (const each of yield* declaredOwners.list) {
    ids.add(each.service);
  }
  return ids;
});

/**
 * The services to offer a person: one somebody owns while its owner runs; one nobody owns yet
 * while a worker named for it runs (namedFor: a service worker is named for its service, so one
 * registered before owners were kept shows while its worker runs) or while it has accounts. When
 * the engine cannot say which workers run, assume they all do. A retired id stays hidden
 * unless declared, pinned, owned by a running worker or used by an account.
 */
export const listedServices = Effect.fn("connect.listedServices")(
  function* listedServices(
    known: readonly Service[],
    {
      records,
      stored,
      workers,
    }: {
      readonly records: readonly AccountRecord[];
      readonly stored: ReadonlyMap<string, string>;
      readonly workers: Effect.Success<typeof workersNow>;
    }
  ) {
    const running = Option.isNone(workers)
      ? undefined
      : new Set(
          workers.value
            .filter((worker) => RUNNING.has(worker.status))
            .flatMap((worker) => (worker.name === null ? [] : [worker.name]))
        );
    const retired = new Set((yield* Declared).retired);
    const pinned = yield* PinnedOwners;
    const assumeRunning = running === undefined && retired.size === 0;
    const declared = yield* declaredIds(known, assumeRunning);
    if (assumeRunning) {
      return { offered: known, unserved: [], declared };
    }
    const offered: Service[] = [];
    const unserved: Service[] = [];
    for (const service of known) {
      if (isOwnId(service.id)) {
        continue;
      }
      const pin = pinned[service.id];
      const owner = pin ?? stored.get(service.id);
      const active =
        owner !== undefined && (running === undefined || running.has(owner));
      if (declared.has(service.id) || active) {
        offered.push(service);
        continue;
      }
      // A worker registration leaves a permanent owner. Retirement changes only
      // visibility, never who may reclaim the id when that worker returns.
      if (
        retired.has(service.id) &&
        pin === undefined &&
        !records.some(
          (record) =>
            record.service === suiteOf(service) ||
            Object.hasOwn(onOf(record), service.id)
        )
      ) {
        continue;
      }
      if (owner !== undefined) {
        unserved.push(service);
      } else if (
        records.some((record) => record.service === suiteOf(service))
      ) {
        offered.push(service);
      } else {
        const named =
          running === undefined ||
          [...running].some((worker) => namedFor(worker, service.id));
        (named ? offered : unserved).push(service);
      }
    }
    // Connect's own has no worker: it is there with a service it covers.
    if ((yield* coveredAnywhere(offered)).length > 0) {
      offered.push(...known.filter(({ id }) => isOwnId(id)));
    }
    return { offered, unserved, declared };
  }
);

export const liveServices = Effect.fnUntraced(function* liveServices(
  known: readonly Service[]
) {
  const workers = yield* workersNow;
  if (
    Option.isNone(workers) &&
    ((yield* Declared).retired?.length ?? 0) === 0
  ) {
    return known;
  }
  const { records, stored } = yield* Effect.all(
    { records: accountsOf(), stored: storedOwners },
    { concurrency: "unbounded" }
  );
  return (yield* listedServices(known, { records, stored, workers })).offered;
});

/**
 * Forgets a description, for connect's page or the service's own worker. Its owner stays: the id
 * is still that worker's to register again.
 */
export const removeServiceLive = implement(removeService, ({ service }) =>
  Effect.gen(function* removeServiceHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { removed: service } });
    // Without its description its worker's calls stop until it registers again: only connect's
    // page (appCaller: connect itself or a console page) and the service's owner may forget it,
    // before its description is read. A call that names no worker is refused.
    const owner = yield* ownerOf(service);
    const allowed = yield* callerIs(
      (worker) => appCaller(WORKER)(worker) || Option.contains(owner, worker)
    );
    if (!allowed) {
      log.set({ connect: { refused: "not_owner" } });
      return yield* notOwner(service);
    }
    const found = yield* services.get(service);
    if (Option.isNone(found)) {
      const known = yield* services.list;
      return yield* new UnknownService({
        known: known.map((each) => each.id),
        service,
      });
    }
    // Without its description an id nobody owns would look new, and the first worker to register
    // it would own it: an id whose suite has accounts keeps its description until an owner is
    // stored. A pin does not count: it keeps nothing once it is taken away.
    if (
      Option.isNone(yield* owners.get(service)) &&
      (yield* seenBefore(service)).withAccounts
    ) {
      return yield* serviceKept(
        say("service-owners.kept", { service: nameOf(found.value) })
      );
    }
    // What it delivered is taken back now; failing that, by the next scheduled check, which finds
    // the service gone.
    yield* takeBackService(service).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning(
          `could not take back ${service}'s deliveries yet`,
          cause
        )
      )
    );
    yield* services.remove(service);
    return { service };
  }).pipe(registering)
);
