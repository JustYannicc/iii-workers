import { readSync, writeSync } from "node:fs";

import { Option, Schema } from "effect";

const hour = 3_600_000;
const limit = 2 * 1024 * 1024;
const time = Schema.Int.check(
  Schema.isBetween({ minimum: 0, maximum: 8_640_000_000_000_000 })
);
const history = Schema.Struct({
  schema: Schema.Literal("watch-hourly-availability-v1"),
  source: Schema.Literal("independent-service-checks"),
  from: time,
  to: time,
  asOf: time,
  schedule: Schema.Struct({
    intervalMs: Schema.Int.check(
      Schema.isBetween({ minimum: 1000, maximum: hour })
    ),
    offsetMs: Schema.Int.check(
      Schema.isBetween({ minimum: 0, maximum: hour - 1 })
    ),
  }),
  checks: Schema.Array(
    Schema.Struct({
      scheduledAt: time,
      checkedAt: time,
      failed: Schema.Boolean,
    })
  ).check(Schema.isMaxLength(32_768)),
});
const decode = Schema.decodeUnknownOption(history, {
  onExcessProperty: "error",
});

const summarize = (
  from: number,
  expected: number,
  observed: number,
  failed: number
) => {
  const missing = expected - observed;
  let state: "unknown" | "available" | "unavailable" | "mixed" = "unknown";
  if (missing === 0) {
    state = "mixed";
    if (failed === 0) {
      state = "available";
    }
    if (failed === expected) {
      state = "unavailable";
    }
  }
  return {
    from,
    to: from + hour,
    state,
    expected,
    observed,
    failed,
    missing,
    availability: missing === 0 ? (observed - failed) / expected : null,
  };
};

const calculate = ({
  from,
  to,
  asOf,
  schedule,
  checks,
}: typeof history.Type) => {
  const { intervalMs, offsetMs } = schedule;
  if (
    from % hour !== 0 ||
    to % hour !== 0 ||
    from >= to ||
    to > asOf ||
    to - from > 168 * hour ||
    offsetMs >= intervalMs
  ) {
    return null;
  }
  // Index by scheduled instant. Retries cannot erase a failure or fill an
  // absent slot. A completion must belong to its own slot and UTC hour.
  const slots = new Map<number, boolean>();
  for (const { scheduledAt, checkedAt, failed } of checks) {
    if (
      scheduledAt < from ||
      scheduledAt >= to ||
      scheduledAt % intervalMs !== offsetMs ||
      checkedAt < scheduledAt ||
      checkedAt - scheduledAt >= intervalMs ||
      checkedAt - scheduledAt >= hour - (scheduledAt % hour)
    ) {
      return null;
    }
    slots.set(scheduledAt, failed || slots.get(scheduledAt) === true);
  }
  const hours = [];
  for (let start = from; start < to; start += hour) {
    // Compute the phase from the epoch so a seven-minute schedule, for
    // example, keeps its cadence across hour and input boundaries.
    const first = (offsetMs + intervalMs - (start % intervalMs)) % intervalMs;
    let expected = 0;
    let observed = 0;
    let failed = 0;
    for (let offset = first; offset < hour; offset += intervalMs) {
      expected += 1;
      const failure = slots.get(start + offset);
      if (failure !== undefined) {
        observed += 1;
        if (failure) {
          failed += 1;
        }
      }
    }
    hours.push(summarize(start, expected, observed, failed));
  }
  return { hours };
};

// As in the runway command, reject duplicate keys and numeric spellings
// that JSON.parse could silently round onto a valid schedule boundary.
const compact = (text: string) => text.replaceAll(/[ \t\r\n]/gu, "");
export const checkHourlyAvailability = (bytes: Uint8Array) => {
  if (bytes.length > limit) {
    return null;
  }
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const value: unknown = JSON.parse(text);
    if (compact(JSON.stringify(value)) !== compact(text)) {
      return null;
    }
    const parsed = decode(value);
    return Option.isSome(parsed) ? calculate(parsed.value) : null;
  } catch {
    return null;
  }
};
const readInput = () => {
  const bytes = Buffer.alloc(limit + 1);
  let size = 0;
  while (size < bytes.length) {
    const count = readSync(0, bytes, size, bytes.length - size, null);
    if (count === 0) {
      break;
    }
    size += count;
  }
  return bytes.subarray(0, size);
};

// A stream can emit an error after main returns. Finish the short write
// here so a closed pipe cannot print a stack trace with local paths.
const write = (fd: 1 | 2, line: string, code: 0 | 1 | 2) => {
  try {
    return writeSync(fd, line) === Buffer.byteLength(line) ? code : 2;
  } catch {
    return 2;
  }
};

const main = () => {
  if (process.argv.length !== 2) {
    return write(2, "Expected Watch JSON on stdin and no arguments.\n", 2);
  }
  try {
    const answer = checkHourlyAvailability(readInput());
    if (answer === null) {
      return write(2, "Invalid service check history.\n", 1);
    }
    return write(1, `${JSON.stringify(answer)}\n`, 0);
  } catch {
    return write(2, "Cannot read or write the service check history.\n", 2);
  }
};

if (import.meta.main) {
  process.exitCode = main();
}
