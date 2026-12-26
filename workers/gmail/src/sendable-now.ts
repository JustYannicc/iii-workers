// The draft as it is now, for a send to be held against: everything whoever gets it could see, or a
// reason why that cannot be said.
import { Effect, Schema } from "effect";
import { readHtml } from "google-suite/html-text";
import type { HtmlRead } from "google-suite/html-text";
import { byPlace, isHidden } from "google-suite/led-said";
import { ledToByHtml } from "google-suite/led-to";

import { heldTo } from "./asks.ts";
import {
  areFilesClear,
  decoded,
  filesOf,
  isLegible,
  isReadWhole,
  isText,
  joined,
  leavesOf,
  partsOf,
  typeOf,
} from "./body.ts";
import { Draft, ME } from "./google.ts";
import type { Header, Message, Part } from "./google.ts";
import { hiddenIn, otherTextsIn, TOO_MUCH } from "./hidden-parts.ts";
import { writtenIn } from "./mime.ts";
import { ENOUGH, Sendable } from "./sendable.ts";
import type { NotSendable } from "./sendable.ts";
import { service } from "./service.ts";
import { startOf } from "./words.ts";

/** Headers a mail may have once: with two, programs differ in which they follow. */
const ONCE = new Set([
  "bcc",
  "cc",
  "content-type",
  "from",
  "in-reply-to",
  "references",
  "reply-to",
  "sender",
  "subject",
  "to",
]);
/** Headers with a field of their own, and those every mail has that say nothing to a person. */
const SAID_OR_TECHNICAL = new Set([
  ...ONCE,
  "content-transfer-encoding",
  "date",
  "message-id",
  "mime-version",
  "received",
  "user-agent",
  "x-mailer",
]);
SAID_OR_TECHNICAL.delete("sender");
/** What Gmail itself writes into a mail for its own use. */
const GMAILS_OWN = /^x-(?:gm|gmail|google)-/u;

/** The leaf a program that shows HTML picks of several alternatives, and so on inside each part. */
const seenBy = (part: Part, html: boolean): readonly Part[] => {
  const children = partsOf(part);
  if (children.length === 0) {
    return isText(part) ? [part] : [];
  }
  if (typeOf(part) !== "multipart/alternative") {
    return children.flatMap((each) => seenBy(each, html));
  }
  const shown = children
    .map((each) => seenBy(each, html))
    .filter((leaves) => leaves.length > 0);
  const wanted = html ? "text/html" : "text/plain";
  const has = (leaves: readonly Part[]) =>
    leaves.some((leaf) => typeOf(leaf) === wanted);
  return (html ? shown.findLast(has) : shown.find(has)) ?? shown.at(-1) ?? [];
};

/** Whether two texts say the same, however their lines are broken. */
const isSameText = (one: string, other: string) => {
  const [first, second] = [one, other].map((text) =>
    text.replaceAll(/\s+/gu, " ").trim()
  );
  return first === second;
};

const readOne = (leaf: Part): HtmlRead =>
  typeOf(leaf) === "text/html"
    ? readHtml(decoded(leaf))
    : {
        isFormatted: false,
        isTooMuch: false,
        links: [],
        pictures: 0,
        text: decoded(leaf),
      };

/** The links in the HTML of a mail that do not say where they lead, each once. */
const shownAsIn = (leaves: readonly Part[]) => {
  const hidden = leaves
    .filter((leaf) => typeOf(leaf) === "text/html")
    .flatMap((leaf) => ledToByHtml(decoded(leaf)))
    .filter(isHidden);
  return byPlace(hidden).flatMap(({ place, shownAs }) =>
    (shownAs.length === 0 ? [null] : shownAs).map((shown_as) => ({
      place,
      shown_as,
    }))
  );
};

/** What the mail says in a program that shows HTML and in one that does not. */
const lookOf = (payload: Part) => {
  const [html, plain] = [seenBy(payload, true), seenBy(payload, false)];
  const read = new Map(
    leavesOf(payload)
      .filter(isText)
      .map((leaf) => [leaf, readOne(leaf)] as const)
  );
  const readsOf = (leaves: readonly Part[]) =>
    leaves.flatMap((leaf) => read.get(leaf) ?? []);
  const textOf = (leaves: readonly Part[]) =>
    joined(readsOf(leaves).map((each) => each.text));
  const text = textOf(html);
  const formatted =
    readsOf(html).some((each) => each.isFormatted) ||
    ![...html, ...plain].every(isLegible) ||
    // A text no program picks is one the person would not be told of either.
    [...read.keys()].some(
      (leaf) => !html.includes(leaf) && !plain.includes(leaf)
    );
  return {
    formatted,
    isTooMuch: [...read.values()].some((each) => each.isTooMuch),
    links_shown_as: shownAsIn([...read.keys()]),
    links_to: [...new Set([...read.values()].flatMap((each) => each.links))],
    // Of a formatted mail the person is told to look at it in Gmail, which is warning enough.
    other_plain_text: !formatted && !isSameText(textOf(plain), text),
    pictures: readsOf(html).reduce((all, each) => all + each.pictures, 0),
    text,
  };
};

