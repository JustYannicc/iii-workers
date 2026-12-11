// Which worker a service belongs to, and which services are offered now.
//
// The owner is the worker that registered the id last while no other owner was running. Any
// worker can call connect::services::register, so without this one could re-register a running
// worker's service, move it into another suite or change its addresses. A registration from
// another worker is refused while the owner is running; once the owner has stopped, the next
// worker to register the id takes it over (a worker renamed, a test run's stand-in gone).
// connect::services::remove frees an id at any time. It is for whoever runs the engine, but only
// agents are kept from it (iii-permissions.yaml): a worker can call it. So owners keep workers
// from changing each other's services by mistake; they are no lock against a worker that sets
// out to, which is the engine's boundary (README, Trust).
//
// The name is the one the engine knows the calling worker by. The engine runs one worker per
// name, so while a service's worker runs nobody else can take its name or its service; once it has
// stopped, anyone could start a worker under that name. That boundary is the engine's. Owning an
// id does not stop another worker registering a new id in the same suite: what a person turns on
// for an account is theirs to check on the page.
import { Effect, Option, Schema } from "effect";
import { call, CurrentInvocation, EvlogLogger, implement } from "iii-effect";

import { accountsOf, services, suiteOf } from "./accounts.ts";
import { workersList } from "./callees.ts";
import { removeService, ServiceRejected, UnknownService } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { collection } from "./records.ts";

const Owner = Schema.Struct({ service: Schema.String, worker: Schema.String });
const owners = collection("connect.service-owners", Owner);

// What engine::workers::list says of a worker that runs: a connected one, or one of the
// engine's own modules, which run in its process.
const RUNNING = new Set(["connected", "available"]);

/**
 * The names of the workers running now, or none when the engine cannot say (which is logged:
 * every service is then offered, and every owner counts as running).
 */
const runningNow = Effect.gen(function* runningNow() {
  const listed = yield* call(workersList, {}).pipe(
    Effect.tapCause((cause) =>
      Effect.logWarning(
        "engine::workers::list did not answer; every service is offered",
        cause
      )
    ),
    Effect.option
  );
  return listed.pipe(
    Option.map(
      ({ workers }) =>
        new Set(
          workers
            .filter((worker) => RUNNING.has(worker.status))
            .flatMap((worker) => (worker.name === null ? [] : [worker.name]))
        )
    )
  );
});

/**
 * Let the calling worker register this service id: refused while another worker that owns it
 * runs. A call that names no worker (not from the engine) may register an id nobody owns, and
 * owns nothing; it may not touch one somebody owns.
 */
export const claim = Effect.fn("connect.claim")(function* claim(id: string) {
  // An empty name names no worker either.
  const named = (yield* CurrentInvocation)?.caller?.worker;
  const caller = named === undefined || named === "" ? undefined : named;
  const owner = yield* owners.get(id);
  if (caller === undefined) {
    if (Option.isSome(owner)) {
      yield* new ServiceRejected({
        reason: `${id} belongs to the worker ${owner.value.worker}; a call from no worker cannot change it`,
      });
    }
    return;
  }
  if (Option.isSome(owner) && owner.value.worker !== caller) {
    const running = yield* runningNow;
    if (Option.isNone(running) || running.value.has(owner.value.worker)) {
      yield* new ServiceRejected({
        reason: `${id} belongs to the worker ${owner.value.worker}, which is running; whoever runs the engine frees it with connect::services::remove`,
      });
    }
    yield* Effect.logInfo(
      `${caller} takes over ${id} from ${owner.value.worker}, which is not running`
    );
  }
  if (Option.isNone(owner) || owner.value.worker !== caller) {
    yield* owners.set(id, { service: id, worker: caller });
  }
});

/**
 * The services to offer a person: those whose owner runs now, or a running worker carries the
 * service's id as its name (a service worker is named for its service, so one registered before
 * owners were kept shows while its worker runs), or one with no owner that has accounts. When
 * the engine cannot say which workers run, every service is offered.
 */
export const liveServices = Effect.fn("connect.liveServices")(
  function* liveServices(known: readonly Service[]) {
    const running = yield* runningNow;
    if (Option.isNone(running)) {
      return known;
    }
    const [records, owned] = yield* Effect.all([accountsOf(), owners.list], {
      concurrency: "unbounded",
    });
    const ownerOf = new Map(owned.map((each) => [each.service, each.worker]));
    return known.filter((service) => {
      const owner = ownerOf.get(service.id);
      if (running.value.has(service.id)) {
        return true;
      }
      return owner === undefined
        ? records.some((record) => record.service === suiteOf(service))
        : running.value.has(owner);
    });
  }
);

export const removeServiceLive = implement(removeService, ({ service }) =>
  Effect.gen(function* removeServiceHandler() {
    const log = yield* EvlogLogger;
    log.set({ connect: { removed: service } });
    const [found, owner] = yield* Effect.all([
      services.get(service),
      owners.get(service),
    ]);
    if (Option.isNone(found) && Option.isNone(owner)) {
      const known = yield* services.list;
      return yield* new UnknownService({
        known: known.map((each) => each.id),
        service,
      });
    }
    yield* services.remove(service);
    yield* owners.remove(service);
    return { service };
  })
);
