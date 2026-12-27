// What an event is given beyond its time and guests, in the words of a line: each says what is sent,
// and undefined for what a call leaves out.
import {
  address,
  count,
  cutNameSized,
  cutSized,
  exact,
  joined,
  line,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import type { Said } from "person-approval/line";

/** Words that stay as they are until only the fewest have room. */
export const fewer = (said: Said, fewest: Said) => shorter(said, said, fewest);

const CHARACTERS = shorter(own(" characters"), nothing);

/** A text by how it begins, and how long all of it is when it was cut. */
export const sized = (words: string) => cutSized(words, CHARACTERS);

/** The same for a title: two may differ in any character of it. */
export const titleSaid = (title: string) => cutNameSized(title, CHARACTERS);

/** A long text by its beginning and length; an empty one takes away what was there. */
export const textSaid = (what: Said, text: string | undefined) => {
  if (text === undefined) {
    return;
  }
  return text === "" ? line`NO ${what}` : line`${what} ${sized(text)}`;
};

/** The parts there are, one after the other; undefined for none. */
export const together = (parts: readonly (Said | undefined)[]) => {
  const said = parts.filter((part) => part !== undefined);
  return said.length === 0 ? undefined : joined(said);
};

export const repeatSaid = (recurrence: readonly string[] | undefined) => {
  if (recurrence === undefined) {
    return;
  }
  return recurrence.length === 0
    ? own("NOT repeating")
    : line`REPEATING ${exact(recurrence.join(" "))}`;
};

export interface File {
  readonly file_url: string;
  readonly title?: string;
}

/** The files, each by its address, whole, since a title may say anything. */
export const filesSaid = (attachments: readonly File[] | undefined) => {
  if (attachments === undefined) {
    return;
  }
  const names = attachments.map(({ file_url, title }) =>
    title === undefined
      ? address(file_url)
      : line`${titleSaid(title)} ${address(file_url)}`
  );
  return names.length === 0
    ? own("NO files")
    : line`${count(names.length, "file")}: ${joined(names)}`;
};

export interface Remind {
  readonly method: "email" | "popup";
  readonly minutes: number;
}

const METHODS = { email: own("email"), popup: own("popup") };
export const remindersSaid = (
  reminders: readonly Remind[] | null | undefined
) => {
  if (reminders === undefined) {
    return;
  }
  if (reminders === null) {
    return own("the calendar's reminders");
  }
  const each = reminders.map(
    ({ method, minutes }) => line`${METHODS[method]} ${minutes} min`
  );
  return each.length === 0
    ? own("NO reminders")
    : line`reminders ${joined(each, own(" and "))} before`;
};

export interface Look {
  readonly color_id?: string;
  readonly label_id?: string;
}

/** Its colour and label by the ids the call gives. */
export const lookSaid = ({ color_id, label_id }: Look) => {
  const said = [
    color_id !== undefined &&
      (color_id === ""
        ? own("the calendar's colour")
        : line`colour ${exact(color_id)}`),
    label_id !== undefined &&
      (label_id === "" ? own("NO label") : line`label ${exact(label_id)}`),
  ].filter((each) => each !== false);
  return said.length === 0 ? undefined : joined(said);
};

export interface Rights {
  readonly guests_can_invite_others?: boolean;
  readonly guests_can_modify?: boolean;
  readonly guests_can_see_other_guests?: boolean;
}

/** What the guests of an event that is there may do before the call. */
export interface RightsNow {
  readonly guests_can_invite_others_now?: boolean;
  readonly guests_can_modify_now?: boolean;
}

/** Whether a call refuses one of the two rights that come with the right to change the event. */
const refusesOne = (input: Rights) =>
  [input.guests_can_invite_others, input.guests_can_see_other_guests].includes(
    false
  );

/** Rights in a row, the last after `word`: "invite others, change it or see each other". */
const listed = (rights: readonly Said[], word: Said) => {
  const last = rights.at(-1) ?? nothing;
  return rights.length < 2
    ? last
    : line`${joined(rights.slice(0, -1))} ${word} ${last}`;
};

/**
 * What guests may do, and what they may not. With the right to change it given, those to invite others
 * and to see the guests "are automatically enabled and cannot be turned off"
 * (https://support.google.com/calendar/answer/72143): so too when guests may change it already and the
 * call refuses them one of those.
 */
export const rightsSaid = (input: Rights & RightsNow) => {
  const isOpenNow =
    input.guests_can_modify === undefined &&
    input.guests_can_modify_now === true;
  const isOpen =
    input.guests_can_modify === true || (isOpenNow && refusesOne(input));
  const [invite, see] = [own("invite others"), own("see each other")];
  const rights = [
    [
      isOpen ? shorter(invite, own("invite")) : invite,
      input.guests_can_invite_others,
    ],
    [own("change it"), input.guests_can_modify],
    [
      isOpen ? shorter(see, own("see")) : see,
      input.guests_can_see_other_guests,
    ],
  ] as const;
  const those = (given: boolean) =>
    rights.flatMap(([right, may]) => (may === given ? [right] : []));
  const [may, mayNot] = [those(true), those(false)];
  if (isOpen) {
    const all = line`guests may ${isOpenNow ? own("already ") : nothing}change it, ${shorter(own("invite others and see each other"), own("invite, see each other"))}`;
    return mayNot.length === 0
      ? all
      : line`${all}, ${shorter(own("although"), own("though"))} set NOT to ${listed(mayNot, own("or"))}`;
  }
  const said = [
    may.length > 0 && line`guests may ${listed(may, own("and"))}`,
    mayNot.length > 0 && line`guests may NOT ${listed(mayNot, own("or"))}`,
  ].filter((each) => each !== false);
  return said.length === 0 ? undefined : joined(said);
};

/**
 * What the guests a call invites may do that nothing else in its line says: Google lets them invite
 * others unless told not to
 * (https://developers.google.com/workspace/calendar/api/v3/reference/events#guestsCanInviteOthers).
 */
export const spreads = (input: Rights & RightsNow): Said | undefined => {
  const {
    guests_can_invite_others,
    guests_can_invite_others_now = true,
    guests_can_modify,
    guests_can_modify_now,
  } = input;
  if (guests_can_modify === true) {
    return undefined;
  }
  if (guests_can_modify === undefined && guests_can_modify_now === true) {
    // A right the call refuses them all the same is said with the others.
    return refusesOne(input)
      ? undefined
      : shorter(
          own("change it and invite others"),
          own("change it and invite")
        );
  }
  return guests_can_invite_others === undefined && guests_can_invite_others_now
    ? shorter(own("invite others"), own("invite"))
    : undefined;
};
