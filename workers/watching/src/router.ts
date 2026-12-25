// The router: each layer function finds the services that serve its operation by id in the
// engine's function list, as iii's judge finds its providers, and calls those that speak its
// contract version. A call to several services asks each named account of each, answers with what
// each gave, where each with more stopped (next_cursors), and a problem for each that did not, or
// was cut short.
import { Clock, Duration, Effect } from "effect";
import type { Types } from "effect";
import type { CallFailed, IIIWorker } from "iii-effect";
import { call, EvlogLogger, implement } from "iii-effect";

import {
  addToList,
  getProgress,
  listListItems,
  listLists,
  listReleases,
  listServices,
  listSubscriptions,
  NoProvider,
  removeFromList,
  setProgress,
  setWatched,
} from "./contracts.ts";
import { fanOut, stamped } from "./fan-out.ts";
import { providerContracts } from "./provider.ts";
import { settings } from "./settings.ts";
import type { NotOffered, NotPossible, Problem } from "./shapes.ts";
import { ServiceFailed } from "./shapes.ts";
import {
  budgets,
  leftOf,
  offered,
  recoded,
  versionOf,
  versionProblem,
} from "./version.ts";

export const listServicesLive = implement(listServices, () =>
  Effect.gen(function* servicesHandler() {
    const log = yield* EvlogLogger;
    const { service_timeout_seconds } = yield* settings.get;
    const byService = yield* offered.pipe(Effect.orDie);
    const services = yield* Effect.forEach(
      [...byService].toSorted(([a], [b]) => a.localeCompare(b)),
      ([service, operations]) =>
        Effect.map(
          versionOf(service, service_timeout_seconds * 1000),
          (spoken) => ({
            operations: [...operations].toSorted(),
            service,
            version: spoken.kind === "speaks" ? spoken.version : null,
          })
        ),
      { concurrency: "unbounded" }
    );
    log.set({ watching: { services: services.map(({ service }) => service) } });
    return { services };
  })
);

/**
 * One service's operation, asked only when the service speaks the layer's contract version: a
 * service that is not there is NoProvider, one on another version ServiceFailed `backend_outdated` or `layer_outdated`, one
 * that broke ServiceFailed `unavailable`.
 */
const one = <A>(
  service: string,
  functionId: string,
  writes: boolean,
  effect: Effect.Effect<
    A,
    NotOffered | NotPossible | ServiceFailed | CallFailed,
    IIIWorker
  >
) =>
  Effect.gen(function* oneCall() {
    const log = yield* EvlogLogger;
    log.set({ watching: { function: functionId, service } });
    const { service_timeout_seconds } = yield* settings.get;
    const { totalMs, versionMs } = budgets(service_timeout_seconds);
    const startMs = yield* Clock.currentTimeMillis;
    const spoken = yield* versionOf(service, versionMs);
    if (spoken.kind === "none") {
      const byService = yield* offered.pipe(Effect.orDie);
      if (!byService.has(service)) {
        return yield* new NoProvider({ function_id: functionId, service });
      }
    }
    const problem = versionProblem(service, spoken);
    if (problem !== undefined) {
      return yield* new ServiceFailed({
        code: problem.code,
        reason: problem.message,
        service,
      });
    }
    const callMs = yield* leftOf(startMs, totalMs);
    return yield* effect.pipe(
      // The layer's own codes mean what the layer says; a service sending one meant something
      // else. Mapped before the layer adds failures of its own.
      Effect.mapError((failure) =>
        failure instanceof ServiceFailed ? recoded(failure) : failure
      ),
      Effect.timeoutOrElse({
        duration: Duration.millis(callMs),
        orElse: () =>
          Effect.fail(
            new ServiceFailed({
              code: "timed_out",
              reason: `${service} did not answer within service_timeout_seconds (${service_timeout_seconds})${writes ? "; the change may still have been made, so look before trying again" : ""}.`,
              service,
            })
          ),
      }),
      Effect.catchTag(
        "CallFailed",
        (failed): Effect.Effect<never, NoProvider | ServiceFailed> =>
          failed.code === "function_not_found"
            ? Effect.fail(new NoProvider({ function_id: functionId, service }))
            : Effect.fail(
                new ServiceFailed({
                  code: "unavailable",
                  reason: failed.message,
                  service,
                })
              )
      )
    );
  });

