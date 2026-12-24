// Whom a call reaches, as a line says it: those Google mails, and everybody where the calendar is public.
import { line, nothing, own, shorter } from "person-approval/line";

import { fewer } from "./event-parts.ts";

export type SendUpdates = "all" | "externalOnly" | "none" | undefined;

/** What is said when there is room, and when there is not. */
const MAILS = {
  all: ["Google mails the guests", "Mails the guests"],
  externalOnly: [
    "Google mails guests not on Google Calendar",
    "Mails non-Google guests",
  ],
  // Google warns that without mails an event may not reach calendars elsewhere, or be lost for some
  // (https://developers.google.com/workspace/calendar/api/v3/reference/events/insert#sendUpdates).
  none: [
    "No mails, so some guests may never learn of it",
    "No mails, some may miss it",
  ],
} as const;

const MAILED = {
  all: ["Google mails all guests", "Mails all guests"],
  externalOnly: [
    "Google mails only guests not on Google Calendar",
    "Mails non-Google guests",
  ],
  none: ["Google mails nobody", "Mails nobody"],
} as const;

const mailsIn = (
  words: typeof MAILED | typeof MAILS,
  send_updates: SendUpdates = "externalOnly"
) => {
  const [full, short] = words[send_updates];
  return line`. ${shorter(own(full), own(short))}`;
};

/** Whom Google mails where nobody can say who the guests are, or they see the change anyway. */
export const mailed = (send_updates: SendUpdates) =>
  mailsIn(MAILED, send_updates);

/** Whom Google mails: always said when anybody else is on the event, or when the call says it. */
export const mails = (send_updates: SendUpdates, hasGuests: boolean) => {
  if (hasGuests) {
    return mailsIn(MAILS, send_updates);
  }
  return send_updates === undefined ? nothing : mailed(send_updates);
};

export const seenByAll = (isPublic: boolean) =>
  isPublic ? own(". Calendar is PUBLIC") : nothing;

/** Where the fewest words have room, the calendar's name says that it is public. */
export const toPublic = (isPublic: boolean) =>
  isPublic ? shorter(nothing, nothing, own("PUBLIC ")) : nothing;
export const thenPublic = (isPublic: boolean) =>
  fewer(seenByAll(isPublic), nothing);
