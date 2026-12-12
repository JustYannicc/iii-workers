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

const clipped = (words: string, most: number) => {
  // Code points, as approval-gate counts them.
  const points = words.match(/./gsu) ?? [];
  return points.length <= most
    ? words
    : `${points.slice(0, most - 1).join("")}…`;
};

/** The handle or number the network shows, else its id for them: what tells two Adas apart. */
const handleOf = (person: Person) =>
  person.username ?? person.phone ?? person.email ?? person.id;

const named = (person: Person) => {
  const handle = handleOf(person);
  return clipped(
    person.name === undefined || person.name === handle
      ? handle
      : `${person.name} (${handle})`,
    LONGEST_ONE
  );
};

/** Who a write in the chat reaches, as one line. */
export const recipientsOf = (chat: Chat) => {
  const others = chat.participants.filter((each) => each.is_self !== true);
  if (chat.kind === "direct") {
    const [other] = others;
    return other === undefined ? "nobody but the account" : named(other);
  }
  const total = Math.max(chat.participant_count - 1, others.length);
  const all = others.slice(0, NAMED).map(named);
  const over = all.findIndex(
    (_, index) => all.slice(0, index + 1).join(", ").length > LONGEST
  );
  const names = over === -1 ? all : all.slice(0, over);
  const group = `a group of ${total} besides the account`;
  if (names.length === 0) {
    return group;
  }
  const rest = total - names.length;
  return `${group}: ${names.join(", ")}${rest > 0 ? `, and ${rest} more` : ""}`;
};