export const listListsLive = implement(listLists, ({ limit, ...input }) =>
  Effect.gen(function* listsHandler() {
    const { next_cursors, problems, results } = yield* fanOut(
      "lists::list",
      input,
      (contracts, asked) =>
        call(contracts.lists, {
          ...asked,
          ...(limit === undefined ? {} : { limit }),
        })
    );
    return {
      lists: results.flatMap(({ source, value }) =>
        stamped(source.account ?? value.account, value.lists)
      ),
      next_cursors,
      problems,
    };
  })
);

export const listSubscriptionsLive = implement(
  listSubscriptions,
  ({ limit, ...input }) =>
    Effect.gen(function* subscriptionsHandler() {
      const { next_cursors, problems, results } = yield* fanOut(
        "subscriptions::list",
        input,
        (contracts, asked) =>
          call(contracts.subscriptions, {
            ...asked,
            ...(limit === undefined ? {} : { limit }),
          })
      );
      return {
        next_cursors,
        problems,
        subscriptions: results.flatMap(({ source, value }) =>
          stamped(source.account ?? value.account, value.subscriptions)
        ),
      };
    })
);

/** A releases answer's sources left out, as a problem for its service (and account, when named). */
const skippedProblem = (
  source: { readonly account?: string; readonly service: string },
  count: number | undefined
) => {
  const problem: Types.Mutable<Problem> = {
    code: "skipped",
    message: `${count} sources were not shown by the service`,
    service: source.service,
  };
  if (source.account !== undefined) {
    problem.account = source.account;
  }
  return problem;
};

/** When an item came out, as a number; one without a date sorts last. */
const published = ({ published_at }: { published_at?: string }) =>
  Date.parse(published_at ?? "") || 0;

export const listReleasesLive = implement(
  listReleases,
  ({ limit, since, ...input }) =>
    Effect.gen(function* releasesHandler() {
      const { next_cursors, problems, results } = yield* fanOut(
        "releases::list",
        input,
        (contracts, asked) =>
          call(contracts.releases, {
            ...asked,
            ...(limit === undefined ? {} : { limit }),
            since,
          })
      );
      // Each service gave at most `limit`; all of them are kept, newest first, so nothing a
      // service returned is dropped here without a cursor to read on from.
      const items = results
        .flatMap(({ source, value }) =>
          stamped(source.account ?? value.account, value.items)
        )
        .toSorted((a, b) => published(b) - published(a));
      // A service that left sources out says how many; the caller hears it as a problem.
      const skipped = results.flatMap(({ source, value }) =>
        (value.skipped ?? 0) > 0 ? [skippedProblem(source, value.skipped)] : []
      );
      return { items, next_cursors, problems: [...problems, ...skipped] };
    })
);

const contractsOf = (service: string) => providerContracts(service);

export const listListItemsLive = implement(
  listListItems,
  ({ service, ...rest }) =>
    Effect.map(
      one(
        service,
        contractsOf(service).listItems.id,
        false,
        call(contractsOf(service).listItems, rest)
      ),
      ({ account, entries, next_cursor }) => ({
        account,
        entries: entries.map((entry) => ({
          ...entry,
          // A list kept here holds other services' items: only their own word names their account.
          item:
            entry.item.service === service
              ? { ...entry.item, account }
              : entry.item,
        })),
        next_cursor,
      })
    )
);
export const addToListLive = implement(addToList, ({ service, ...rest }) =>
  one(
    service,
    contractsOf(service).addToList.id,
    true,
    call(contractsOf(service).addToList, rest)
  )
);
export const removeFromListLive = implement(
  removeFromList,
  ({ service, ...rest }) =>
    one(
      service,
      contractsOf(service).removeFromList.id,
      true,
      call(contractsOf(service).removeFromList, rest)
    )
);
export const getProgressLive = implement(getProgress, ({ service, ...rest }) =>
  Effect.map(
    one(
      service,
      contractsOf(service).progress.id,
      false,
      call(contractsOf(service).progress, rest)
    ),
    ({ account, progress }) => ({
      account,
      progress: stamped(account, progress),
    })
  )
);
export const setProgressLive = implement(setProgress, ({ service, ...rest }) =>
  one(
    service,
    contractsOf(service).setProgress.id,
    true,
    call(contractsOf(service).setProgress, rest)
  )
);
export const setWatchedLive = implement(setWatched, ({ service, ...rest }) =>
  one(
    service,
    contractsOf(service).setWatched.id,
    true,
    call(contractsOf(service).setWatched, rest)
  )
);

export const routerLive = [
  listServicesLive,
  listListsLive,
  listSubscriptionsLive,
  listReleasesLive,
  listListItemsLive,
  addToListLive,
  removeFromListLive,
  getProgressLive,
  setProgressLive,
  setWatchedLive,
] as const;
