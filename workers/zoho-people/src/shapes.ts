/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The field shapes every contract shares.
import { Schema } from "effect";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Zoho People function can fail with. The first two say what a person has to do. */
export const { Failure, account } = service;

const NOT_THEIRS = {
  not_a_timer: "was not made by a timer",
  made_by_a_timer:
    "was made by a timer, and Zoho does not say what becomes of its stretches when its day or length changes",
  not_paused: "has its timer running already, or Zoho did not say",
  other_employee: "is under another address than the employee's named",
  owner_not_said: "was not found, or Zoho did not say whose it is",
  somebody_else: "is under another address than this account's",
  unreadable:
    "could not be read whole, so what it was could not have been handed back",
} as const;

/** The time log is not the one it was taken for (whose, a timer's, paused), or that could not be told. */
export class NotTheirTime extends Schema.TaggedError<NotTheirTime>()(
  "NotTheirTime",
  {
    time_log_id: Schema.String,
    why: Schema.Literals([
      "somebody_else",
      "other_employee",
      "owner_not_said",
      "not_a_timer",
      "made_by_a_timer",
      "not_paused",
      "unreadable",
    ]),
  }
) {
  override get message() {
    return `Time log ${this.time_log_id} in Zoho People ${NOT_THEIRS[this.why]}, so nothing was changed.`;
  }
}

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

/** An optional text field with what it means. */
export const text = (description: string) =>
  optional(Schema.String, description);

/** The day a text starts with is one the calendar has: 2026-02-31 would count on into March. */
const isOnCalendar = Schema.makeFilter((written: string) => {
  const day = written.slice(0, 10);
  const at = Date.parse(`${day}T00:00:00Z`);
  return (
    (!Number.isNaN(at) && new Date(at).toISOString().startsWith(day)) ||
    "that day does not exist"
  );
});

/** A calendar day, as 2026-03-05. */
export const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u),
  isOnCalendar
).annotate({ description: "A day, as YYYY-MM-DD." });

/** A time of day on the clock where the person works, as 09:30. */
export const Clock = Schema.String.check(
  Schema.isPattern(/^(?:[01]\d|2[0-3]):[0-5]\d$/u)
).annotate({ description: "A time of day, as HH:MM on a 24-hour clock." });

/** A local date and time, without a zone, as 2026-03-05T09:30. */
export const LocalTime = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/u
  ),
  isOnCalendar
).annotate({
  description:
    "A local date and time, as YYYY-MM-DDTHH:MM, in the person's own time zone in Zoho People.",
});

/** A Zoho record id: digits, kept as text because they are longer than a number holds. */
export const Id = Schema.String.check(Schema.isPattern(/^\d{1,30}$/u)).annotate(
  { description: "A Zoho People id, as digits." }
);

export const Email = Schema.String.check(
  Schema.isPattern(/^[^@\s]+@[^@\s]+$/u)
).annotate({ description: "An email address." });

/** Whose records: the person the account signed in as, unless another employee is named. */
export const employee = optional(
  Email,
  "Another employee's work email. Leave out for the person the account signed in as; reading or changing someone else's records needs the rights to in Zoho People."
);

export const Hours = Schema.Finite.annotate({
  description: "Hours as a decimal: 7.75 is seven hours and 45 minutes.",
});

/** A named thing an answer refers to, such as a job's project. */
export const Named = Schema.Struct({ id: Id, name: Schema.String });
export type Named = typeof Named.Type;

const Index = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
export const leftOutField = optional(
  Schema.Int.check(Schema.isGreaterThan(0)),
  "Rows Zoho returned that could not be read, including individual days of a leave or holiday. Absent when every row was read."
);
export const offset = optional(
  Index,
  "How many to skip, for the page after one that said more: true. 0 unless given."
);
export const limit = optional(
  Schema.Int.check(Schema.isBetween({ maximum: 200, minimum: 1 })),
  "Most to return, 200 unless given."
);

/** Whether a function reads or writes, spread into its contract. */
export { reads, writes } from "zoho-suite";

/** What something a call names by its id is called, which the person approving reads. */
export const nameNow = (what: string) =>
  Schema.NonEmptyString.annotate({
    description: `What the ${what} is called in Zoho People. The person reads it when approving, and nothing is sent when Zoho calls it otherwise.`,
  });

/** Whose request a call names by its id. */
export const employee_name = optional(
  Schema.NonEmptyString,
  "Whose it is, by the name Zoho People shows, when it is another employee's. Leave out for the person's own; nothing is changed when it is somebody else's."
);
