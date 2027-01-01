// Asking several services at once: find who serves an operation, keep to those on the layer's
// contract version, ask each named account of each side by side, and answer what each gave, where
// each with more stopped, and a problem for each that did not answer or was cut short.
import { Clock, Duration, Effect } from "effect";
import type { IIIWorker } from "iii-effect";
import { call, EvlogLogger } from "iii-effect";

import { providerContracts } from "./provider.ts";
import type { Operation, ProviderContracts } from "./provider.ts";
import { settings } from "./settings.ts";
import type { Problem } from "./shapes.ts";
import { NotOffered, NotPossible, ServiceFailed } from "./shapes.ts";
import {
  budgets,
  leftOf,
  offered,
  serviceCode,
  versionOf,
  versionProblem,
} from "./version.ts";

/** One place a call to several services reads from: a service, and an account of it when named. */
export interface Source {
  readonly account?: string;
  readonly service: string;
}

/** service, or service/account: how a source names its cursor and its problems. */
export const sourceKey = ({ account, service }: Source) =>
  account === undefined ? service : `${service}/${account}`;

/** A provider's failure as a problem in a call to several services. */
export const asProblem = (source: Source, failure: unknown): Problem => {
  const where = {
    ...(source.account === undefined ? {} : { account: source.account }),
    service: source.service,
  };
  if (failure instanceof ServiceFailed) {
    return {
      ...where,
      // The layer's own codes mean what the layer says; a service sending one meant something else.
      code: serviceCode(failure.code),
      message: failure.message,
      ...(failure.sign_in_url === undefined
        ? {}
        : { sign_in_url: failure.sign_in_url }),
    };
  }
  if (failure instanceof NotPossible) {
    return { ...where, code: "not_possible", message: failure.message };
  }
  if (failure instanceof NotOffered) {
    return { ...where, code: "not_offered", message: failure.message };
  }
  const field = (name: string) =>
    typeof failure === "object" && failure !== null && name in failure
      ? String(Reflect.get(failure, name))
      : undefined;
  return {
    ...where,
    code: field("code") === "TIMEOUT" ? "timed_out" : "unavailable",
    message: field("message") ?? "the service failed",
  };
};

/** What a source left out of its answer, as a problem beside what it gave. */
export const incompleteProblems = (
  source: Source,
  incomplete: Pick<ServiceFailed, "code" | "reason"> | undefined
): Problem[] =>
  incomplete === undefined
    ? []
    : [
        asProblem(
          source,
          new ServiceFailed({ ...incomplete, service: source.service })
        ),
      ];

/** One source per distinct account, or a single read through the service's default. */
const sourcesOf = (service: string, named?: readonly string[]): Source[] =>
  named === undefined
    ? [{ service }]
    : [...new Set(named)].map((account) => ({ account, service }));

/** Leave time to ask without an account if the service cannot say which ones to read. */
const suggestedSources = (service: string, timeoutMs: number) =>
  call(providerContracts(service).accounts, {}).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () =>
        Effect.fail({
          code: "TIMEOUT",
          message: `${service} did not list its accounts within ${timeoutMs / 1000} seconds.`,
        }),
    }),
    Effect.match({
      onFailure: (failure) => {
        const problem = asProblem({ service }, failure);
        return {
          problem: {
            ...problem,
            message: `Only the default account was read because account discovery failed. ${problem.message}`,
          },
          sources: sourcesOf(service),
        };
      },
      onSuccess: ({ accounts }) => ({
        problem: undefined,
        sources: sourcesOf(
          service,
          accounts.length === 0 ? undefined : accounts
        ),
      }),
    })
  );

/** What a page asks of one source: its account and where to read on from. */
export interface Asked {
  readonly account?: string;
  readonly cursor?: string;
}

/**
 * Calls one operation on every source, side by side, on the services that speak the layer's
 * contract version. Answers what each gave, where each that has more stopped, and a problem for
 * each that failed, was asked for and is not there, speaks another version, was too slow, or was
 * cut short.
 */
