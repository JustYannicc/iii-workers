// The lines about who a calendar is shared with, as the person approving reads them. What the calendar
// is called and whom it is shared with are never shortened, so the words between have three lengths.
import { calendar } from "./calendar-lines.ts";
import type { OnCalendar } from "./calendar-lines.ts";
import { hasSpare } from "./event-parts.ts";
import { isMade } from "./whose.ts";
import { whole } from "./words.ts";
import type { Line, Room } from "./words.ts";

type ScopeType = "default" | "domain" | "group" | "user";

/** Whom a rule is for. */
const sharedWith = (type: string, value: string) => {
  if (type === "default") {
    return "EVERYONE on the internet";
  }
  const kinds = new Map([
    ["domain", "everyone at "],
    ["group", "the group "],
  ]);
  return `${kinds.get(type) ?? ""}${whole(value)}`;
};

/** A rule's id, such as user:ada@example.com, as whom it is for. */
const ruleOf = (rule_id: string) => {
  const [type = "", ...value] = rule_id.split(":");
  return { type, who: sharedWith(type, value.join(":")) };
};

type Wordings = readonly [full: string, short: string, fewest: string];

/** Nothing in these lines can be cut but their own words, so there is a third way to say each. */
const inWords = ([full, short, fewest]: Wordings, room: Room) => {
  if (room.isAmple) {
    return full;
  }
  return hasSpare(room) ? short : fewest;
};

/** What each role lets somebody do: in full, in few words, and in the fewest, which say the least. */
const MAY = {
  none: ["see nothing of it", "see nothing of it", "see nothing"],
  freeBusyReader: [
    "see its name and busy times",
    "see its name and busy times",
    "see busy times",
  ],
  reader: [
    "read its events, private ones only as busy",
    "read its events, private as busy",
    "read all, private as busy",
  ],
  writerWithoutPrivateAccess: [
    "change its events and empty its bin, but not private ones, and see who has it",
    "change all but private events",
    "change all but private",
  ],
  writer: [
    "change its events, private ones too, empty its bin and see who has it",
    "change its events, private too",
    "change all, private too",
  ],
  owner: [
    "change all of it and share it",
    "change all of it and share it",
    "change all and share it",
  ],
} as const;
export type May = keyof typeof MAY;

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
const may = (role: May, { calendar_id = "" }: OnCalendar, room: Room) =>
  inWords(
    role !== "freeBusyReader" || isMade(calendar_id)
      ? MAY[role]
      : [
          "see its name and busy times, and working hours and place of work if set",
          "see its name, busy times, maybe where one works",
          "see busy times",
        ],
    room
  );

/**
 * Whether Google mails whom a rule is for. It says that taking access away is told to nobody
 * (https://developers.google.com/workspace/calendar/api/v3/reference/acl/patch#sendNotifications),
 * and nothing of a whole domain or everyone.
 */
const told = (
  type: string,
  role: May,
  notify: boolean | undefined,
  room: Room
) => {
  if (notify === false || role === "none") {
    return hasSpare(room) ? ". Google mails nobody" : ". Mails nobody";
  }
  if (type === "user" || type === "group") {
    return hasSpare(room) ? ". Google emails them" : ". Mails them";
  }
  if (type === "default" && notify === undefined) {
    return "";
  }
  return hasSpare(room) ? ". Google may mail them" : ". May mail them";
};

/** That a calendar everybody may see can be found (https://support.google.com/calendar/answer/37082). */
const found = (type: string, role: May, room: Room) =>
  type === "default" && role !== "none"
    ? inWords(
        [
          ". It is then PUBLIC and may be found in a search",
          ". PUBLIC, may be found in a search",
          ". PUBLIC",
        ],
        room
      )
    : "";

export const shareLine = (
  input: OnCalendar & {
    readonly notify?: boolean;
    readonly role: May;
    readonly scope_type: ScopeType;
    readonly scope_value?: string;
  }
): Line => ({
  account: input.account,
  says: (room) =>
    `Share ${calendar(input)} with ${sharedWith(input.scope_type, input.scope_value ?? "")}: they may then ${may(input.role, input, room)}${found(input.scope_type, input.role, room)}${told(input.scope_type, input.role, input.notify, room)}`,
});

/**
 * Another rule that gives more still counts: one for everyone, a domain or a group they are in
 * (https://support.google.com/calendar/answer/15716974). Said where a call takes something away.
 */
const otherRules = (type: string) =>
  type === "default" ? "another rule" : "another rule or a public calendar";

export const updateRuleLine = (
  input: OnCalendar & {
    readonly notify?: boolean;
    readonly role: May;
    readonly role_now: May;
    readonly rule_id: string;
  }
): Line => ({
  account: input.account,
  says: (room) => {
    const { type, who } = ruleOf(input.rule_id);
    const isLess = ROLES.indexOf(input.role) < ROLES.indexOf(input.role_now);
    const more = isLess
      ? inWords(
          [
            `. If ${otherRules(type)} gives them more, that stays`,
            ". Other rules may still let them",
            "",
          ],
          room
        )
      : "";
    const frame = inWords(
      [
        `Change sharing of ${calendar(input)} with ${who}: they may then`,
        `Change sharing of ${calendar(input)} with ${who}: may then`,
        `Change ${who} on ${calendar(input)}: may`,
      ],
      room
    );
    return `${frame} ${may(input.role, input, room)} (${hasSpare(room) ? "until now" : "was"} ${may(input.role_now, input, room)})${found(type, input.role, room)}${told(type, input.role, input.notify, room)}${more}`;
  },
});

export const deleteRuleLine = (
  input: OnCalendar & { readonly rule_id: string }
): Line => ({
  account: input.account,
  says: () => {
    const { type, who } = ruleOf(input.rule_id);
    return `Stop sharing ${calendar(input)} with ${who}: they can no longer open it, unless ${otherRules(type)} lets them`;
  },
});
