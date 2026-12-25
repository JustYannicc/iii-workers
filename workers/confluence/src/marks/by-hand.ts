// The functions written by hand that ask, each as the generated one beside it does: the same
// changes mail the same people.
import { exact, quoted, textAt, valueAt, whole, words } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Effect } from "effect";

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
import {
  PAGE,
  edited,
  editing,
  goesOut,
  statusSaid,
  unlessBack,
} from "./edits.ts";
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
  storage: unlessBack(storageText("text", true)),
  text: unlessBack(plainText("text", true)),
  message: words("noting"),
  title: unlessBack(words("titled")),
  version: exact("made against version"),
} satisfies Readonly<Record<string, Show>>;
const aChange: Check = firstOf(
  changesNothing("storage", "text", "title"),
  statusSaid,
  oneText,
  (given) =>
    hasText(given) && valueAt(given, "version") === undefined
      ? "version has to be the one the new text was made from, as reading it answers: else a change somebody made meanwhile is lost"
      : undefined,
  goesOut(hasText, (given) => {
    const text = textAt(given, "text");
    return (
      textAt(given, "storage") ??
      (text === undefined ? undefined : textToStorage(text))
    );
  })
);

const publishing = (call: LineOf<"space">, what: string, where: string) =>
  `Publish the ${what} ${quoted(call.text("title"), call.most)} in ${whole(call.name("space"))}${where}, ${MAILS}`;

export const createPageMark: ConfluenceAsks = {
  asks: asks({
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
    ...editing(PAGE, ["id"], hasText),
    names: edited("page", ["id"], hasText),
  }),
  mark: "sends",
  refusedFor: aChange,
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
    ...editing("blog post", ["id"], hasText),
    names: edited("blog-post", ["id"], hasText),
  }),
  mark: "sends",
  refusedFor: aChange,
  why: "Everyone who reads it sees the change, and who watches it is mailed.",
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
