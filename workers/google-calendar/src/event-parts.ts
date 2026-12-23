// What an event is given beyond its time and guests, in the words of a line: each says what is sent,
// and undefined for what a call leaves out.
import { quoted, whole } from "./words.ts";

/** A long text by its beginning and length; an empty one takes away what was there. */
export const textSaid = (
  what: string,
  text: string | undefined,
  most: number
) => {
  if (text === undefined) {
    return;
  }
  return text === "" ? `NO ${what}` : `${what} ${quoted(text, most)}`;
};

export const repeatSaid = (recurrence: readonly string[] | undefined) => {
  if (recurrence === undefined) {
    return;
  }
  return recurrence.length === 0
    ? "NOT repeating"
    : `REPEATING ${whole(recurrence.join(" "))}`;
};

export interface File {
  readonly file_url: string;
  readonly title?: string;
}

/** The files, each by its address, whole, since a title may say anything. */
export const filesSaid = (
  attachments: readonly File[] | undefined,
  most: number
) => {
  if (attachments === undefined) {
    return;
  }
  if (attachments.length === 0) {
    return "NO files";
  }
  const names = attachments.map(({ file_url, title }) =>
    title === undefined
      ? whole(file_url)
      : `${quoted(title, most)} ${whole(file_url)}`
  );
  const count = names.length === 1 ? "1 file" : `${names.length} files`;
  return `${count}: ${names.join(", ")}`;
};

export interface Remind {
  readonly method: string;
  readonly minutes: number;
}

export const remindersSaid = (
  reminders: readonly Remind[] | null | undefined
) => {
  if (reminders === undefined) {
    return;
  }
  if (reminders === null) {
    return "the calendar's reminders";
  }
  return reminders.length === 0
    ? "NO reminders"
    : `reminders ${reminders.map(({ method, minutes }) => `${method} ${minutes} min`).join(" and ")} before`;
};

export interface Look {
  readonly color_id?: string;
  readonly label_id?: string;
}

/** Its colour and label by the ids the call gives. */
export const lookSaid = ({ color_id, label_id }: Look) => {
  const said = [
    color_id !== undefined &&
      (color_id === "" ? "the calendar's colour" : `colour ${whole(color_id)}`),
    label_id !== undefined &&
      (label_id === "" ? "NO label" : `label ${whole(label_id)}`),
  ].filter((each) => each !== false);
  return said.length === 0 ? undefined : said.join(", ");
};

export interface Rights {
  readonly guests_can_invite_others?: boolean;
  readonly guests_can_modify?: boolean;
  readonly guests_can_see_other_guests?: boolean;
}

/** What guests may do, and what they may not. */
export const rightsSaid = (input: Rights) => {
  const rights = [
    ["invite others", input.guests_can_invite_others],
    ["change it", input.guests_can_modify],
    ["see each other", input.guests_can_see_other_guests],
  ] as const;
  const those = (given: boolean) =>
    rights.flatMap(([right, may]) => (may === given ? [right] : [])).join(", ");
  const [may, mayNot] = [those(true), those(false)];
  const said = [
    may !== "" && `guests may ${may}`,
    mayNot !== "" && `guests may NOT ${mayNot}`,
  ].filter((each) => each !== false);
  return said.length === 0 ? undefined : said.join(", ");
};
