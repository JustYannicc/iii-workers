// The functions written by hand that ask, each as the generated one beside it does: the same
// changes mail the same people.
import {
  cut,
  exact,
  namesGiven,
  quoted,
  textAt,
  valueAt,
  whole,
  words,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Effect } from "effect";

import { cannotHold } from "../contracts/shared.ts";
import { formattingOf, summed } from "../formatting.ts";
import { changesNothing, firstOf } from "../lacks.ts";
import type { Check } from "../lacks.ts";
import { asks, known, oneOf } from "../names/reads.ts";
import { commentNames } from "../names/talk.ts";
import {
  parentTitle,
  read,
  readAny,
  spaceByRef,
  titled,
  under,
} from "../names/things.ts";
import { files } from "../shows.ts";
import { textToStorage } from "../storage.ts";
import { badText, plainText, storageText } from "../texts.ts";
import { notCurrent } from "../written.ts";
import type { WrittenPlace } from "../written.ts";
import { PAGE, changed, editing, formattingSaid, statusNow } from "./edits.ts";
import { MAILS, leaving, the } from "./pages.ts";
import type { ConfluenceAsks } from "./refusing.ts";
import { theComment } from "./talk.ts";

const spaceOfRef = oneOf("The space's name.", "space", (at, ref) =>
  spaceByRef(at, ref).pipe(Effect.map((space) => known(space?.name)))
);

const TEXT = {
  storage: storageText("text"),
  text: plainText("text"),
} satisfies Readonly<Record<string, Show>>;
const oneText: Check = firstOf(badText("storage", "storage"), (given) =>
  valueAt(given, "storage") !== undefined &&
  valueAt(given, "text") !== undefined
    ? "give the body as text or as storage, not both"
    : undefined
);

const hasText = (given: Given) =>
  valueAt(given, "storage") !== undefined ||
  valueAt(given, "text") !== undefined;
const CHANGES = {
  storage: storageText("text", true),
  text: plainText("text", true),
  message: words("noting"),
  title: words("titled", whole),
  version: exact("made against version"),
} satisfies Readonly<Record<string, Show>>;
/** What a new text has: plain text nothing beside its paragraphs. */
const TEXTS = {
  formatting: (given: Given) =>
    formattingOf(
      textAt(given, "storage") ?? textToStorage(textAt(given, "text") ?? "")
    ),
  has: hasText,
};
/** Plain text over more than paragraphs is refused, saying what would go. */
const keepsFormatting: Check = (given) => {
  const has = summed(namesGiven(given, "formatting"));
  return textAt(given, "text") !== undefined && has.length > 0
    ? cannotHold(has)
    : undefined;
};
const isPublished =
  (kind: WrittenPlace): Check =>
  (given) => {
    const now = textAt(given, "names", "status");
    return now === undefined || now === "current"
      ? undefined
      : notCurrent(kind, now);
  };
const aChange = (kind: WrittenPlace): Check =>
  firstOf(
    changesNothing("storage", "text", "title"),
    isPublished(kind),
    oneText,
    (given) =>
      hasText(given) && valueAt(given, "version") === undefined
        ? "version has to be the one the new text was made from, as reading it answers: else a change somebody made meanwhile is lost"
        : undefined,
    formattingSaid(TEXTS),
    keepsFormatting
  );

const publishing = (call: LineOf<"space">, what: string, where: string) =>
  `Publish the ${what} ${quoted(call.text("title"), call.most)} in ${whole(call.name("space"))}${where}, ${MAILS}`;

export const createPageMark: ConfluenceAsks = {
  asks: asks({
    counts: true,
    also: TEXT,
    names: { parent: parentTitle("parent_id"), space: spaceOfRef },
    said: ["parent_id", "space", "title"],
    says: (call) =>
      publishing(
        call,
        "page",
        call.text("parent_id") === ""
          ? " at its top level"
          : ` under ${quoted(call.name("parent"), call.most)}, seen by whoever sees that`
      ),
  }),
  mark: "sends",
  refusedFor: oneText,
  why: "Whoever sees its place can read it, and who watches the space is mailed.",
};

