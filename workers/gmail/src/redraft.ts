// A draft changed in place. Gmail replaces the whole message of a draft with what is sent, so what a
// call does not name is taken over from the message there now as it is written: its other headers,
// its text, its files and the pictures in its text. What cannot be taken over is refused by name.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/update
import type { Compose } from "./compose-contracts.ts";
import {
  contentFields,
  contentIn,
  fieldOf,
  holding,
  isFile,
  isMultipart,
  treeOf,
} from "./mime-tree.ts";
import type { Node } from "./mime-tree.ts";
import {
  filePart,
  headersOf,
  newBoundary,
  textContent,
  withFiles,
} from "./mime.ts";
import type { Outgoing } from "./mime.ts";

/** What Gmail writes into every message itself. */
const GMAILS_OWN =
  /^(?:content-.*|date|message-id|mime-version|received|x-(?:gm|gmail|google)-.*)$/u;

/** The files of a message, and those that stand in its text, such as pictures. */
interface Files {
  readonly beside: readonly Node[];
  readonly inside: readonly Node[];
}

/** Every part that holds no others, a file always whole, with whether it stands beside the text. */
const leavesOf = (
  node: Node,
  isBeside = true
): readonly (readonly [Node, boolean])[] =>
  isMultipart(node) && !isFile(node)
    ? (node.parts ?? []).flatMap((part) =>
        leavesOf(part, isBeside && node.type === "multipart/mixed")
      )
    : [[node, isBeside]];

const KNOWN = new Set([
  "multipart/alternative",
  "multipart/mixed",
  "multipart/related",
]);
/** Whether all of a message can be taken apart; a signed or encrypted one cannot. */
const isKnown = (node: Node): boolean =>
  !isMultipart(node) ||
  isFile(node) ||
  (KNOWN.has(node.type) &&
    node.parts !== null &&
    node.parts.every((part) => isKnown(part)));
const canBeTakenApart = (tree: Node) =>
  isKnown(tree) && !/^application\/(?:x-)?pkcs7-/u.test(tree.type);

const filesIn = (tree: Node): Files => {
  const files = leavesOf(tree).filter(([node]) => isFile(node));
  return {
    beside: files.flatMap(([node, isBeside]) => (isBeside ? [node] : [])),
    inside: files.flatMap(([node, isBeside]) => (isBeside ? [] : [node])),
  };
};

/**
 * A part as it is written. A message that is one part itself goes in without its other headers: they
 * stay in the head of the mail, blind copies above all.
 */
const asPart = (node: Node, tree: Node) =>
  node === tree ? contentIn(node) : node.source;

/** Signs an HTML may write by name; any may be written by its number. */
const NAMED = new Map([
  ["amp", "&"],
  ["apos", "'"],
  ["commat", "@"],
  ["gt", ">"],
  ["lpar", "("],
  ["lt", "<"],
  ["percnt", "%"],
  ["quot", '"'],
  ["rpar", ")"],
]);
const signOf = (code: number) =>
  code > 0 && code <= 0x10_ff_ff ? String.fromCodePoint(code) : undefined;
/** An HTML with such signs as themselves. */
const withSigns = (html: string) =>
  html
    .replaceAll(
      /&#(?<code>\d{1,7});/gu,
      (written, code: string) => signOf(Number(code)) ?? written
    )
    .replaceAll(
      /&#x(?<code>[0-9a-f]{1,6});/giu,
      (written, code: string) => signOf(Number.parseInt(code, 16)) ?? written
    )
    .replaceAll(
      /&(?<name>[a-z]+);/giu,
      (written, name: string) => NAMED.get(name.toLowerCase()) ?? written
    );

/** The end of an id where it stands at `from` in `html`, any sign of it percent-encoded or not. */
const endOf = (id: string, html: string, from: number) => {
  let at = from;
  for (const sign of id) {
    const encoded = Buffer.from(sign).toString("hex").replaceAll(/../gu, "%$&");
    const isEncoded =
      html.slice(at, at + encoded.length).toLowerCase() === encoded;
    if (!isEncoded && !html.startsWith(sign, at)) {
      return null;
    }
    at += isEncoded ? encoded.length : sign.length;
  }
  return at;
};

/** Whether an HTML shows the part of its mail with this Content-ID, and not one that goes on. */
export const showsId = (html: string, id: string) => {
  const signs = withSigns(html);
  return [...signs.matchAll(/cid:/giu)].some(({ index }) => {
    const end = endOf(id, signs, index + "cid:".length);
    return end !== null && !/^[\w.@%+$~-]/u.test(signs.slice(end, end + 1));
  });
};

/** Whether an HTML shows a part of its mail, by the part's Content-ID. */
const shows = (html: string | null | undefined, node: Node) => {
  const written =
    fieldOf(node, "content-id")?.trim().replaceAll(/^<|>$/gu, "") ?? "";
  const id = Buffer.from(written, "latin1").toString("utf-8");
  return id !== "" && showsId(html ?? "", id);
};

