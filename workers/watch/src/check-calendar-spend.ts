import { DateTime, Option, Schema } from "effect";

import { projectCalendarSpend } from "./calendar-spend.ts";
import { dateStart } from "./calendar.ts";
import { decodeInput, readInput, write } from "./offline-json.ts";

const date = Schema.String.check(
  Schema.isPattern(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/u)
);
const interval = { from: date, to: date, complete: Schema.Literal(true) };
const accrued = Schema.Struct({
  ...interval,
  fixedUsd: Schema.Finite,
  meteredMicros: Schema.Int,
});
const remaining = Schema.Struct({
  ...interval,
  commitments: Schema.Array(
    Schema.Struct({ at: date, usd: Schema.Finite })
  ).check(Schema.isMaxLength(366)),
  meteredMicrosPerWeek: Schema.Int,
});
const month = {
  schema: Schema.Literal("watch-calendar-spend-v1"),
  scope: Schema.Literal("pool"),
  currency: Schema.Literal("USD"),
  zone: Schema.NonEmptyString.check(Schema.isMaxLength(128)),
  asOf: date,
  monthToDate: accrued,
  monthRemaining: remaining,
};
const decode = decodeInput(
  Schema.Union([
    Schema.Struct({ ...month, period: Schema.Literal("month") }),
    Schema.Struct({
      ...month,
      period: Schema.Literal("year"),
      beforeMonth: accrued,
      afterMonth: remaining,
    }),
  ])
);

const localDates = (zone: DateTime.TimeZone) => {
  const at = (value: string) => {
    const start = dateStart(
      Number(value.slice(0, 4)),
      Number(value.slice(5, 7)),
      Number(value.slice(8)),
      zone
    );
    if (start === null) {
      throw new RangeError("Invalid local date");
    }
    return start;
  };
  const paid = (row: typeof accrued.Type) => ({
    ...row,
    from: at(row.from),
    to: at(row.to),
  });
  const due = (row: typeof remaining.Type) => ({
    ...row,
    from: at(row.from),
    to: at(row.to),
    commitments: row.commitments.map((charge) => ({
      at: at(charge.at),
      usd: charge.usd,
    })),
  });
  return { at, paid, due };
};

export const checkCalendarSpend = (bytes: Uint8Array) => {
  try {
    const parsed = decode(bytes);
    if (Option.isNone(parsed)) {
      return null;
    }
    const input = parsed.value;
    const zone = DateTime.zoneMakeNamed(input.zone);
    if (Option.isNone(zone)) {
      return null;
    }
    const { at, paid, due } = localDates(zone.value);
    const result = projectCalendarSpend({
      scope: input.scope,
      zone: input.zone,
      asOf: at(input.asOf),
      monthToDate: paid(input.monthToDate),
      monthRemaining: due(input.monthRemaining),
      beforeMonth: input.period === "year" ? paid(input.beforeMonth) : null,
      afterMonth: input.period === "year" ? due(input.afterMonth) : null,
    });
    const amount =
      input.period === "month"
        ? result.calendarMonthUsd
        : result.calendarYearUsd;
    if (amount === null) {
      return null;
    }
    return {
      period: input.period,
      currency: input.currency,
      amount:
        amount.denominator === 1n
          ? String(amount.numerator)
          : `${amount.numerator}/${amount.denominator}`,
    };
  } catch {
    // Invalid JSON and date errors can contain the original input.
    return null;
  }
};

const help = `Usage: node workers/watch/src/check-calendar-spend.ts < input.json
Read one UTF-8 JSON object (up to 2 MiB) for one pool. No service calls.
Use schema "watch-calendar-spend-v1", scope "pool", currency "USD",
period "month" or "year", zone and asOf (local YYYY-MM-DD).
Supply complete monthToDate and monthRemaining intervals. For a year
also supply beforeMonth and afterMonth. Each interval needs from, to
(exclusive) and complete: true. Accrued costs use fixedUsd and meteredMicros.
Remaining costs use commitments [{at, usd}] and meteredMicrosPerWeek.
Use one total per due date. Leave unknown costs unknown.
See workers/watch/README.md
and workers/watch/tests/calendar-spend.example.json.
Output: period, currency and exact amount as an integer or fraction string.
Exit 0 for success, 1 for withheld estimates, 2 for usage or I/O errors.
`;

const main = () => {
  if (process.argv.length === 3 && process.argv[2] === "--help") {
    return write(1, help, 0);
  }
  if (process.argv.length !== 2) {
    return write(2, "Expected Watch JSON on stdin or --help.\n", 2);
  }
  try {
    const result = checkCalendarSpend(readInput());
    return result === null
      ? write(2, "Calendar spend estimate withheld.\n", 1)
      : write(1, `${JSON.stringify(result)}\n`, 0);
  } catch {
    return write(2, "Cannot read or write the calendar spend check.\n", 2);
  }
};

if (import.meta.main) {
  process.exitCode = main();
}
