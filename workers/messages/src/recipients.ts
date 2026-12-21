// Who receives a write in a chat, in words a person approving it can tell apart from anyone else
// of the same name: for a direct chat the other person's name and handle or number, for a group
// how many are in it besides the account and the first of them by name and handle. Built from the
// chat as its backend reports it, so chats::get gives it out and every write is checked against it
// again before anything is sent.
import type { Chat, Person } from "./model.ts";

/** At most this many people are named; the rest are counted. */
const NAMED = 10;
/** The names together stay under this, well inside the 256 characters approval-gate's card shows. */
const LONGEST = 200;
/** One name and handle at most this long. */
const LONGEST_ONE = 100;

export const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/giu;
export const isSignal = (network: string) =>
  network.trim().toLowerCase() === "signal";
const SIGNAL_HANDLE = new RegExp(
  `^(?:${UUID.source}|@signal_${UUID.source}:.+)$`,
  "iu"
);

// Code points, as approval-gate counts them.
const codePoints = (words: string) => words.match(/./gsu) ?? [];

const clipped = (words: string, most: number) => {
  const points = codePoints(words);
  return points.length <= most
    ? words
    : `${points.slice(0, most - 1).join("")}…`;
};

/** The handle or number the network shows, else its id for them: what tells two Adas apart. */
const handleOf = (person: Person) =>
  person.username ?? person.phone ?? person.email ?? person.id;

// Keep the original handle for both read-back and comparison. Only the approval
// summary turns it into a short reference. Never cut through an id in the name.
const signalName = (name: string, handle: string, limit: number) => {
  const suffix = ` (${handle})`;
  const room = limit - codePoints(suffix).length;
  if (room < 2) {
    return clipped(handle, limit);
  }
  const prefix = clipped(name, room);
  // UTF-16 offset of the ellipsis, like match.index.
  const cut = prefix.length - 1;
  for (const match of name.matchAll(UUID)) {
    if (match.index < cut && match.index + match[0].length > cut) {
      return match.index === 0
        ? handle
        : `${name.slice(0, match.index)}…${suffix}`;
    }
  }
  return prefix + suffix;
};

const named = (person: Person, signal: boolean, group: boolean) => {
  const handle = handleOf(person);
  if (person.name === undefined || person.name === handle) {
    return { adjusted: false, label: clipped(handle, LONGEST_ONE) };
  }
  const full = `${person.name} (${handle})`;
  const label = clipped(full, LONGEST_ONE);
  if (label !== full && signal && SIGNAL_HANDLE.test(handle)) {
    // Leave space for the separator beside another full-length group member.
    return {
      adjusted: true,
      label: signalName(
        person.name,
        handle,
        group ? LONGEST_ONE - 2 : LONGEST_ONE
      ),
    };
  }
  return { adjusted: false, label };
};

/** Who a write in the chat reaches, as one line. */
export const recipientsOf = (chat: Chat) => {
  const signal = isSignal(chat.network);
  const others = chat.participants.filter((each) => each.is_self !== true);
  if (chat.kind === "direct") {
    const [other] = others;
    return other === undefined
      ? "nobody but the account"
      : named(other, signal, false).label;
  }
  const total = Math.max(chat.participant_count - 1, others.length);
  const names: string[] = [];
  // Preserve the old group boundary for pending calls unless a Signal label
  // needs shortening. Count the adjusted list in the gate's code points.
  let adjusted = false;
  for (const person of others.slice(0, NAMED)) {
    const member = named(person, signal, true);
    adjusted ||= member.adjusted;
    const list = [...names, member.label].join(", ");
    if ((adjusted ? codePoints(list).length : list.length) > LONGEST) {
      break;
    }
    names.push(member.label);
  }
  const group = `a group of ${total} besides the account`;
  if (names.length === 0) {
    return group;
  }
  const rest = total - names.length;
  return `${group}: ${names.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`;
};
