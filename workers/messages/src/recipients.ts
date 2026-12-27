// Who receives a write in a chat, in words a person approving it can tell apart from anyone else
// of the same name: for a direct chat the other person's name and handle or number, for a group
// how many are in it besides the account and the first of them by name and handle. Built from the
// chat as its backend reports it, so chats::get gives it out and every write is checked against it
// again before anything is sent.
import { NOBODY_ELSE, recipientLabel, NOT_KNOWN } from "./approval-labels.ts";
import { generatedName } from "./contact-names.ts";
import { clipped, displayName, shortReference } from "./display.ts";
import type { Chat, Person } from "./model.ts";

/** At most this many people are named; the rest are counted. */
const NAMED = 10;
/** The names together stay under this, well inside the 256 characters approval-gate's card shows. */
const LONGEST = 200;
/** One name and handle at most this long. */
const LONGEST_ONE = 100;

/** The handle or number the network shows, else its id for them: what tells two Adas apart. */
const handleOf = (person: Person) =>
  person.username ?? person.phone ?? person.email ?? person.id;

const codePoints = (words: string) => words.match(/./gsu)?.length ?? 0;

// If even the masked handle overflows, keep a reference to the whole id.
// Two Matrix servers can differ only beyond the cut.
const fitHandle = (raw: string, handle: string, limit: number) => {
  if (codePoints(handle) <= limit) {
    return handle;
  }
  const suffix = ` ${shortReference(raw)}`;
  return clipped(handle, limit - suffix.length) + suffix;
};

/** Somebody the network gives no name, by a handle that fits. */
const unnamed = (
  raw: string,
  handle: string,
  network: string,
  limit: number
) => {
  const label = `a ${network} contact`;
  return `${label} (${fitHandle(raw, handle, limit - codePoints(label) - 3)})`;
};

const named = (person: Person, network: string, group: boolean) => {
  const raw = handleOf(person);
  const handle = recipientLabel(network, raw);
  const name =
    // An agent that copies it may drop the space around it.
    displayName(person.name, person.id)?.trim() ??
    (raw === person.id ? `a ${network} contact` : undefined);
  if (raw === handle) {
    const full =
      name === undefined || name === handle ? handle : `${name} (${handle})`;
    if (codePoints(full) <= LONGEST_ONE) {
      return { adjusted: false, label: full };
    }
  }

  // The name is cut, never the handle, which alone tells two people of one name apart. Keep the
  // group boundary for names that fit before masking. For long names leave space for the separator
  // beside another full-length member.
  const limit = group ? LONGEST_ONE - 2 : LONGEST_ONE;
  if (name === undefined || name === handle) {
    const label = fitHandle(raw, handle, limit);
    return {
      adjusted: label !== handle || codePoints(raw) > LONGEST_ONE,
      label,
    };
  }
  const full = `${name} (${handle})`;
  const adjusted = codePoints(raw) + codePoints(name) + 3 > LONGEST_ONE;
  if (codePoints(full) <= limit) {
    return { adjusted, label: full };
  }
  const suffix = ` (${handle})`;
  const room = limit - codePoints(suffix);
  if (generatedName(name)) {
    // It keeps how such a label begins, by which a write tells one copied as a name.
    return { adjusted: true, label: unnamed(raw, handle, network, limit) };
  }
  return {
    adjusted: true,
    label:
      room < 2 ? fitHandle(raw, handle, limit) : clipped(name, room) + suffix,
  };
};

/** What a direct chat's label must not begin with: its line would then read as another chat's. */
const READS_AS_ANOTHER =
  /^\s*(?:a (?:chat|group) of \d+ besides the account|nobody but the account|others who are not known)/iu;

/** The other person of a direct chat, whose name is their own to choose. */
const directWith = (person: Person, network: string) => {
  const { label } = named(person, network, false);
  if (!READS_AS_ANOTHER.test(label)) {
    return label;
  }
  const raw = handleOf(person);
  const handle = recipientLabel(network, raw);
  return READS_AS_ANOTHER.test(handle)
    ? `a ${network} contact (${shortReference(raw)})`
    : unnamed(raw, handle, network, LONGEST_ONE);
};

/**
 * How many others a chat has, as far as its backend knows. Somebody can be in it twice as
 * themselves: the account, and what stands for them on the network.
 */
const othersIn = ({ participant_count, participants }: Chat) => {
  const own = participants.filter((each) => each.is_self === true).length;
  return Math.max(
    participant_count - Math.max(own, 1),
    participants.length - own
  );
};

/** Who a write in the chat reaches, as one line. */
export const recipientsOf = (chat: Chat) => {
  const others = chat.participants.filter((each) => each.is_self !== true);
  const total = othersIn(chat);
  // A direct one can list several: a bridge may put the person in it under a second id.
  if (chat.kind === "direct" && total <= 1 && others.length === total) {
    const [other] = others;
    if (other !== undefined) {
      return directWith(other, chat.network);
    }
    // Only one that lists the person themselves is surely theirs alone.
    return chat.participants.length > 0 ? NOBODY_ELSE : NOT_KNOWN;
  }
  if (total === 0) {
    return NOT_KNOWN;
  }
  const names: string[] = [];
  // Preserve the old group boundary for pending calls unless a UUID label
  // needs shortening. Count the adjusted list in the gate's code points.
  let adjusted = false;
  for (const person of others.slice(0, NAMED)) {
    const member = named(person, chat.network, true);
    adjusted ||= member.adjusted;
    const list = [...names, member.label].join(", ");
    if ((adjusted ? codePoints(list) : list.length) > LONGEST) {
      break;
    }
    names.push(member.label);
  }
  const group = `a ${chat.kind === "direct" ? "chat" : "group"} of ${total} besides the account`;
  if (names.length === 0) {
    return group;
  }
  const rest = total - names.length;
  return `${group}: ${names.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`;
};
