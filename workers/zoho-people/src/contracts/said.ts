// The pieces the lines of the functions that ask share: whose it is, over which days, and what the
// call says to the approver.
import type { Whole } from "person-approval/line";

import { inMinutes } from "../dates.ts";
import { personSaid, quoted, whole } from "../words.ts";

/** Another employee by address or name, whole, or the person themselves. */
export const forWhom = (employee: string | undefined, most: number) =>
  employee === undefined ? "you" : personSaid(employee, most);

/** The same for something that is theirs: `your` or `"Grace Hopper"'s`. */
export const whose = (employee: string | undefined, most: number) =>
  employee === undefined ? "your" : `${personSaid(employee, most)}'s`;

/** A name with the id it stands for: two jobs may be called the same. */
export const called = (name: string, id: string) => `${whole(name)} (${id})`;

export const days = ({
  from,
  to,
}: {
  readonly from: string;
  readonly to: string;
}) => (from === to ? from : `${from} to ${to}`);

/** A text the call gives, and what it is; undefined when it gives none. For a name `inQuotes` is `whole`. */
export const said = (
  how: string,
  words: string | undefined,
  most: number,
  isBrief = false,
  inQuotes?: Whole
) =>
  words === undefined
    ? undefined
    : `${how} ${quoted(words, most, isBrief, inQuotes)}`;

/** The same after a comma; nothing when the call gives none. */
export const saying = (
  how: string,
  words: string | undefined,
  most: number,
  inQuotes?: Whole
) =>
  words === undefined ? "" : `, ${said(how, words, most, false, inQuotes)}`;

/** How long, as hours or as a range of the day. */
export const howLongIs = (input: {
  readonly from?: string | undefined;
  readonly hours?: number | undefined;
  readonly to?: string | undefined;
}) =>
  input.hours === undefined
    ? `${input.from} to ${input.to}`
    : `${inMinutes(input.hours)} hours`;

/** How long a time log is from now on: hours take the place of a range it may have had. */
export const howLongNow = (input: Parameters<typeof howLongIs>[0]) =>
  input.hours === undefined
    ? howLongIs(input)
    : `${howLongIs(input)}, no from and to`;

/**
 * Where a request goes: to an approver only where the organisation set one, and else it may be
 * approved by itself, as Zoho says of some requests and implies of others.
 * https://help.zoho.com/portal/en/kb/people/administrator-guide/common-settings/articles/approvals-overview-use-cases
 * https://help.zoho.com/portal/en/kb/people/zoho-people-4-0/employee-handbook-zoho-people-4-0/employee-attendance/articles/zoho-people-employee-attendance
 * https://help.zoho.com/portal/en/kb/people/employee-guide/employee-leave/articles/zoho-people-employee-leave
 */
export const goesTo = (isBrief: boolean) =>
  isBrief
    ? "It goes to the approver, if any"
    : "The approver gets it, or it may count at once where none is set";

/**
 * What cancelling a request may wait for, where the organisation has cancellations approved.
 * https://help.zoho.com/portal/en/kb/people/administrator-guide/common-settings/articles/approvals-overview-use-cases
 */
export const mayWait = (isBrief: boolean) =>
  isBrief
    ? "The approver may have to agree"
    : "If it was approved, the approver may have to agree first";
