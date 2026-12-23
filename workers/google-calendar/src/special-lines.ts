// The lines about Google Calendar's own kinds of event: out of office, focus time that declines
// invitations, and where the person works. Each is on the account's own calendar.
import { seenByAll } from "./event-lines.ts";
import { spanOf } from "./span.ts";
import type { Span } from "./span.ts";
import { quoted } from "./words.ts";
import type { Line } from "./words.ts";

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
const declined = (input: Declining, most: number) => {
  const { auto_decline = "none", decline_message } = input;
  if (auto_decline === "none") {
    return "";
  }
  const which =
    auto_decline === "all"
      ? "all invitations then, accepted ones too"
      : "new invitations then";
  const note =
    decline_message === undefined
      ? ""
      : `, noting ${quoted(decline_message, most)}`;
  return `. DECLINES ${which}${note}; organizers are told`;
};

export const outOfOfficeLine = (input: Declining): Line => ({
  account: input.account,
  says: ({ isAmple, most }) =>
    `Say ${quoted(input.summary ?? "Out of office", most)}, ${spanOf(input, isAmple)}, on the person's own calendar, to all who see it${seenByAll(input.public_calendar)}${declined(input, most)}`,
});

export const decliningFocusLine = (input: Declining): Line => ({
  account: input.account,
  says: ({ isAmple, most }) =>
    `Block ${quoted(input.summary ?? "Focus time", most)}, ${spanOf(input, isAmple)}, on the person's own calendar${seenByAll(input.public_calendar)}${declined(input, most)}`,
});

const WHERE = {
  elsewhere: "somewhere else",
  home: "home",
  office: "an office",
} as const;

export const workingLocationLine = (
  input: Marked & {
    readonly account?: string | undefined;
    readonly label?: string;
    readonly where: keyof typeof WHERE;
  }
): Line => ({
  account: input.account,
  says: ({ isAmple, most }) => {
    const label =
      input.label === undefined ? "" : `, ${quoted(input.label, most)}`;
    return `Show that the person works from ${WHERE[input.where]}${label}, ${spanOf(input, isAmple)}, to all who see their calendar, even only its busy times${seenByAll(input.public_calendar)}`;
  },
});
