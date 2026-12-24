import { Effect, Option, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { stateGet } from "iii-effect/state";

import {
  MAX_PACKAGES,
  MAX_REASON,
  Release,
  Report,
  status,
} from "./contracts.ts";
import type { UpdateReport } from "./contracts.ts";
import { instant } from "./history.ts";

/** The one state entry the updater writes its report to. */
export const SLOT = { key: "packages", scope: "iii-update" } as const;

// What the updater wrote, before iii's limits: an entry is judged on its own, so a bad one costs
// only itself.
const Written = Schema.Struct({
  ...Report.fields,
  packages: Schema.Array(Schema.Unknown),
});
export const decodeWritten = Schema.decodeUnknownOption(Written);
const decodeEntry = Schema.decodeUnknownOption(
  Schema.Struct({
    ...Release.fields,
    reason: Schema.Trim.check(Schema.isNonEmpty()),
  })
);

const fraction = /\.\d+(?=Z|[+-])/u;
const halfCharacter = /\p{Surrogate}$/u;

const shortened = (reason: string) =>
  reason.length > MAX_REASON
    ? `${reason.slice(0, MAX_REASON - 1).replace(halfCharacter, "")}…`
    : reason;

/**
 * A report iii's Workers page accepts; null when nothing usable is stored. Entries of which none can
 * be read are no usable report: an empty list would say that everything is up to date.
 */
export const reportOf = (
  written: Option.Option<typeof Written.Type>
): UpdateReport | null => {
  if (
    Option.isNone(written) ||
    instant(written.value.checkedAt.replace(fraction, "")) === null
  ) {
    return null;
  }
  const packages = written.value.packages
    .flatMap((entry) => Option.toArray(decodeEntry(entry)))
    .slice(0, MAX_PACKAGES)
    .map((entry) => ({ ...entry, reason: shortened(entry.reason) }));
  return packages.length === 0 && written.value.packages.length > 0
    ? null
    : { ...written.value, packages };
};

// Only this slot. A caller cannot select a state key or read the updater's logs.
export const statusLive = implement(status, () =>
  Effect.gen(function* readReport() {
    const written = decodeWritten(yield* call(stateGet, SLOT));
    const report = reportOf(written);
    const log = yield* EvlogLogger;
    log.set({
      updates: {
        available: report !== null,
        count: report?.packages.length ?? 0,
        left_out: Option.isSome(written)
          ? written.value.packages.length - (report?.packages.length ?? 0)
          : 0,
      },
    });
    return report;
  })
);
