// Which services serve what, and which version of the layer's contract each speaks: read from the
// engine's function list and from each service's `<service>::watching::version`, within a bound,
// held for a minute.
import { Clock, Duration, Effect, Schema } from "effect";
import { call, defineFunction } from "iii-effect";

import {
  CONTRACT_VERSION,
  parseProviderId,
  providerContracts,
} from "./provider.ts";
import type { Operation } from "./provider.ts";
import { ServiceFailed } from "./shapes.ts";

export const listFunctions = defineFunction({
  description: "The functions on the engine.",
  id: "engine::functions::list",
  input: Schema.Struct({
    include_internal: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});

/** Every service serving each operation, from the engine's function list. */
export const offered = call(listFunctions, { include_internal: true }).pipe(
  Effect.map(({ functions }) => {
    const byService = new Map<string, Set<Operation>>();
    for (const { function_id } of functions) {
      const parsed = parseProviderId(function_id);
      if (parsed !== undefined) {
        const operations =
          byService.get(parsed.service) ?? new Set<Operation>();
        operations.add(parsed.operation);
        byService.set(parsed.service, operations);
      }
    }
    return byService;
  })
);

/** What a service said when asked which contract version it speaks. */
export type Spoken =
  | { readonly kind: "speaks"; readonly version: number }
  | { readonly kind: "none" }
  | {
      readonly kind: "unreachable";
      readonly code: string;
      readonly message: string;
    };

// A service's version, once read, holds for a minute: it changes only when its worker is updated.
const VERSION_HOLDS_MS = 60_000;
const spokenVersions = new Map<
  string,
  { readonly at: number; readonly version: number }
>();

/**
 * The contract version a service speaks, asked within `timeoutMs`: `none` when it serves no
 * version function, `unreachable` when it did not answer in time or failed.
 */
export const versionOf = (service: string, timeoutMs: number) => {
  const held = spokenVersions.get(service);
  if (held !== undefined && Date.now() - held.at < VERSION_HOLDS_MS) {
    return Effect.succeed<Spoken>({ kind: "speaks", version: held.version });
  }
  return call(providerContracts(service).version, {}).pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () =>
        Effect.fail({
          code: "TIMEOUT",
          message: `${service} did not say its contract version within ${timeoutMs / 1000} seconds.`,
        }),
    }),
    Effect.map(({ version }): Spoken => {
      spokenVersions.set(service, { at: Date.now(), version });
      return { kind: "speaks", version };
    }),
    Effect.catch(
      ({
        code,
        message,
      }: {
        readonly code?: string;
        readonly message?: string;
      }) =>
        Effect.succeed<Spoken>(
          code === "function_not_found"
            ? { kind: "none" }
            : {
                code: code === "TIMEOUT" ? "timed_out" : "unavailable",
                kind: "unreachable",
                message:
                  message ?? `${service} could not be asked its version.`,
              }
        )
    )
  );
};

/**
 * Why a service is not asked: it speaks no version or an older one than the layer
 * (`backend_outdated`: update the service's worker), a newer one (`layer_outdated`: update
 * this layer), or it could not be asked (`timed_out`, `unavailable`).
 */
export const versionProblem = (
  service: string,
  spoken: Spoken
): { readonly code: string; readonly message: string } | undefined => {
  if (spoken.kind === "speaks" && spoken.version === CONTRACT_VERSION) {
    return undefined;
  }
  if (spoken.kind === "unreachable") {
    return { code: spoken.code, message: spoken.message };
  }
  if (spoken.kind === "speaks" && spoken.version > CONTRACT_VERSION) {
    return {
      code: "layer_outdated",
      message: `${service} speaks version ${spoken.version} of the watching contract and this layer only ${CONTRACT_VERSION}; it is not asked until the watching worker is updated.`,
    };
  }
  const said =
    spoken.kind === "none" ? "no version" : `version ${spoken.version}`;
  return {
    code: "backend_outdated",
    message: `${service} speaks ${said} of the watching contract and the layer speaks ${CONTRACT_VERSION}; it is not asked until the ${service} worker is updated.`,
  };
};

/**
 * A service's deadline for one call, `service_timeout_seconds` in all: asking its version and
 * discovering accounts may each take a quarter. The call gets whatever is left (leftOf).
 */
export const budgets = (seconds: number) => {
  const totalMs = seconds * 1000;
  const quarter = Math.floor(totalMs / 4);
  return { accountsMs: quarter, totalMs, versionMs: quarter };
};

/** What is left of a deadline that started at `startMs`: at least a millisecond, so a call is still made. */
export const leftOf = (startMs: number, totalMs: number) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => Math.max(1, totalMs - (now - startMs)))
  );

/** Codes only the layer gives; a service sending one meant something else. */
const RESERVED = new Set([
  "not_certain",
  "not_offered",
  "not_possible",
  "timed_out",
  "backend_outdated",
  "layer_outdated",
  "cut_short",
  "skipped",
  "several_viewers",
]);

/** A service's own failure code as the layer passes it on: its own, or `unexpected` for a reserved one. */
export const serviceCode = (code: string) =>
  RESERVED.has(code) ? "unexpected" : code;

/** Forget every version read: for a test that serves one service name at two versions in a row. */
export const forgetVersions = () => {
  spokenVersions.clear();
};

/** A service's own ServiceFailed with a reserved code read as `unexpected`. */
export const recoded = (failure: ServiceFailed) =>
  new ServiceFailed({
    code: serviceCode(failure.code),
    reason: failure.reason,
    service: failure.service,
    ...(failure.sign_in_url === undefined
      ? {}
      : { sign_in_url: failure.sign_in_url }),
  });
