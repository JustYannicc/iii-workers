// The lines about Google Calendar's own kinds of event: out of office, focus time that declines
// invitations, and where the person works. Each is on the account's own calendar.
import { seenByAll } from "./event-lines.ts";
import { hasSpare } from "./event-parts.ts";
import { spanOf } from "./span.ts";
import type { Span } from "./span.ts";
import { plainly, quoted, whole } from "./words.ts";
import type { Line, Room } from "./words.ts";

interface Marked extends Span {
  readonly public_calendar: boolean;
}

interface Declining extends Marked {
  readonly account?: string | undefined;
  readonly auto_decline?: "all" | "new" | "none";
  readonly decline_message?: string;
  readonly summary?: string;
}

/** Which invitations Google declines, and that their organizers are told. */
const declined = (input: Declining, { isAmple, most }: Room) => {
  const { auto_decline = "none", decline_message } = input;
  if (auto_decline === "none") {
    return decline_message === undefined
      ? ""
      : `. Declines nothing, but keeps the note ${quoted(decline_message, most)}`;
  }
  const which =
    auto_decline === "all"
      ? `all${isAmple ? " invitations" : ""} then, accepted ones too`
      : "new invitations then";
  const note =
    decline_message === undefined
      ? ""
      : `, noting ${quoted(decline_message, most)}`;
  return `. DECLINES ${which}${note}; organizers ${isAmple ? "are " : ""}told`;
};

/**
 * Gmail tells whoever writes to the person and sees their calendar, when it lasts all day or past
 * their working hours (https://support.google.com/calendar/answer/7638168).
 */
const inGmail = (room: Room) => {
  const said = room.isAmple
    ? ", and Gmail may tell whoever writes"
    : ", maybe Gmail too";
  return hasSpare(room) ? said : "";
};

export const outOfOfficeLine = (input: Declining): Line => ({
  account: input.account,
  says: (room) =>
    `Say ${quoted(input.summary ?? "Out of office", room.most)}, ${plainly(spanOf(input))}, on ${room.isAmple ? "the person's primary" : "their"} calendar, to all who see it${inGmail(room)}${plainly(seenByAll(input.public_calendar))}${declined(input, room)}`,
});

const CHAT = {
  available: ", Chat status available",
  doNotDisturb: ", Chat status do not disturb",
} as const;

export const decliningFocusLine = (
  input: Declining & { readonly chat_status?: keyof typeof CHAT }
): Line => ({
  account: input.account,
  says: (room) =>
    `Block ${quoted(input.summary ?? "Focus time", room.most)}, ${plainly(spanOf(input))}, on the person's primary calendar${input.chat_status === undefined ? "" : CHAT[input.chat_status]}${plainly(seenByAll(input.public_calendar))}${declined(input, room)}`,
});

const WHERE = {
  elsewhere: "somewhere else",
  home: "home",
  office: "an office",
} as const;

export const workingLocationLine = (
  input: Marked & {
    readonly account?: string | undefined;
    readonly building_id?: string;
    readonly label?: string;
    readonly where: keyof typeof WHERE;
  }
): Line => ({
  account: input.account,
  says: ({ most }) => {
    const building =
      input.building_id === undefined
        ? ""
        : `, building ${whole(input.building_id)}`;
    const label =
      input.label === undefined ? "" : `, ${quoted(input.label, most)}`;
    return `Show that the person works from ${WHERE[input.where]}${label}${building}, ${plainly(spanOf(input))}, to all who see their calendar, even only its busy times${plainly(seenByAll(input.public_calendar))}`;
  },
});
