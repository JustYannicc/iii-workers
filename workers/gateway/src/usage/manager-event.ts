import { Schema } from "effect";

import type { HistoryEvent } from "./history-db.ts";
import {
  digest,
  historyAccountId,
  historyEventId,
  historyName,
  legacySnapshotId,
  protectHistoryId,
} from "./history-ids.ts";
import type { HistoryKey } from "./history-ids.ts";

export const HOUR_MS = 3_600_000;

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const textField = Schema.optionalKey(Schema.String);
export const ManagerRow = Schema.Struct({
  timestamp_ms: Schema.Int.check(Schema.isGreaterThan(0)),
  request_id: textField,
  event_hash: textField,
  model: Schema.String,
  resolved_model: textField,
  response_model: textField,
  analytics_model: textField,
  auth_index: textField,
  account_snapshot: textField,
  auth_provider_snapshot: textField,
  input_tokens: count,
  output_tokens: count,
  cached_tokens: count,
  cache_read_tokens: count,
  cache_creation_tokens: count,
  reasoning_tokens: count,
  total_tokens: count,
  failed: Schema.Boolean,
  fail_status_code: Schema.optionalKey(Schema.NullOr(Schema.Int)),
});

const firstText = (...values: readonly (string | undefined)[]) =>
  values.map((value) => value?.trim() ?? "").find((value) => value !== "") ??
  "";

export const normalizeManagerEvent = (
  key: HistoryKey,
  row: typeof ManagerRow.Type
): HistoryEvent => {
  const at = row.timestamp_ms;
  const hour = Math.floor(at / HOUR_MS) * HOUR_MS;
  const snapshot = firstText(row.account_snapshot);
  const index = firstText(row.auth_index);
  const originalAccount = firstText(
    index,
    snapshot === "" ? "" : legacySnapshotId(snapshot)
  );
  const hash = firstText(row.event_hash);
  const model = [
    row.response_model,
    row.resolved_model,
    row.model,
    row.analytics_model,
  ].find((name) => name !== undefined && name.trim() !== "");
  const tokens = [
    row.input_tokens,
    row.output_tokens,
    row.cache_read_tokens + row.cached_tokens,
    row.cache_creation_tokens,
    row.reasoning_tokens,
    row.total_tokens,
  ] as const;
  const originalId =
    hash === ""
      ? `request:${digest(row.request_id ?? "", at, originalAccount)}`
      : historyEventId(hash);
  let account = "";
  if (index !== "") {
    account = historyAccountId(key, index);
  } else if (originalAccount !== "") {
    account = protectHistoryId(key, originalAccount);
  }
  return {
    id: protectHistoryId(key, originalId),
    at,
    hour,
    lab: historyName(key, row.auth_provider_snapshot ?? ""),
    model: historyName(key, model ?? ""),
    account,
    failed: row.failed,
    status: row.fail_status_code ?? null,
    known: Number(tokens.some((value) => value > 0)),
    tokens,
  };
};
