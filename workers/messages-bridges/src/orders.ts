// A bridge takes a message that begins with its command prefix (`!wa`) as an order to itself, in any
// chat: it runs it, a logout or a command in another chat included, and sends nobody anything
// (mautrix-go v0.34.0 bridgev2/queue.go L104-123). So no text that begins that way goes to it.

/** Blanks, and signs nobody sees. */
const UNSEEN = /[\s\p{Z}\p{C}\p{Default_Ignorable_Code_Point}\u2800]/gu;
/** Lines quoted from another message, which a bridge can take off before it reads a text. */
const QUOTED = /^(?:[^\S\n]*(?:>[^\n]*)?(?:\n|$))+/u;

/** A text's letters alone, however wide, tall or hidden between others they are written. */
const lettersOf = (words: string) =>
  words.normalize("NFKD").replaceAll(UNSEEN, "").toLowerCase();

/**
 * Whether a bridge with this command prefix could take the text as an order. The bridge compares the
 * very first characters; this refuses more than that, such as one behind a blank or in capitals, since
 * a refused text can be written otherwise. Of a bridge that names no prefix, any `!` could be one.
 */
export const isOrder = (words: string, prefix = "!") =>
  words.startsWith(prefix) ||
  [words, words.replace(QUOTED, "")].some((each) =>
    lettersOf(each).startsWith(lettersOf(prefix))
  );
