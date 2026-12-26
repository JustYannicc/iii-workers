// The note every outgoing file carries: whose chat it came from, and what a person who is asked
// should read about it. It is the object's own metadata, so a sender in any language reads it with
// one storage::headObject, and it goes when the file goes. One entry holds all of it, as base64url
// of JSON: object stores allow only ASCII there, and a name can hold anything.
import { createHash } from "node:crypto";

import { Option, Schema } from "effect";

/** The metadata entry that holds the note. */
export const NOTE_ENTRY = "outgoing";

const NoteForm = Schema.Struct({
  /** When it was attached, taken or downloaded (ISO 8601, UTC). */
  at: Schema.String,
  /** SHA-256 of the chat's session id, 64 lowercase hex digits. */
  chat: Schema.String,
  filename: Schema.String,
  /** What the upload said it is. Nobody checked it. */
  mime: Schema.String,
  /** Host and path of the page a picture shows or a download came from. None for an attachment. */
  page: Schema.optionalKey(Schema.String),
  sha256: Schema.String,
  size: Schema.Int,
  /** Where the file came from. A reader refuses one it does not know. */
  source: Schema.Literals(["attachment", "screenshot", "download"]),
  /** The note's form. A reader refuses one it does not know. Fields may be added without a new one. */
  v: Schema.Literal(1),
});
export type Note = typeof NoteForm.Type;

const NoteText = Schema.fromJsonString(NoteForm);
const decodeText = Schema.decodeUnknownOption(NoteText);
const encodeText = Schema.encodeSync(NoteText);

export const writeNote = (note: Note) => ({
  [NOTE_ENTRY]: Buffer.from(encodeText(note)).toString("base64url"),
});

/** The note in an object's metadata. None when there is none, or one this version cannot read. */
export const readNote = (
  metadata: Readonly<Record<string, string>> | null | undefined
): Option.Option<Note> =>
  Option.fromNullishOr(metadata?.[NOTE_ENTRY]).pipe(
    Option.flatMap((entry) =>
      decodeText(Buffer.from(entry, "base64url").toString("utf-8"))
    )
  );

export const sha256 = (content: string | Uint8Array): string =>
  createHash("sha256").update(content).digest("hex");

/** How a note names a chat, so that a reader of the bucket learns no session id. */
export const chatMark = (session: string): string => sha256(session);

const LONGEST_NAME = 255;
// Characters nobody sees, that turn the direction of what follows them, or that end its line: each
// can make a name read as something else on the card a person decides by. The two that emoji are
// made of stand where they make one. The same class as UNSEEN in person-approval's line-words.ts.
const UNSEEN =
  /(?![\uFE0F\u200D])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}])\uFE0F|(?<![\p{Extended_Pictographic}\p{Emoji_Modifier}]\uFE0F?)\u200D|\u200D(?!\p{Extended_Pictographic})/gu;
const SEPARATORS = /[/\\]/gu;
/** Names that are none: nothing to see, and the two that mean a folder. */
const NO_NAMES = new Set(["", ".", ".."]);

/**
 * The name as a person may be shown it, the end kept when it is cut, since it says the kind. It
 * holds no path, but it is for showing and never for use as one.
 */
export const shownName = (name: string): string => {
  // Cut first, so that what a cut leaves of an emoji is cleaned too: half a character becomes a
  // replacement character, and a joiner with nothing after it a space.
  const short =
    name.length <= LONGEST_NAME
      ? name
      : `${name.slice(0, 200)}…${name.slice(-54)}`.toWellFormed();
  const clean = short
    .replaceAll(UNSEEN, " ")
    .replaceAll(SEPARATORS, "_")
    .trim();
  return NO_NAMES.has(clean) ? "file" : clean;
};

const MIME = /^[\w.+-]{1,63}\/[\w.+-]{1,63}$/u;

/** The type the upload named, when it reads as one. */
export const shownMime = (mime: string): string =>
  MIME.test(mime) ? mime : "application/octet-stream";

const LONGEST_PAGE = 255;

/**
 * Host and path of an address, which is what a person is shown of it. What follows `?` or `#`
 * stays out, since codes and keys stand there, and so does a sign-in before the host. The host is
 * always whole, and a path that is cut ends in `…`. A file a page made itself has the page's host.
 * None for an address that names no page.
 */
export const pageOf = (address: string): string | undefined => {
  const url = URL.parse(address);
  if (url?.protocol === "blob:") {
    return url.origin === "null" ? undefined : pageOf(url.origin);
  }
  if (url?.protocol !== "https:" && url?.protocol !== "http:") {
    return undefined;
  }
  const whole = `${url.host}${url.pathname}`;
  return whole.length <= LONGEST_PAGE
    ? whole
    : `${whole.slice(0, Math.max(LONGEST_PAGE - 1, url.host.length))}…`;
};
