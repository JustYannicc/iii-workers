// Changes in words: the sentence a person approves is built here from the call's own input and
// what the form showed, so it says exactly what changes.
import type {
  EmploymentType,
  End,
  LocationType,
  Visibility,
  YearMaybeMonth,
} from "./shapes.ts";

export const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** The words LinkedIn's English forms use for each kind, which the select is chosen by. */
export const EMPLOYMENT = {
  apprenticeship: "Apprenticeship",
  contract: "Contract",
  freelance: "Freelance",
  full_time: "Full-time",
  internship: "Internship",
  part_time: "Part-time",
  seasonal: "Seasonal",
  self_employed: "Self-employed",
} as const satisfies Record<EmploymentType, string>;

export const LOCATION = {
  hybrid: "Hybrid",
  on_site: "On-site",
  remote: "Remote",
} as const satisfies Record<LocationType, string>;

/** Who sees Open to work, in words. */
export const SEEN = {
  all_members: "all LinkedIn members",
  recruiters_only: "recruiters only",
} as const satisfies Record<Visibility, string>;

export const quoted = (text: string) => JSON.stringify(text);

export const when = (date: YearMaybeMonth) =>
  date.month === undefined
    ? String(date.year)
    : `${MONTHS[date.month - 1] ?? ""} ${date.year}`;

export const until = (end: End) => (end === "present" ? "present" : when(end));

/** "a, b and c". */
export const listed = (parts: readonly string[]) =>
  parts.length <= 1
    ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1) ?? ""}`;

/** An entry as the person knows it: what its form showed, else its id. */
export const entry = (
  kind: string,
  id: string,
  shown: readonly (string | null | undefined)[]
) => {
  const named = shown.filter(
    (s): s is string => s !== null && s !== undefined && s !== ""
  );
  return named.length === 0
    ? `the ${kind} with id ${id}`
    : `the ${kind} ${quoted(named.join(" at "))} (id ${id})`;
};

/** A field's change in words, when the call names the field. */
export const said = <A>(
  value: A | undefined,
  words: (named: A) => string
): string[] => (value === undefined ? [] : [words(value)]);

/** Whether LinkedIn tells the person's network of a new entry, in words: off unless asked. */
export const sharing = (share: boolean | undefined) =>
  share === true
    ? "shared with the person's network"
    : "not shared with the person's network";

/** Who sees a change once saved, as the person approves it, in its sentence. */
export const seenBy = (audience: string) => `, seen by ${audience}`;
