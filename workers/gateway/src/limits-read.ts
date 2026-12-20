// The answer of `GET /v1/iii/limits`, worked out from the gateway's own pool reading, the models
// the caller's key sees and the time: recovery (authoritative) and display (for showing). Pure. No
// account identity, label or name is in it, and a reading past its freshness is never answered.
import type { CapSummary } from "./cap-contract.ts";
import { displayFor } from "./limits-display.ts";
import type { DisplayWindow } from "./limits-display.ts";
import { isoOf } from "./limits-pool.ts";
import type { PoolReading } from "./limits-pool.ts";
import { isComplete, poolOf, recoveryFor } from "./limits-recovery.ts";
import type { RecoveryEntry } from "./limits-recovery.ts";

/** How long a reading may be answered from after the proxy listed its accounts. */
export const FRESH_MS = 90_000;
/** How often the gateway's timer reads the pool while some key has asked lately. */
export const REFRESH_MS = 30_000;
/** How much later than one refresh interval a caller is told to come back. */
const RETRY_MARGIN_SECONDS = 5;

/** What a caller is told to wait when there is no fresh reading: one refresh interval and a margin. */
export const staleRetrySeconds = (refreshMs: number) =>
  Math.ceil(refreshMs / 1000) + RETRY_MARGIN_SECONDS;

export interface LimitsAnswer {
  readonly version: 1;
  readonly cap?: CapSummary;
  readonly observedAt: string;
  readonly freshUntil: string;
  readonly complete: boolean;
  readonly pool: {
    readonly available: boolean;
    readonly resetsAt: string | null;
  };
  readonly recovery: readonly RecoveryEntry[];
  readonly display: { readonly windows: readonly DisplayWindow[] };
}

export type LimitsOutcome =
  | { readonly answer: LimitsAnswer }
  | { readonly retryAfterSeconds: number };

/**
 * The answer for a key that sees `visible`, or how long to wait when there is no fresh reading,
 * by the interval `refreshMs` the reading is refreshed at.
 */
export const limitsAnswer = (
  reading: PoolReading | undefined,
  visible: readonly string[],
  now: number,
  refreshMs = REFRESH_MS
): LimitsOutcome => {
  const freshUntil =
    reading === undefined ? undefined : reading.observedAt + FRESH_MS;
  if (reading === undefined || freshUntil === undefined || now > freshUntil) {
    return { retryAfterSeconds: staleRetrySeconds(refreshMs) };
  }
  const recovery = recoveryFor(reading, visible, now);
  return {
    answer: {
      complete: isComplete(reading),
      display: { windows: displayFor(reading, visible, now) },
      freshUntil: isoOf(freshUntil),
      observedAt: isoOf(reading.observedAt),
      pool: poolOf(recovery),
      recovery,
      version: 1,
    },
  };
};
