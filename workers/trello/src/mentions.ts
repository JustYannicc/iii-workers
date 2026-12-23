// Whom a text mentions. Trello tells them, and its reference does not say how it reads one: every
// sign that may be taken for one counts, wherever it stands.

/** An email address, read from its start: the sign in it mentions nobody. */
const ADDRESS =
  /(?<![\w.%+-])[\w.%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?![\w-])/gu;

/** An @, its wide form or its small one, before a name. */
const MENTION = /[@＠﹫][\p{L}\p{M}\p{N}_]+/gu;

/** Everyone a text may mention, each once, as `@name`; also `@card` and `@board`, which are many. */
export const mentionsIn = (text: string) => [
  ...new Set(
    Array.from(
      text.replaceAll(ADDRESS, " ").matchAll(MENTION),
      ([mention]) => `@${mention.slice(1)}`
    )
  ),
];
