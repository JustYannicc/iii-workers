import { ledToByHtml, ledToByText } from "google-suite/led-to";

// What a person approving a change of the vacation reply reads: the whole reply as it will be, what
// stays of the one set now included, and first of all when more people would get it.
import { nothingOf } from "./asks.ts";
import { given, listing, textSaid, timeSaid, yesNo } from "./setting-lines.ts";
import { linksSaid, partsSaid, TOO_LONG } from "./setting-links.ts";
import { nextVacation, openOf } from "./setting-now.ts";
import type { VacationChange } from "./setting-now.ts";
import type { Vacation } from "./setting-shapes.ts";
import type { Line } from "./words.ts";

type Reply = ReturnType<typeof nextVacation>;
type Now = typeof Vacation.Type;

/** A change, and the reply it is made to. */
type Change = VacationChange & {
  readonly account?: string | undefined;
  readonly now: Now;
};

/** Whether a time says when, as Google writes one; with 0 or less nobody could say what it means. */
const isTime = (time: string | undefined) =>
  time === undefined || /^[1-9]\d*$/u.test(time);

/** Whether an automatic reply would end before it starts, which Google does not take. */
const endsFirst = (start: string | undefined, end: string | undefined) =>
  start !== undefined && end !== undefined && Number(start) >= Number(end);

/** From when to when it answers. */
const timesSaid = (
  { endTime, startTime }: Pick<Reply, "endTime" | "startTime">,
  isOn: boolean,
  tight: number
) => {
  if (tight >= 1 && startTime !== undefined && endTime !== undefined) {
    return `${timeSaid(startTime)} to ${timeSaid(endTime)}`;
  }
  const noEnd = tight >= 1 ? "NO END" : "with NO END until it is turned off";
  const until =
    endTime === undefined ? isOn && noEnd : `until ${timeSaid(endTime)}`;
  const from = given(startTime, (at) => `from ${timeSaid(at)}`);
  return listing(from, until) || undefined;
};

// Who gets a vacation reply, and until when: "only available for Google Workspace users" is the limit
// to the own domain, and of a text and an HTML the HTML is used
// (https://developers.google.com/workspace/gmail/api/reference/rest/v1/VacationSettings). It can be
// on "indefinitely" (https://developers.google.com/workspace/gmail/api/guides/vacation_settings), and
// a signature "shows below the reply" (https://support.google.com/mail/answer/25922).
const refusedFor = (input: Change, next: Reply) => {
  const { account: _, now, ...change } = input;
  const reach = {
    enableAutoReply: next.enableAutoReply,
    restrictToContacts: next.restrictToContacts,
    restrictToDomain: next.restrictToDomain,
  };
  const html = next.responseBodyHtml ?? "";
  const isUnused =
    (input.responseBodyPlainText ?? "") !== "" &&
    input.responseBodyHtml === undefined &&
    html !== "";
  if (isUnused && now.responseBodyPlainText !== input.responseBodyPlainText) {
    return "the HTML set now would go out instead of the text given; give responseBodyHtml too, empty to take it away";
  }
  if ([next.startTime, next.endTime].some((time) => !isTime(time))) {
    return "a time is a number of milliseconds since 1970, as text, or null for none; give startTime and endTime as such";
  }
  if (endsFirst(next.startTime, next.endTime)) {
    return "the vacation reply ends before it starts";
  }
  const texts = [next.responseSubject, next.responseBodyPlainText, html];
  return (
    nothingOf({
      enableAutoReply: change.enableAutoReply,
      endTime: change.endTime,
      responseBodyHtml: change.responseBodyHtml,
      responseBodyPlainText: change.responseBodyPlainText,
      responseSubject: change.responseSubject,
      restrictToContacts: change.restrictToContacts,
      restrictToDomain: change.restrictToDomain,
      startTime: change.startTime,
    }) ??
    openOf(reach) ??
    (next.enableAutoReply === true && texts.every((text) => (text ?? "") === "")
      ? "a vacation reply needs a subject or a text"
      : undefined)
  );
};

const LIMITS = ["restrictToContacts", "restrictToDomain"] as const;

/** Said before anything else when more people would get the reply than now, or could. */
const moreSaid = (now: Now, next: Reply, isAmple: boolean) => {
  if (next.enableAutoReply !== true) {
    return "";
  }
  if (now.enableAutoReply !== true) {
    return "Turn ON: ";
  }
  const isLonger =
    (now.endTime !== undefined &&
      Number(next.endTime ?? Number.POSITIVE_INFINITY) > Number(now.endTime)) ||
    (now.startTime !== undefined &&
      Number(next.startTime ?? 0) < Number(now.startTime));
  const than = isAmple ? " than now" : "";
  if (
    isLonger ||
    LIMITS.some((each) => now[each] === true && next[each] !== true)
  ) {
    return `REACHES MORE${than}: `;
  }
  // Gmail does not say whether there is a limit now.
  return LIMITS.some((each) => now[each] === undefined && next[each] !== true)
    ? `MAY REACH MORE${than}: `
    : "";
};

export const vacationLine = (input: Change): Line => {
  const next = nextVacation(input, input.now);
  const html = next.responseBodyHtml ?? "";
  const parts = partsSaid(html);
  // Beside an HTML nobody gets the text.
  const links =
    html === ""
      ? ledToByText(next.responseBodyPlainText ?? "")
      : ledToByHtml(html);
  return {
    account: input.account,
    refused: refusedFor(input, next),
    ...(links.length > 0 && { tooLong: TOO_LONG }),
    says: ({ isAmple, most, tight }) => {
      const isOn = next.enableAutoReply === true;
      const isBesideHtml = html !== "";
      const unused = isAmple ? "text (NOT used beside HTML)" : "UNUSED text";
      const what = listing(
        // Whom it reaches first, in the same words whatever room there is.
        yesNo(next.restrictToContacts, "only contacts", "not only contacts"),
        yesNo(
          next.restrictToDomain,
          "only the own domain (if Workspace)",
          "any domain"
        ),
        textSaid("subject", next.responseSubject, most),
        isBesideHtml && tight >= 1 && (next.responseBodyPlainText ?? "") !== ""
          ? "text UNUSED"
          : textSaid(
              isBesideHtml ? unused : "text",
              next.responseBodyPlainText,
              most
            ),
        textSaid("HTML", next.responseBodyHtml, most),
        parts,
        linksSaid(links, { isAmple, tight }),
        isOn &&
          (isAmple
            ? "a signature, if one is set, below it"
            : "signature if set"),
        timesSaid(next, isOn, tight)
      );
      const isForAll =
        next.restrictToContacts !== true && next.restrictToDomain !== true;
      const answers = isForAll
        ? "Answer whoever writes, by itself"
        : "Answer mail by itself";
      const whole = isAmple ? ". That is the whole reply after the change" : "";
      return `${moreSaid(input.now, next, isAmple)}${isOn ? answers : "Set the vacation reply, turned OFF"}: ${what}${whole}`;
    },
  };
};
