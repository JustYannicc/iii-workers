// Whose a calendar is and who can see it, from its address and its sharing rules, and that a call
// names the calendar the person read about. The rules name people, groups, domains and everyone; who
// is in a group, who holds the calendar's secret address and an organization's admins they do not
// say.
import { Effect } from "effect";

import { heldTo, leftTo } from "./asks.ts";
import type { AsksFirst } from "./asks.ts";
import { SomebodyElsesPrimary } from "./common.ts";
import { GoogleCalendar, RuleList } from "./google-resources.ts";
import type { GoogleRule } from "./google-resources.ts";
import { PRIMARY, V3 } from "./google.ts";
import type { At } from "./google.ts";
import { service } from "./service.ts";
import { isMade } from "./whose.ts";

export const aclAt = (calendarId: string | undefined, ruleId?: string): At => ({
  params: { calendarId: calendarId ?? PRIMARY, ruleId },
  path: `${V3}/calendars/{calendarId}/acl${ruleId === undefined ? "" : "/{ruleId}"}`,
});

export const calendarAt = (id: string): At => ({
  params: { id },
  path: `${V3}/calendars/{id}`,
});

export const readCalendar = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", ...calendarAt(id) })
    .pipe(service.as(GoogleCalendar));

type Rule = typeof GoogleRule.Type;

// A calendar takes up to 6,000 rules, and a page holds 250
// (https://developers.google.com/workspace/calendar/api/concepts/sharing).
const PAGE = 250;
const MOST_PAGES = 24;

/** What Google answers an account that may not read the rules: only a writer or an owner may. */
const NOT_ALLOWED = 403;

/**
 * Every rule that gives access to the calendar, or null when Google does not let them be read or
 * answers a page without its list, which it does not document leaving out.
 */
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
      if (list.items === undefined) {
        return null;
      }
      found.push(...list.items);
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

/**
 * Whether the calendar may be somebody else's primary one: neither one made beside those, which
 * people share whoever owns it, nor the account's own. A room's, a feed's and a holiday calendar's address counts too, since nobody can tell
 * from it whose day it is. An event's organizer.self says only that the calendar organizes it.
 */
const isAnothersPrimary = (account: string | undefined, calendarId: string) =>
  calendarId === PRIMARY || isMade(calendarId)
    ? Effect.succeed(false)
    : readCalendar(account, PRIMARY).pipe(
        Effect.map(({ id }) => id.toLowerCase() !== calendarId.toLowerCase())
      );

/** Leaves a write to `asking` when the calendar is somebody else's primary one. */
export const notAnothersPrimary = Effect.fnUntraced(
  function* notAnothersPrimary(
    account: string | undefined,
    calendarId: string,
    asking: { readonly id: string }
  ) {
    yield* leftTo(
      asking,
      "anothers_primary",
      yield* isAnothersPrimary(account, calendarId)
    );
  }
);

/** Refuses a write that no function does in somebody else's primary calendar. */
export const neverAnothersPrimary = Effect.fnUntraced(
  function* neverAnothersPrimary(
    account: string | undefined,
    calendarId: string
  ) {
    if (yield* isAnothersPrimary(account, calendarId)) {
      return yield* new SomebodyElsesPrimary({
        function_id: "google-calendar::events::create-any",
      });
    }
  }
);

/**
 * Whether nobody but the account was given access: one person has it, and since the account could
 * read the rules, that is the account. A calendar beside a person's own can have a rule for its own
 * address, which is nobody; a primary calendar's own address is a person's, so that one counts.
 */
const isTheirsAlone = (account: string | undefined, calendarId: string) =>
  rulesOf(account, calendarId).pipe(
    Effect.map((rules) => {
      const given = (rules ?? []).filter(
        ({ scope }) => scope.value !== calendarId || !isMade(calendarId)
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

/** Leaves a write to `asking`, for `reason`, when somebody else has access to the calendar. */
export const onlyTheirs = Effect.fnUntraced(function* onlyTheirs(
  account: string | undefined,
  calendarId: string,
  asking: { readonly id: string },
  reason: AsksFirst["reason"] = "other_calendar"
) {
  yield* leftTo(asking, reason, !(yield* isTheirsAlone(account, calendarId)));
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
