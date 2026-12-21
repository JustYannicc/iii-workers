// Who receives a write in a chat, in words a person approving it can tell apart from anyone else
// of the same name: for a direct chat the other person's name and handle or number, for a group
// how many are in it besides the account and the first of them by name and handle. Built from the
// chat as its backend reports it, so chats::get gives it out and every write is checked against it
// again before anything is sent.
import { recipientLabel } from "./approval-labels.ts";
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

const named = (person: Person, network: string, group: boolean) => {
  const raw = handleOf(person);
  const handle = recipientLabel(network, raw);
  const name =
    displayName(person.name, person.id) ??
    (raw === person.id ? `a ${network} contact` : undefined);
  if (raw === handle) {
    const full =
      name === undefined || name === handle ? handle : `${name} (${handle})`;
    return { adjusted: false, label: clipped(full, LONGEST_ONE) };
  }

  // Keep the group boundary for names that fit before masking. For long
  // names leave space for the separator beside another full-length member.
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
  return {
    adjusted: true,
    label:
      room < 2 ? fitHandle(raw, handle, limit) : clipped(name, room) + suffix,
  };
};

/** Who a write in the chat reaches, as one line. */
export const recipientsOf = (chat: Chat) => {
  const others = chat.participants.filter((each) => each.is_self !== true);
  if (chat.kind === "direct") {
    const [other] = others;
    return other === undefined
      ? "nobody but the account"
      : named(other, chat.network, false).label;
  }
  const total = Math.max(chat.participant_count - 1, others.length);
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
  const group = `a group of ${total} besides the account`;
  if (names.length === 0) {
    return group;
  }
  const rest = total - names.length;
  return `${group}: ${names.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`;
};
