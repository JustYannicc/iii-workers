import { Context } from "effect";
import type { Effect, Scope } from "effect";
import { constUndefined } from "effect/Function";
import type { RouteAway } from "iii-effect-adapters/pool-egress";

import type { AccountOut } from "../proxy/accounts-out.ts";
import type { AnswersWord } from "../proxy/answers.ts";
import type { LeftOut } from "../proxy/left-out.ts";
import type { RenewalTrouble } from "../proxy/renewal-trouble.ts";
import type { SilentPage } from "../proxy/usage-pages.ts";
import type { UsageCheck } from "../proxy/usage-shape.ts";
import type { StoreState } from "../proxy/vault-marks.ts";
import type { OwnRefusal } from "./own-refusals.ts";
import type { UsageTrouble } from "./usage-trouble.ts";

export const writerFaults = [
  "admission_unknown",
  "admission_deadline",
  "retry_unknown",
  "retry_deadline",
  "settlement_failed",
  "settlement_deadline",
  "freshness_expired",
  "renewal_unconfirmed",
  "lease_lost",
  "writer_defect",
] as const;
export type WriterFault = (typeof writerFaults)[number];

export const writerConditions = [
  "scheduled_inventory_available",
  "scheduled_inventory_unavailable",
  "scheduled_inventory_skipped",
  "tracking_refused_progress",
  "tracking_refused_ranges",
  "tracking_refused_admissions",
  "tracking_refused_losses",
  "usage_coverage_gap",
  "tool_week_conflict",
  "drain_abandon_failed",
  "sampling_off",
  "sampling_snapshot_only",
  "sampling_expected",
  "sampling_mode_unconfirmed",
  "sampler_starting",
  "sampler_started",
  "sampler_restarted",
  "sampler_waiting",
  "sampler_sampling",
  "sampler_spawn_failed",
  "sampler_thread_stopped",
  "sampler_startup_timeout",
  "sampler_tick_timeout",
  "sampler_capture_timeout",
  "renewal_too_short",
  "database_unavailable",
  "database_mismatch",
  "schema_invalid",
  "history_unavailable",
  "current",
  "expires_soon",
  "expired",
  "not_yet_valid",
  "invalid",
  "lease_short",
  "snapshot_not_ready",
  "snapshot_disabled_or_unavailable",
  "quota_policy_permission_denied",
  "quota_policy_authorized",
  "inventory_unavailable",
  "capture_unconfirmed",
  "recorded",
  "reconciliation_required_codex",
  "reconciliation_required_claude",
  "reconciliation_required_gemini_api",
] as const;
export type WriterCondition = (typeof writerConditions)[number];

/** Why the last scheduled inventory gave nothing. Mirrored in the Python reader. */
export const missedReasons = [
  "late",
  "still_reading",
  "busy",
  "ledger",
  "route",
  "lease",
  "slow_check",
  "proxy_failed",
  "proxy_slow",
  "unknown",
] as const;
export type MissedReason = (typeof missedReasons)[number];

export interface TeamAvailability {
  readonly reason:
    | "candidate"
    | "no_reading"
    | "no_route"
    | "blocked"
    | "restricted"
    | "limits";
  readonly until: number;
}

/** What the pool waits for, closed: something away outside it, or usage records
 * that need a repair. `checking`: nobody has answered yet. */
export type OutsideWord =
  | RouteAway
  | "secret_store"
  | "checking"
  | UsageTrouble;

export interface WriterRecorder {
  readonly availabilityEntry?: URL;
  readonly invalidateAvailability?: () => void;
  /** The returned callback belongs to this inventory observation only. */
  readonly beginAvailability?: (
    current: () => boolean,
    confirmation?: BigInt64Array<SharedArrayBuffer>
  ) => (sample: TeamAvailability) => void;
  readonly generation: (value: number) => void;
  readonly fault: (phase: WriterFault) => boolean;
  readonly record: (code: WriterCondition, usage?: UsageCheck) => void;
  /** Told right before a skipped or unavailable inventory is recorded. */
  readonly missed?: (reason: MissedReason) => void;
  /** What the vault last learned of its records' store. */
  readonly secretStore?: (state: StoreState) => void;
  /** Accounts that could not be renewed, by the last inventory and the journal.
   * Null if only the journal failed, undefined if the inventory said nothing. */
  readonly renewals?: (
    accounts: readonly RenewalTrouble[] | null | undefined
  ) => void;
  /** Accounts left out because of paid use, by the last inventory. Undefined
   * if it said nothing. */
  readonly leftOut?: (what: LeftOut | undefined) => void;
  /** Accounts without a working sign-in or waiting for a limit nobody names,
   * by the last inventory and the journal. Null if nobody can say, undefined
   * if the proxy named no list. */
  readonly accountsOut?: (
    accounts: readonly AccountOut[] | null | undefined
  ) => void;
  /** Claude accounts whose usage page gives no complete answer, by the last
   * inventory. Undefined if the proxy named no list. */
  readonly usagePages?: (pages: readonly SilentPage[] | undefined) => void;
  /** Whether the answers of each ChatGPT account can stand in for its usage
   * page, and since when that is silent, by the last inventory. Undefined if the proxy named no list. */
  readonly answers?: (words: readonly AnswersWord[] | undefined) => void;
  /** Which keys were refused for asking too much at once, read whenever the
   * private report is written. */
  readonly ownRefusals?: (rows: () => readonly OwnRefusal[]) => void;
  /** What the pool has to wait for by the last readiness check, if anything. */
  readonly outside?: (what: OutsideWord | undefined) => void;
}

export type OpenSignals = (
  file: string | undefined
) => Effect.Effect<WriterRecorder, never, Scope.Scope>;

export const WriterSignals = Context.Reference<WriterRecorder | undefined>(
  "gateway/WriterSignals",
  { defaultValue: constUndefined }
);