/** A message's content without its files, wherever they stand, but the pictures `html` shows. */
const withoutFiles = (
  node: Node,
  tree: Node,
  html: string | null
): string | null => {
  if (node.parts === null || isFile(node)) {
    return isFile(node) && !shows(html, node) ? null : asPart(node, tree);
  }
  const parts = node.parts.flatMap(
    (part) => withoutFiles(part, tree, html) ?? []
  );
  if (parts.length === 0) {
    return null;
  }
  // What only held the files beside one part is that part, so a draft does not grow with each change.
  if (parts.length === 1 && node.type === "multipart/mixed") {
    return parts[0] ?? null;
  }
  return parts.every((part, at) => part === node.parts?.[at]?.source) &&
    parts.length === node.parts.length
    ? asPart(node, tree)
    : holding(node, node === tree ? contentFields(node) : node.fields, parts);
};

/** The headers a call gives, worked out from a mail it answers or forwards included. */
const namedBy = (input: Compose, message: Outgoing) => {
  const isReply = input.reply_to_message_id !== undefined;
  const isForward = input.forward_message_id !== undefined;
  return new Map<keyof ReturnType<typeof headersOf>, boolean>([
    ["From", message.from !== undefined],
    ["To", input.to !== undefined || isReply],
    ["Cc", input.cc !== undefined || message.cc.length > 0],
    ["Bcc", input.bcc !== undefined],
    ["Subject", input.subject !== undefined || isReply || isForward],
    ["In-Reply-To", isReply],
    ["References", isReply],
  ]);
};

const PEOPLE = ["to", "cc", "bcc"] as const;

/** What Gmail says a draft has, to hold its message as written against. */
interface Said {
  readonly bcc: string | null;
  readonly cc: string | null;
  readonly files: readonly string[];
  readonly html: string | null;
  readonly to: string | null;
}

/**
 * The fields a call has to give, since what the draft has there cannot be taken over. The pictures
 * `dropped`, an HTML the caller lets go, shows go with it.
 */
export const openIn = (
  raw: string,
  said: Said,
  input: Compose,
  dropped: string | null
) => {
  const tree = treeOf(raw);
  const { beside, inside } = filesIn(tree);
  const isTextGiven = input.body !== undefined || input.html !== undefined;
  const isGiven = input.attachments !== undefined;
  const isAllThere =
    canBeTakenApart(tree) &&
    beside.length + inside.length === said.files.length;
  const open = {
    // A forwarded mail goes below the text, so without one the draft's own would go.
    body: input.forward_message_id !== undefined && !isTextGiven,
    // Files stay beside another text; a picture only where the new HTML shows it.
    files:
      isTextGiven &&
      !isGiven &&
      !(
        isAllThere &&
        inside.every((node) =>
          [input.html, dropped].some((html) => shows(html, node))
        )
      ),
    // Files can stand anywhere in it, so they are only taken out where each is found.
    text: isGiven && !isTextGiven && !isAllThere,
  };
  return [
    ...PEOPLE.filter(
      (name) =>
        said[name] !== null &&
        input[name] === undefined &&
        fieldOf(tree, name) === undefined
    ),
    ...(open.body || open.text ? ["body or html"] : []),
    ...(open.files ? ["attachments"] : []),
  ];
};

/**
 * The message a change makes of the draft's, written out; for a call that leaves nothing open. `html`
 * is the draft's as it is.
 */
export const redrafted = (
  raw: string,
  html: string | null,
  input: Compose,
  message: Outgoing
) => {
  const tree = treeOf(raw);
  const { beside, inside } = filesIn(tree);
  const named = namedBy(input, message);
  const written = Object.entries(headersOf(message)).flatMap(([name, lines]) =>
    [...named].some(([each, isNamed]) => each === name && isNamed) ? lines : []
  );
  const given = new Set(
    [...named].flatMap(([name, isNamed]) =>
      isNamed ? [name.toLowerCase()] : []
    )
  );
  const kept = tree.fields.filter(
    ({ name }) => !given.has(name) && !GMAILS_OWN.test(name)
  );
  const isTextGiven = input.body !== undefined || input.html !== undefined;
  const added = message.attachments.map(filePart);
  const isFilesGiven = input.attachments !== undefined;
  const stay = isFilesGiven ? [] : beside.map((node) => asPart(node, tree));
  const text = isTextGiven
    ? textContent(
        message,
        newBoundary,
        // A picture the new HTML shows is part of it, also one from among the files, where those
        // given are all there are.
        [...inside, ...(isFilesGiven ? beside : [])].flatMap((node) =>
          shows(input.html, node) ? [asPart(node, tree)] : []
        )
      )
    : (withoutFiles(tree, tree, html) ??
      textContent({ text: "" }, newBoundary));
  const content =
    isTextGiven || isFilesGiven || added.length > 0
      ? withFiles(text, [...stay, ...added], newBoundary)
      : contentIn(tree);
  return [
    ...kept.map((field) => field.written),
    ...written,
    "MIME-Version: 1.0",
    content,
  ].join("\r\n");
};