export const fanOut = <A extends { readonly next_cursor: string | null }>(
  operation: Operation,
  input: {
    readonly accounts?: Readonly<Record<string, readonly string[]>>;
    readonly cursors?: Readonly<Record<string, string>>;
    /** A service whose answer the caller has already. */
    readonly except?: string;
    readonly services?: readonly string[];
  },
  ask: (
    contracts: ProviderContracts,
    asked: Asked
  ) => Effect.Effect<A, unknown, IIIWorker>
) =>
  Effect.gen(function* fanOutCall() {
    const log = yield* EvlogLogger;
    const { service_timeout_seconds } = yield* settings.get;
    // One deadline per service covers its version, account discovery and the reads.
    const { accountsMs, totalMs, versionMs } = budgets(service_timeout_seconds);
    const byService = yield* offered.pipe(Effect.orDie);
    const serving = [...byService]
      .filter(
        ([service, operations]) =>
          operations.has(operation) && service !== input.except
      )
      .map(([service]) => service);
    const wanted =
      input.services === undefined ? undefined : [...new Set(input.services)];
    const problems: Problem[] = (wanted ?? [])
      .filter((service) => !serving.includes(service))
      .map((service) => ({
        code: "not_offered",
        message: `No worker on this engine serves ${service}::watching::${operation}.`,
        service,
      }));
    // Reading on: only the sources the cursors name, so none that was finished starts over.
    const fromCursors = Object.keys(input.cursors ?? {}).map((key): Source => {
      const [service = "", ...rest] = key.split("/");
      return rest.length === 0
        ? { service }
        : { account: rest.join("/"), service };
    });
    const candidates =
      fromCursors.length > 0
        ? fromCursors.filter((source) => {
            if (serving.includes(source.service)) {
              return true;
            }
            problems.push({
              ...(source.account === undefined
                ? {}
                : { account: source.account }),
              code: "not_offered",
              message: `No worker on this engine serves ${source.service}::watching::${operation}.`,
              service: source.service,
            });
            return false;
          })
        : serving
            .filter(
              (service) => wanted === undefined || wanted.includes(service)
            )
            .flatMap((service) =>
              sourcesOf(service, input.accounts?.[service])
            );
    // Each service on its own deadline: its version, then its calls with what is left of it, so a
    // slow service never eats another's time.
    const perService = yield* Effect.forEach(
      [...new Set(candidates.map(({ service }) => service))],
      (service) =>
        Effect.gen(function* serviceCalls() {
          const startMs = yield* Clock.currentTimeMillis;
          const problem = versionProblem(
            service,
            yield* versionOf(service, versionMs)
          );
          if (problem !== undefined) {
            return { outcomes: [], problem: { ...problem, service } };
          }
          const { sources, problem: discovery } =
            fromCursors.length === 0 &&
            input.accounts?.[service] === undefined &&
            byService.get(service)?.has("accounts::list") === true
              ? yield* suggestedSources(service, accountsMs)
              : {
                  problem: undefined,
                  sources: candidates.filter(
                    (source) => source.service === service
                  ),
                };
          const callMs = yield* leftOf(startMs, totalMs);
          const outcomes = yield* Effect.forEach(
            sources,
            (source) => {
              const cursor = input.cursors?.[sourceKey(source)];
              const asked: Asked = {
                ...(source.account === undefined
                  ? {}
                  : { account: source.account }),
                ...(cursor === undefined ? {} : { cursor }),
              };
              return ask(providerContracts(source.service), asked).pipe(
                Effect.timeoutOrElse({
                  duration: Duration.millis(callMs),
                  orElse: () =>
                    Effect.fail({
                      code: "TIMEOUT",
                      message: `${source.service} did not answer within service_timeout_seconds (${service_timeout_seconds}).`,
                    }),
                }),
                Effect.map((value: A) => ({ source, value })),
                Effect.catch((error: unknown) =>
                  Effect.succeed({ problem: asProblem(source, error), source })
                )
              );
            },
            { concurrency: "unbounded" }
          );
          // If the unnamed read failed too, its own problem explains the missing answer.
          return {
            outcomes,
            problem: outcomes.some((outcome) => "value" in outcome)
              ? discovery
              : undefined,
          };
        }),
      { concurrency: "unbounded" }
    );
    for (const { problem } of perService) {
      if (problem !== undefined) {
        problems.push(problem);
      }
    }
    const outcomes = perService.flatMap(({ outcomes: each }) => each);
    const sources = outcomes.map(({ source }) => source);
    const results: { source: Source; value: A }[] = [];
    const next: Record<string, string> = {};

    // A cursor whose source did not answer (it failed, was too slow, speaks another version, or
    // its worker is away) is kept for the next call, so no source loses its place.
    for (const [key, cursor] of Object.entries(input.cursors ?? {})) {
      const answered = outcomes.some(
        (outcome) =>
          !("problem" in outcome) && sourceKey(outcome.source) === key
      );
      if (!answered) {
        next[key] = cursor;
      }
    }
    for (const outcome of outcomes) {
      if ("problem" in outcome) {
        problems.push(outcome.problem);
        continue;
      }
      results.push(outcome);
      const { next_cursor } = outcome.value;
      if (next_cursor !== null) {
        const key = sourceKey(outcome.source);
        next[key] = next_cursor;
        problems.push({
          ...(outcome.source.account === undefined
            ? {}
            : { account: outcome.source.account }),
          code: "cut_short",
          message: `${key} has more; pass next_cursors["${key}"] back as cursors to read on.`,
          service: outcome.source.service,
        });
      }
    }
    log.set({
      watching: {
        asked: sources.map(({ service }) => service),
        operation,
        problems: problems.map(({ code, service }) => `${service}:${code}`),
      },
    });
    return { next_cursors: next, problems, results };
  });

/** What a source returned, each marked with the account it was read through. */
export const stamped = <T extends object>(
  account: string,
  things: readonly T[]
) => things.map((thing) => ({ ...thing, account }));