const nameOf = ({ name }: Header) => name.trim().toLowerCase();

/** Every place in the mail for what only some mail programs show. */
const hiddenPartsOf = (payload: Part) => [
  ...new Set([
    ...otherTextsIn(payload),
    ...leavesOf(payload)
      .filter((leaf) => isText(leaf) && typeOf(leaf) === "text/html")
      .flatMap((leaf) => hiddenIn(decoded(leaf))),
  ]),
];

/** What a send of this draft has to say, or why nobody can say it. */
export const sendableOf = (
  message: Message
):
  | { readonly sendable: Sendable; readonly why_not: null }
  | {
      /** The places for what only some mail programs show. */
      readonly hidden?: readonly string[];
      readonly sendable: null;
      readonly why_not: NonNullable<NotSendable>;
    } => {
  const { payload } = message;
  const hidden = payload === undefined ? [] : hiddenPartsOf(payload);
  if (hidden.length > 0) {
    return { hidden, sendable: null, why_not: "has_hidden_parts" };
  }
  if (payload === undefined || !isReadWhole(payload)) {
    return { sendable: null, why_not: "text_left_out" };
  }
  if (!areFilesClear(payload)) {
    return { sendable: null, why_not: "file_unclear" };
  }
  const headers = payload.headers ?? [];
  const names = headers.map(nameOf);
  if (names.some((name, at) => ONCE.has(name) && names.indexOf(name) !== at)) {
    return { sendable: null, why_not: "repeated_header" };
  }
  const value = (name: string) =>
    headers.find((each) => nameOf(each) === name)?.value ?? null;
  const all = (name: string) => writtenIn(value(name));
  const {
    formatted,
    isTooMuch,
    links_shown_as,
    links_to,
    other_plain_text,
    pictures,
    text,
  } = lookOf(payload);
  if (isTooMuch) {
    return { hidden: [TOO_MUCH], sendable: null, why_not: "has_hidden_parts" };
  }
  const starts_with = startOf(text, ENOUGH);
  return {
    sendable: {
      bcc: all("bcc"),
      cc: all("cc"),
      files: filesOf(payload),
      formatted,
      from: all("from").join(", ") || null,
      is_answer:
        `${value("in-reply-to") ?? ""}${value("references") ?? ""}` !== "",
      links_shown_as,
      links_to,
      message_id: message.id,
      more_characters: text.length - starts_with.length,
      other_headers: headers.flatMap((each) =>
        SAID_OR_TECHNICAL.has(nameOf(each)) || GMAILS_OWN.test(nameOf(each))
          ? []
          : [`${each.name}: ${each.value}`]
      ),
      other_plain_text,
      pictures,
      reply_to: all("reply-to"),
      starts_with,
      subject: value("subject"),
      to: all("to"),
    },
    why_not: null,
  };
};

const isSame = Schema.toEquivalence(Sendable);

/**
 * What was approved of a draft: all of it, or by its message's id, which is another after every
 * change. A send scheduled before the worker kept that id names none, and is no draft's.
 */
export type Approved =
  | { readonly message_id: string | undefined }
  | { readonly sendable: Sendable };

/** Fails with NotWhatWasApproved unless the draft is, right now, what was approved. */
export const isStill = Effect.fnUntraced(function* isStill(
  account: string | undefined,
  id: string,
  approved: Approved
) {
  const isWhole = "sendable" in approved;
  const { message } = yield* service
    .send({
      account,
      method: "GET",
      params: { id },
      path: `${ME}/drafts/{id}`,
      query: { format: isWhole ? "full" : "minimal" },
    })
    .pipe(service.as(Draft));
  if (!isWhole) {
    return yield* heldTo("other_draft", message.id === approved.message_id);
  }
  const { sendable } = sendableOf(message);
  return yield* heldTo(
    "other_draft",
    sendable !== null && isSame(sendable, approved.sendable)
  );
});
