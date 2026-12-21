import { Option, Schema } from "effect";

import { empty, merge } from "./aggregate.ts";
import { bounds, quarter, Seal, Turn } from "./contracts.ts";
import type { Row } from "./hourly.ts";
import type { Cell } from "./ingest.ts";

const count = Schema.NullOr(Schema.Natural);
const money = Schema.NullOr(
  Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
);
const histogram = Schema.mutable(Schema.Array(Schema.Natural));
// The writer materializes the quarter's attempts in one JavaScript array.
const maxAttempts = 2 ** 32 - 1;
const summary = Schema.Struct({
  attempts: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: maxAttempts })
  ),
  requests: Schema.Natural,
  failures: Schema.Natural,
  blocked: Schema.Natural,
  throttles: Schema.Natural,
  input: count,
  output: count,
  cacheRead: count,
  cacheWrite: count,
  generationMs: count,
  peakStreams: Turn.fields.peakStreams,
  actualUsd: money,
  estimatedUsd: money,
  allFreshUsd: Schema.optionalKey(money),
  cacheSavingsUsd: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
  stalePrices: Schema.Boolean,
  latency: histogram,
  wait: histogram,
});
const cell = Schema.Struct({
  team: Turn.fields.team,
  provider: Turn.fields.provider,
  model: Turn.fields.model,
  summary,
  measuredTokens: Schema.optionalKey(Schema.Natural),
});
const decode = Schema.decodeUnknownOption(
  Schema.Struct({
    bucket: Schema.Int,
    certificate: Seal,
    cells: Schema.Array(cell),
  }),
  { onExcessProperty: "error" }
);

const consistentPrices = (s: typeof summary.Type) => {
  const { estimatedUsd: mixed, allFreshUsd: fresh, cacheSavingsUsd: saved } = s;
  const { input, output, cacheRead, cacheWrite } = s;
  if (mixed === null) {
    return (fresh === undefined || fresh === null) && fresh === saved;
  }
  if (
    input === null ||
    output === null ||
    cacheRead === null ||
    cacheWrite === null
  ) {
    return false;
  }
  const tokens = input + output;
  const cached = cacheRead + cacheWrite;
  if (mixed > tokens || (fresh ?? 0) > tokens) {
    return false;
  }
  // Older seals omit both comparisons. Lost prices can leave just the estimate.
  if (fresh === undefined || saved === undefined) {
    return fresh === saved;
  }
  if (fresh === null || saved === null) {
    return fresh === saved;
  }
  // Only attempts with tokens can contribute to these independently rounded sums.
  const terms = Math.min(s.attempts, tokens);
  const scale = Math.max(fresh, mixed, Math.abs(saved));
  const tolerance =
    (terms + 8) * Math.max(Number.MIN_VALUE, Number.EPSILON * scale);
  if (Math.abs(saved) > cached || Math.abs(mixed + saved - fresh) > tolerance) {
    return false;
  }
  // One attempt has one ordinary rate. Bound savings with free caching,
  // then bound the premium by complementing rates against one USD per token.
  if (s.attempts === 1 && input > 0) {
    const share = cached / input;
    return (
      saved <= share * fresh + tolerance &&
      -saved <= share * (tokens - fresh) + tolerance
    );
  }
  return true;
};

// Each known duration is a sum of bucket bounds, including zero.
// Try the largest bins first. Smaller bins must still cover the remainder.
const fitsDuration = (
  ms: number,
  attempts: number,
  index = bounds.length - 1
): boolean => {
  if (ms === 0) {
    return true;
  }
  const limit = bounds[index] ?? 0;
  if (limit === 0 || ms % 5 !== 0 || ms > attempts * limit) {
    return false;
  }
  const next = bounds[index - 1] ?? 0;
  for (let used = Math.floor(ms / limit); used >= 0; used -= 1) {
    const rest = ms - used * limit;
    if (rest > (attempts - used) * next) {
      return false;
    }
    if (fitsDuration(rest, attempts - used, index - 1)) {
      return true;
    }
  }
  return false;
};

const consistent = (s: typeof summary.Type) => {
  const {
    attempts,
    requests,
    failures,
    blocked,
    throttles,
    input,
    cacheRead,
    cacheWrite,
  } = s;
  return (
    requests <= attempts &&
    failures <= requests &&
    blocked <= failures &&
    throttles - blocked <= attempts - requests &&
    (input === null || (cacheRead ?? 0) + (cacheWrite ?? 0) <= input) &&
    [input, s.output, cacheRead, cacheWrite].every(
      (n) => n === null || n <= attempts * 2_147_483_647
    ) &&
    (s.generationMs === null || fitsDuration(s.generationMs, attempts)) &&
    (s.actualUsd === null || s.actualUsd <= attempts * 1_000_000) &&
    [s.latency, s.wait].every(
      (bins) =>
        bins.length === bounds.length &&
        bins.reduce((a, b) => a + b, 0) <= requests
    ) &&
    consistentPrices(s)
  );
};

const consistentMeasurement = ({
  measuredTokens,
  summary: s,
}: typeof cell.Type) => {
  if (measuredTokens === undefined) {
    return true;
  }
  if (s.input !== null && s.output !== null) {
    return measuredTokens === s.input + s.output;
  }
  // At least one attempt lacked a counter, so it contributed neither side.
  const limit = (s.attempts - 1) * 2_147_483_647;
  return (
    measuredTokens <=
    Math.min(limit, s.input ?? limit) + Math.min(limit, s.output ?? limit)
  );
};

const checkedHour = (rows: readonly unknown[]) => {
  const valid: Row[] = [];
  const total = empty();
  for (const raw of rows) {
    const decoded = decode(raw);
    if (Option.isNone(decoded)) {
      return [];
    }
    const { bucket, certificate, cells } = decoded.value;
    const seen = new Set<string>();
    const checked: Cell[] = [];
    for (const stored of cells) {
      const { team, provider, model, summary: s } = stored;
      const key = JSON.stringify([team, provider, model]);
      if (seen.has(key) || !consistent(s) || !consistentMeasurement(stored)) {
        return [];
      }
      seen.add(key);
      const value = {
        ...s,
        allFreshUsd: s.allFreshUsd ?? null,
        cacheSavingsUsd: s.cacheSavingsUsd ?? null,
      };
      merge(total, value);
      checked.push({ ...stored, summary: value });
    }
    if (checked.reduce((n, c) => n + c.summary.attempts, 0) > maxAttempts) {
      return [];
    }
    valid.push({ bucket, certificate, cells: checked });
  }
  return [
    total.attempts,
    total.input,
    total.output,
    total.cacheRead,
    total.cacheWrite,
    total.generationMs,
  ].every((n) => n === null || Number.isSafeInteger(n))
    ? valid
    : [];
};

// Omit a malformed hour in full. Dropping a single row could hide a duplicate.
export const hourlyRows = (
  from: number,
  rows: readonly { readonly bucket: number }[]
) =>
  [
    ...Map.groupBy(rows, (row) =>
      Math.floor((row.bucket - from) / (4 * quarter))
    ).values(),
  ].flatMap(checkedHour);
