// Who can see a calendar, from its sharing rules, and that a call names the calendar the person
// read about. The rules name people, groups, domains and everyone; who is in a group, who holds the
// calendar's secret address and an organization's admins they do not say.
import { Effect } from "effect";

import { heldTo, leftTo } from "./asks.ts";
import { GoogleCalendar, RuleList } from "./google-resources.ts";
import type { GoogleRule } from "./google-resources.ts";
import { PRIMARY, V3 } from "./google.ts";
import type { At } from "./google.ts";
import { service } from "./service.ts";

export const aclAt = (calendarId: string | undefined, ruleId?: string): At => ({
  params: { calendarId: calendarId ?? PRIMARY, ruleId },
  path: `${V3}/calendars/{calendarId}/acl${ruleId === undefined ? "" : "/{ruleId}"}`,
});

export const calendarAt = (id: string): At => ({
  params: { id },
  path: `${V3}/calendars/{id}`,
});

type Rule = typeof GoogleRule.Type;

// A calendar takes up to 6,000 rules, and a page holds 250
// (https://developers.google.com/workspace/calendar/api/concepts/sharing).
const PAGE = 250;
const MOST_PAGES = 24;

/** What Google answers an account that may not read the rules: only a writer or an owner may. */
const NOT_ALLOWED = 403;

/** Every rule that gives access to the calendar, or null when Google does not let them be read. */
const rulesOf = (account: string | undefined, calendarId: string) =>
  Effect.gen(function* rules() {
    const found: Rule[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < MOST_PAGES; page += 1) {
      const list: typeof RuleList.Type = yield* service
        .send({
          account,
          method: "GET",
          ...aclAt(calendarId),
          query: { maxResults: PAGE, pageToken },
        })
        .pipe(service.as(RuleList));
      found.push(...(list.items ?? []));
      pageToken = list.nextPageToken;
      if (pageToken === undefined) {
        return found.filter(({ role }) => role !== "none");
      }
    }
    return null;
  }).pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      refused.status === NOT_ALLOWED
        ? Effect.succeed(null)
        : Effect.fail(refused)
    )
  );

/** Whether everyone on the internet can see the calendar, busy times alone included, or may. */
const isPublic = (account: string | undefined, calendarId: string) =>
  rulesOf(account, calendarId).pipe(
    Effect.map(
      (rules) =>
        rules === null || rules.some(({ scope }) => scope.type === "default")
    )
  );

/** Where the addresses of calendars beside people's own are: a primary one has its person's. */
const OF_NOBODY = "@group.calendar.google.com";

/**
 * Whether nobody but the account was given access: one person has it, and since the account could
 * read the rules, that is the account. A calendar beside a person's own can have a rule for its own
 * address, which is nobody; a primary calendar's own address is a person's, so that one counts.
 */
const isTheirsAlone = (account: string | undefined, calendarId: string) =>
  rulesOf(account, calendarId).pipe(
    Effect.map((rules) => {
      const given = (rules ?? []).filter(
        ({ scope }) =>
          scope.value !== calendarId || !calendarId.endsWith(OF_NOBODY)
      );
      return given.length === 1 && given[0]?.scope.type === "user";
    })
  );

/** Leaves a write to `asking` when what it writes could be seen by everyone. */
export const notPublic = Effect.fnUntraced(function* notPublic(
  account: string | undefined,
  calendarId: string,
  asking: { readonly id: string }
) {
  yield* leftTo(
    asking,
    "public_calendar",
    yield* isPublic(account, calendarId)
  );
});

/** Leaves a write to `asking` when somebody else has access to where it would put the event. */
export const notToOthers = Effect.fnUntraced(function* notToOthers(
  account: string | undefined,
  destination: string,
  asking: { readonly id: string }
) {
  yield* leftTo(
    asking,
    "other_calendar",
    !(yield* isTheirsAlone(account, destination))
  );
});

/** Fails with NotWhatWasApproved unless the calendar is public as the call says. */
export const isPublicAs = Effect.fnUntraced(function* isPublicAs(
  account: string | undefined,
  calendarId: string,
  said: boolean
) {
  yield* heldTo(
    "calendar",
    "public_or_not",
    (yield* isPublic(account, calendarId)) === said
  );
});

export const readCalendar = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", ...calendarAt(id) })
    .pipe(service.as(GoogleCalendar));

/** The calendar, once it is called as the call says; fails with NotWhatWasApproved otherwise. */
export const isCalled = (
  account: string | undefined,
  calendarId: string | undefined,
  name: string
) =>
  readCalendar(account, calendarId ?? PRIMARY).pipe(
    Effect.tap(({ id, summary }) =>
      heldTo("calendar", "other_name", (summary ?? id) === name)
    )
  );