export const updatePageMark: ConfluenceAsks = {
  asks: asks<string>({
    also: CHANGES,
    ...editing(PAGE, ["id"], TEXTS),
    names: changed("page", ["id"], TEXTS),
  }),
  mark: "sends",
  refusedFor: aChange("pages"),
  why: "Everyone who reads it sees the change, and who watches it is mailed.",
};

export const deletePageMark: ConfluenceAsks = {
  asks: asks({
    names: { ...titled(read("page")), under: under("page") },
    said: ["id"],
    says: (call) =>
      `Move ${the("page", call)} to the trash, ${MAILS}${leaving(call.name("under"))}`,
  }),
  mark: "sends",
  why: "Takes it from everyone, and can show others what was under it.",
};

export const createBlogPostMark: ConfluenceAsks = {
  asks: asks({
    counts: true,
    also: TEXT,
    names: { space: spaceOfRef },
    said: ["space", "title"],
    says: (call) => publishing(call, "blog post", ""),
  }),
  mark: "sends",
  refusedFor: oneText,
  why: "Everyone in the space can read it, and who watches the space is mailed.",
};

export const updateBlogPostMark: ConfluenceAsks = {
  asks: asks<string>({
    also: CHANGES,
    ...editing("blog post", ["id"], TEXTS),
    names: changed("blog-post", ["id"], TEXTS),
  }),
  mark: "sends",
  refusedFor: aChange("blogposts"),
  why: "Everyone who reads it sees the change, and who watches it is mailed.",
};

export const renameBlogPostMark: ConfluenceAsks = {
  asks: asks({
    also: { message: words("noting") },
    names: { ...titled(read("blog-post")), status: statusNow("blog-post") },
    said: ["id", "title"],
    says: (call) =>
      `Rename ${the("blog post", call)} to ${cut(call.text("title"), call.most, whole)}, ${MAILS}, over any open draft`,
  }),
  mark: "sends",
  refusedFor: firstOf(isPublished("blogposts"), (given) => {
    const title = (textAt(given, "title") ?? "").trim();
    if (title === "") {
      return "title has to be more than spaces";
    }
    return title === textAt(given, "names", "title")?.trim()
      ? "it has that title already"
      : undefined;
  }),
  why: "Everyone sees the new title, and who watches it is mailed.",
};

export const createCommentMark: ConfluenceAsks = {
  asks: asks({
    also: { text: plainText("saying") },
    names: titled(read("page")),
    said: ["id"],
    says: (call) => `Comment on ${the("page", call)}, mailing who watches it`,
  }),
  mark: "sends",
  why: "Who watches the page is mailed.",
};

export const createInlineCommentMark: ConfluenceAsks = {
  asks: asks({
    also: {
      occurrence: exact("where they occur for the time number"),
      selection: words("on the words"),
      text: plainText("saying"),
    },
    names: titled(read("page")),
    said: ["id"],
    says: (call) =>
      `Comment on a passage of ${the("page", call)}, mailing who watches it`,
  }),
  mark: "sends",
  why: "Who watches the page is mailed.",
};

const inline = commentNames("inline-comments", "comment_id");
export const resolveInlineCommentMark: ConfluenceAsks = {
  asks: asks({
    names: {
      author: inline.author,
      on: inline.on,
      space: inline.space,
      text: inline.text,
    },
    said: ["comment_id", "resolved"],
    says: (call) =>
      `${valueAt(call.given, "resolved") === true ? "Resolve, so it closes for everyone," : "Reopen, for everyone,"} ${theComment(call, "comment_id")}`,
  }),
  mark: "sends",
  why: "Everyone who reads the page sees it, and it can be a colleague's.",
};

const quietly = (given: Given) =>
  textAt(given, "minor_edit") === "false"
    ? "mailing who watches it"
    : "with no mail";
export const uploadAttachmentMark: ConfluenceAsks = {
  asks: asks({
    also: {
      comment: words("noting"),
      file: (value, call) => files([value], call),
    },
    names: titled(readAny()),
    said: ["id", "minor_edit"],
    says: (call) =>
      `Attach to ${the("page or post", call)}, over a file of the same name, ${quietly(call.given)}, for everyone who sees it, unseen here`,
  }),
  mark: "sends",
  why: "Others can open the file, and automation can start from it.",
};
