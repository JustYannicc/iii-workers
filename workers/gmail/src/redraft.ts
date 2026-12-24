// A draft changed in place. Gmail replaces the whole message of a draft with what is sent, so what a
// call does not name is taken over from the message there now as it is written: its other headers,
// its text, its files and the pictures in its text. What cannot be taken over is refused by name.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.drafts/update
import type { Compose } from "./compose-contracts.ts";
import { contentIn, fieldOf, isFile, treeOf } from "./mime-tree.ts";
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
  /** Whether there is something in it that nobody could take apart. */
  readonly isWhole: boolean;
}

/** Every part that holds no others, with whether it stands beside the text. */
const leavesOf = (
  node: Node,
  isBeside = true
): readonly (readonly [Node, boolean])[] =>
  node.type.startsWith("multipart/")
    ? (node.parts ?? []).flatMap((part) =>
        leavesOf(part, isBeside && node.type === "multipart/mixed")
      )
    : [[node, isBeside]];

const KNOWN = new Set([
  "multipart/alternative",
  "multipart/mixed",
  "multipart/related",
]);
const isKnown = (node: Node): boolean =>
  !node.type.startsWith("multipart/") ||
  (KNOWN.has(node.type) &&
    node.parts !== null &&
    node.parts.every((part) => isKnown(part)));

const filesIn = (tree: Node): Files => {
  const files = leavesOf(tree).filter(([node]) => isFile(node));
  return {
    beside: files.flatMap(([node, isBeside]) => (isBeside ? [node] : [])),
    inside: files.flatMap(([node, isBeside]) => (isBeside ? [] : [node])),
    isWhole: isKnown(tree),
  };
};

/** The content without the files beside its text; null when nothing is left. */
const withoutFiles = (node: Node): string | null => {
  if (node.type !== "multipart/mixed" || node.parts === null) {
    return isFile(node) && !node.type.startsWith("multipart/")
      ? null
      : contentIn(node);
  }
  const [first, ...more] = node.parts.flatMap(
    (part) => withoutFiles(part) ?? []
  );
  return first === undefined ? null : withFiles(first, more, newBoundary);
};

/** Whether an HTML shows a part of its mail, by the part's Content-ID. */
const shows = (html: string | null | undefined, node: Node) => {
  const id = fieldOf(node, "content-id")?.replaceAll(/^<|>$/gu, "");
  return id !== undefined && id !== "" && html?.includes(`cid:${id}`) === true;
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
  const { beside, inside, isWhole } = filesIn(tree);
  const isTextGiven = input.body !== undefined || input.html !== undefined;
  const isGiven = input.attachments !== undefined;
  const isAllThere =
    isWhole && beside.length + inside.length === said.files.length;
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
    text: isGiven && !isTextGiven && !isWhole,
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

/** The message a change makes of the draft's, written out; for a call that leaves nothing open. */
export const redrafted = (raw: string, input: Compose, message: Outgoing) => {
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
  const stay = isFilesGiven ? [] : beside.map(({ source }) => source);
  const text = isTextGiven
    ? textContent(
        message,
        newBoundary,
        isFilesGiven
          ? []
          : inside
              .filter((node) => shows(input.html, node))
              .map(({ source }) => source)
      )
    : (withoutFiles(tree) ?? textContent({ text: "" }, newBoundary));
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
