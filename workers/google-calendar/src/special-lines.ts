// The lines about Google Calendar's own kinds of event: out of office, focus time that declines
// invitations, and where the person works. Each is on the account's own calendar.
import {
  approvalLine,
  exact,
  line,
  nothing,
  own,
  shorter,
} from "person-approval/line";

import { sized, titleSaid } from "./event-parts.ts";
import { seenByAll, thenPublic, toPublic } from "./reached.ts";
import { spanOf } from "./span.ts";
import type { Span } from "./span.ts";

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
const declined = ({ auto_decline = "none", decline_message }: Declining) => {
  if (auto_decline === "none") {
    return decline_message === undefined
      ? nothing
      : line`. Declines nothing, but keeps the note ${sized(decline_message)}`;
  }
  const which =
    auto_decline === "all"
      ? shorter(
          own("all invitations then, accepted ones too"),
          own("all then, accepted ones too"),
          own("all then, accepted too")
        )
      : own("new invitations then");
  const note =
    decline_message === undefined
      ? nothing
      : line`, noting ${sized(decline_message)}`;
  return line`. DECLINES ${which}${note}; organizers ${shorter(own("are "), nothing)}told`;
};

/**
 * Gmail tells whoever writes to the person and sees their calendar, when it lasts all day or past
 * their working hours (https://support.google.com/calendar/answer/7638168).
 */
const IN_GMAIL = shorter(
  own(", and Gmail may tell whoever writes"),
  own(", maybe Gmail too")
);

export const outOfOfficeLine = (input: Declining) =>
  approvalLine(
    line`Say ${titleSaid(input.summary ?? "Out of office")}, ${spanOf(input)}, on ${shorter(own("the person's primary"), own("their"))} ${toPublic(input.public_calendar)}calendar, to all who see it${IN_GMAIL}${thenPublic(input.public_calendar)}${declined(input)}`,
    { account: input.account }
  );

const CHAT = {
  available: ", Chat status available",
  doNotDisturb: ", Chat status do not disturb",
} as const;

export const decliningFocusLine = (
  input: Declining & { readonly chat_status?: keyof typeof CHAT }
) =>
  approvalLine(
    line`Block ${titleSaid(input.summary ?? "Focus time")}, ${spanOf(input)}, on the person's primary calendar${input.chat_status === undefined ? nothing : own(CHAT[input.chat_status])}${seenByAll(input.public_calendar)}${declined(input)}`,
    { account: input.account }
  );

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
) => {
  const building =
    input.building_id === undefined
      ? nothing
      : line`, building ${exact(input.building_id)}`;
  const label =
    input.label === undefined ? nothing : line`, ${titleSaid(input.label)}`;
  return approvalLine(
    line`Show that the person works from ${own(WHERE[input.where])}${label}${building}, ${spanOf(input)}, to all who see their calendar, even only its busy times${seenByAll(input.public_calendar)}`,
    { account: input.account }
  );
};
