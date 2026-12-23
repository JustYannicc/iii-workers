// What this worker takes from T3 at most. Everything T3 says can be made up by an agent there, and
// iii keeps what it is told: a text that is too long, or half a character, can stop iii's harness or
// its list of chats for everybody. So each value is cut where it comes in.
import { Predicate, Schema } from "effect";

/** The longest text: a message, an answer. */
const LONGEST = 100_000;
/** The longest single line: a title, a status, the name of a model. */
const SHORT = 200;
const MOST_IN_ONE = 500;
const DEEPEST = 12;

/** Cut to `most` characters. Half of a pair is no character: iii does not take a text with one. */
export const cut = (most: number) => (words: string) =>
  (words.length > most ? `${words.slice(0, most)}\n…` : words).toWellFormed();

export const whole = cut(LONGEST);

export const line = (words: string) =>
  (words.length > SHORT
    ? `${words.slice(0, SHORT - 1)}…`
    : words
  ).toWellFormed();

/** Characters nobody sees, or that turn the order of the others around; not the one emoji have. */
const UNSEEN = /(?!\uFE0F)[\p{C}\p{Default_Ignorable_Code_Point}]/gu;

/** The words as a person reads them: on one line, and without what nobody sees. */
export const onOneLine = (words: string) =>
  words.replaceAll(/\s+/gu, " ").replaceAll(UNSEEN, "").trim();

/** A name T3 uses for something. One that is longer names nothing T3 made. */
export const name = Schema.String.check(
  Schema.isMaxLength(500),
  Schema.makeFilter((given) => given.isWellFormed())
);

type Sent = Parameters<ReturnType<typeof Schema.decodeUnknownOption>>[0];

/** `value` as T3 sent it, with every text cut, every list short and nothing nested too deep. */
export const bounded = (value: Sent, depth = 0): Sent => {
  if (Predicate.isString(value)) {
    return whole(value);
  }
  if (!Predicate.isObjectOrArray(value)) {
    return value;
  }
  if (depth > DEEPEST) {
    return null;
  }
  return Array.isArray(value)
    ? value.slice(0, MOST_IN_ONE).map((one) => bounded(one, depth + 1))
    : Object.fromEntries(
        Object.entries(value)
          .slice(0, MOST_IN_ONE)
          .map(([key, one]) => [line(key), bounded(one, depth + 1)])
      );
};

/** Whether T3 would call an agent or a model this. */
export const isShort = (given: string) =>
  given.length <= SHORT && given.isWellFormed();

/** The agent and model, unless one of the names is none T3 would give. */
export const shortModel = (
  model: { readonly instanceId: string; readonly model: string } | undefined
) =>
  model === undefined || !isShort(model.instanceId) || !isShort(model.model)
    ? undefined
    : { instanceId: model.instanceId, model: model.model };

const NEVER = "1970-01-01T00:00:00.000Z";

/**
 * How much of T3's questions iii is given (`chat/allowance.ts`): the largest card and all that are
 * kept, in bytes. iii's harness stops at 64 MiB.
 */
export const MOST_CARDS = {
  aDay: 100,
  kept: 8_388_608,
  ofOneChat: 4,
  size: 8000,
};

/** How many of T3's threads are held at once, whatever T3 says is at work. */
export const MOST_CHATS = 100;

/** A time T3 names, written anew: a date can have any text behind it. The beginning of time for none. */
export const time = (at: string) => {
  const parsed = Date.parse(at);
  return Number.isNaN(parsed) ? NEVER : new Date(parsed).toISOString();
};

// A fence and the word after it, which says how the block is drawn.
const FENCE = /(?<fence>`{3,}|~{3,})(?<gap>[^\S\n]*)(?<word>[^\s`~]+)/gu;
const PLAIN_WORD = /^[\w+#.-]+$/u;

/** Every picture has one of these: its address right behind it, or below, behind its name. */
const hasAddress = (words: string) =>
  words.includes("](") || words.includes("]:");

/**
 * T3's words so that iii's console fetches nothing by itself when it draws them as Markdown: a
 * picture becomes a link, and a diagram, which may name pictures, is shown as its text. A word
 * after a fence that is spelled in any other way is taken for a diagram. Without an address nothing is
 * a picture, so `[![:alpha:]]` in a script stays as it is unless one stands in the same text.
 */
export const still = (words: string) =>
  (hasAddress(words) ? words.replaceAll("![", "! [") : words).replaceAll(
    FENCE,
    (all, fence: string, _gap: string, word: string) =>
      PLAIN_WORD.test(word) && word.toLowerCase() !== "mermaid"
        ? all
        : `${fence}text ${word}`
  );
