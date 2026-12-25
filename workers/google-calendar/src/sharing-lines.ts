// The lines about who a calendar is shared with, as the person approving reads them. What the calendar
// is called and whom it is shared with are never shortened, so the words between have three lengths.
import {
  address,
  approvalLine,
  line,
  nothing,
  own,
  shorter,
  shown,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { calendar } from "./calendar-lines.ts";
import type { OnCalendar } from "./calendar-lines.ts";
import { fewer } from "./event-parts.ts";
import { calendarCalled, isMade } from "./whose.ts";

type ScopeType = "default" | "domain" | "group" | "user";

/** Whom a rule is for. */
const sharedWith = (type: string, value: string) => {
  if (type === "default") {
    return fewer(own("EVERYONE on the internet"), own("EVERYONE"));
  }
  const kinds = new Map([
    ["domain", own("everyone at ")],
    ["group", own("the group ")],
  ]);
  return line`${kinds.get(type) ?? nothing}${address(value)}`;
};

/** A rule's id, such as user:ada@example.com, as whom it is for. */
const ruleOf = (rule_id: string) => {
  const [type = "", ...value] = rule_id.split(":");
  return { type, who: sharedWith(type, value.join(":")) };
};

/** What each role lets somebody do: in full, in few words, and in the fewest, which say no less. */
const MAY = {
  none: ["see nothing of it", "see nothing of it", "see nothing by this rule"],
  freeBusyReader: [
    "see its name, description and busy times",
    "see its name, description, busy times",
    "see name, description, busy times",
  ],
  reader: [
    "read its events, private ones only as busy",
    "read its events, private as busy",
    "read all, private as busy",
  ],
  writerWithoutPrivateAccess: [
    "change its events and empty its bin, but not private ones, and see who has it",
    "change its events, empty its bin, but not private ones, see who has it",
    "change all, empty its bin, none private, see who has it",
  ],
  writer: [
    "change its events, private ones too, empty its bin and see who has it",
    "change its events, private too, empty its bin, see who has it",
    "change all, private too, empty its bin, see who has it",
  ],
  owner: [
    "change all of it and share it",
    "change all of it and share it",
    "change all and share it",
  ],
} as const;
export type May = keyof typeof MAY;
const THEIR_OWN_BUSY = [
  "see its name, description and busy times, and working hours and place of work if set",
  "see its name, description, busy times, maybe work hours and place",
  "see name, description, busy times, maybe work hours, place",
] as const;

/** What somebody had until then, where room is short: the call holds the role itself. */
const HAD = {
  none: "saw nothing",
  freeBusyReader: "saw busy times",
  reader: "was reader",
  writerWithoutPrivateAccess: "was writer, not private",
  writer: "was writer",
  owner: "was owner",
} as const satisfies Record<May, string>;

/** Every role, the one that lets somebody do least first. */
const ROLES = [
  "none",
  "freeBusyReader",
  "reader",
  "writerWithoutPrivateAccess",
  "writer",
  "owner",
] as const satisfies readonly May[];

/**
 * What a role may do, as Google's table of permissions has it
 * (https://support.google.com/calendar/answer/15716974); private events show as busy to a reader
 * (https://support.google.com/calendar/answer/34580). Whoever sees busy times also sees the working
 * hours and where the person works (https://support.google.com/calendar/answer/18616218), which only a
 * person's own calendar has
 * (https://developers.google.com/workspace/calendar/api/v3/reference/calendars#workingHours).
 */
const may = (role: May, { calendar_id = "" }: OnCalendar) => {
  const [full, short, fewest] =
    role === "freeBusyReader" && !isMade(calendar_id)
      ? THEIR_OWN_BUSY
      : MAY[role];
  return shorter(own(full), own(short), own(fewest));
};

/**
 * Whether Google mails whom a rule is for. It says that taking access away is told to nobody
 * (https://developers.google.com/workspace/calendar/api/v3/reference/acl/patch#sendNotifications),
 * and nothing of a whole domain or everyone.
 */
const told = (type: string, role: May, notify: boolean | undefined) => {
  if (notify === false || role === "none") {
    return fewer(own(". Google mails nobody"), own(". Mails nobody"));
  }
  if (type === "user" || type === "group") {
    return fewer(own(". Google emails them"), own(". Mails them"));
  }
  return type === "default" && notify === undefined
    ? nothing
    : fewer(own(". Google may mail them"), own(". May mail them"));
};

/**
 * Another rule that gives more still counts: one for everyone, a domain or a group they are in
 * (https://support.google.com/calendar/answer/15716974). Said where a call takes something away.
 */
const otherRules = (type: string) =>
  type === "default"
    ? own("another rule")
    : own("another rule or a public calendar");

/** That others may, of a rule that lets nobody see anything, or that ends. */
const unlessOthers = (type: string) =>
  shorter(
    line`, unless ${otherRules(type)} lets them`,
    own(", unless other rules let them")
  );

const OTHERS_STILL = own(". Other rules may still let them");
/** The same of a rule that lets somebody do less than before. */
const othersStay = (type: string) =>
  shorter(
    line`. If ${otherRules(type)} gives them more, that stays`,
    own(". Other rules may give more")
  );

/** That a calendar everybody may see can be found (https://support.google.com/calendar/answer/37082). */
const found = (type: string, role: May) =>
  type === "default" && role !== "none"
    ? shorter(
        own(". It is then PUBLIC and may be found in a search"),
        own(". PUBLIC, may be found in a search"),
        own(". PUBLIC, maybe in searches")
      )
    : nothing;

export const shareLine = (
  input: OnCalendar & {
    readonly notify?: boolean;
    readonly role: May;
    readonly scope_type: ScopeType;
    readonly scope_value?: string;
  }
) => {
  const { role, scope_type } = input;
  const they = fewer(own("they may then"), own("may"));
  const seesNothing = fewer(own("see nothing of it"), own("see nothing"));
  const what =
    role === "none"
      ? line`${seesNothing}${unlessOthers(scope_type)}`
      : may(role, input);
  return approvalLine(
    line`Share ${fewer(calendar(input), calendarCalled(input.calendar_name, input.calendar_id))} with ${sharedWith(scope_type, input.scope_value ?? "")}: ${they} ${what}${found(scope_type, role)}${told(scope_type, role, input.notify)}`,
    { account: input.account }
  );
};

type RuleChange = OnCalendar & {
  readonly notify?: boolean;
  readonly role: May;
  readonly role_now: May;
  readonly rule_id: string;
};

const givesLess = ({ role, role_now }: RuleChange) =>
  ROLES.indexOf(role) < ROLES.indexOf(role_now);

export const updateRuleLine = (input: RuleChange) => {
  const { type, who } = ruleOf(input.rule_id);
  const until = line` (${shorter(
    line`until now ${may(input.role_now, input)}`,
    own(HAD[input.role_now])
  )})`;
  const isLess = givesLess(input);
  const saying = (saysOnly: boolean, before: Said) => {
    const only = saysOnly && isLess && input.role !== "none";
    const then = only ? own(" now only") : own(" then");
    const frame = shorter(
      line`Change sharing of ${calendar(input)} with ${who}: they may${then}`,
      line`Change sharing of ${calendar(input)} with ${who}: may${then}`,
      line`Change ${who} on ${calendarCalled(input.calendar_name, input.calendar_id)}: may${only ? then : nothing}`
    );
    return approvalLine(
      line`${frame} ${may(input.role, input)}${before}${found(type, input.role)}${told(type, input.role, input.notify)}${isLess ? othersStay(type) : nothing}`,
      { account: input.account }
    );
  };
  // What they had until now is in the call, and is the first to go where there is no room; that it is
  // less than before is still said where that fits.
  const least = saying(false, nothing);
  return (
    [saying(true, until), saying(false, until), saying(true, nothing)].find(
      (each) => shown(each) !== undefined
    ) ?? least
  );
};

/** Taking access away never waits for shorter names: ending the rule says less, so it has room. */
export const lessHasNoRoom = (input: RuleChange) =>
  givesLess(input) && shown(updateRuleLine(input)) === undefined
    ? "these names leave no room to show what they may still do: take the access away with google-calendar::acl::delete, and share it again with less"
    : undefined;

export const deleteRuleLine = (
  input: OnCalendar & { readonly rule_id: string }
) => {
  const { type, who } = ruleOf(input.rule_id);
  const then = line`: they can no longer open it${unlessOthers(type)}`;
  return approvalLine(
    line`Stop sharing ${calendar(input)} with ${who}${shorter(then, then, OTHERS_STILL)}`,
    { account: input.account }
  );
};
