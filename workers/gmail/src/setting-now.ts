// What a setting will be after a change: the fields a call gives, laid over those it has now. Google
// replaces a setting with what is sent and does not say what becomes of a field left out, so every
// field is sent, and one that neither the call nor Gmail says is refused rather than left to chance.
import { Predicate } from "effect";

import type { Imap, Pop, Vacation } from "./setting-shapes.ts";

/** A value that says something: Google's "…Unspecified" leaves a field as open as none does. */
const said = <A extends string, Open extends A>(
  value: A | undefined,
  open: Open
) => {
  const isSaid = (each: A | undefined): each is Exclude<A, Open> =>
    Predicate.isNotUndefined(each) && each !== open;
  return isSaid(value) ? value : undefined;
};

type ImapNow = typeof Imap.Type;
export const nextImap = (input: ImapNow, now: ImapNow) => ({
  autoExpunge: input.autoExpunge ?? now.autoExpunge,
  enabled: input.enabled ?? now.enabled,
  expungeBehavior:
    said(input.expungeBehavior, "expungeBehaviorUnspecified") ??
    said(now.expungeBehavior, "expungeBehaviorUnspecified"),
  maxFolderSize: input.maxFolderSize ?? now.maxFolderSize,
});

type PopNow = typeof Pop.Type;
export const nextPop = (input: PopNow, now: PopNow) => ({
  accessWindow:
    said(input.accessWindow, "accessWindowUnspecified") ??
    said(now.accessWindow, "accessWindowUnspecified"),
  disposition:
    said(input.disposition, "dispositionUnspecified") ??
    said(now.disposition, "dispositionUnspecified"),
});

type VacationNow = typeof Vacation.Type;
/** What a call changes of a vacation reply; a time given as null is taken away. */
export type VacationChange = Omit<VacationNow, "endTime" | "startTime"> & {
  readonly endTime?: string | null;
  readonly startTime?: string | null;
};
const timeOf = (given: string | null | undefined, now: string | undefined) =>
  given === undefined ? now : (given ?? undefined);
export const nextVacation = (input: VacationChange, now: VacationNow) => ({
  enableAutoReply: input.enableAutoReply ?? now.enableAutoReply,
  endTime: timeOf(input.endTime, now.endTime),
  responseBodyHtml: input.responseBodyHtml ?? now.responseBodyHtml,
  responseBodyPlainText:
    input.responseBodyPlainText ?? now.responseBodyPlainText,
  responseSubject: input.responseSubject ?? now.responseSubject,
  restrictToContacts: input.restrictToContacts ?? now.restrictToContacts,
  restrictToDomain: input.restrictToDomain ?? now.restrictToDomain,
  startTime: timeOf(input.startTime, now.startTime),
});

/** The fields that neither the call nor Gmail says, as the reason to refuse the call. */
export const openOf = (
  next: Readonly<Record<string, string | number | boolean | undefined>>
) => {
  const names = Object.keys(next).filter((name) => next[name] === undefined);
  return names.length === 0
    ? undefined
    : `Gmail does not say what ${names.join(", ")} is now, so leaving it out could change it; give it too`;
};
