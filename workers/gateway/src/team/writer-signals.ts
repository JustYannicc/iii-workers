import { Context } from "effect";
import type { Effect, Scope } from "effect";
import { constUndefined } from "effect/Function";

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
  "reconciliation_required_codex",
  "reconciliation_required_claude",
  "reconciliation_required_gemini_api",
] as const;
export type WriterCondition = (typeof writerConditions)[number];

export interface WriterRecorder {
  readonly generation: (value: number) => void;
  readonly fault: (phase: WriterFault) => boolean;
  readonly record: (code: WriterCondition) => void;
}

export type OpenSignals = (
  file: string | undefined
) => Effect.Effect<WriterRecorder, never, Scope.Scope>;

export const WriterSignals = Context.Reference<WriterRecorder | undefined>(
  "gateway/WriterSignals",
  { defaultValue: constUndefined }
);
