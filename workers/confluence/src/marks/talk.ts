// What is said on pages: comments, and ticking off tasks. Whoever watches the page is mailed about a
// comment, and so is whoever a text mentions.
import {
  countSaid,
  exact,
  quoted,
  textAt,
  valueAt,
  whole,
  wholeId,
  words,
} from "atlassian";
import type { LineOf } from "atlassian";
import { Predicate } from "effect";
import { quotedText } from "person-approval/line";

import { kept } from "../before.ts";
import { exactlyOne, firstOf, lacks, only } from "../lacks.ts";
import { asks, idAt } from "../names/reads.ts";
import { formattingNow } from "../names/stored.ts";
import {
  commentedOn,
  commentNames,
  commentText,
  taskNames,
} from "../names/talk.ts";
import type { Comments } from "../names/talk.ts";
import { hasOnly } from "../shows.ts";
import { badText, bodyText } from "../texts.ts";
import { BODY, formattingSaid, losing } from "./edits.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const ON = ["body.attachmentId", "body.blogPostId", "body.pageId"];
const PARENT = "body.parentCommentId";
export const APPS = "it is for apps' own content";

/** A comment as a line names it: whose, on what, what it says now, and its number. */
export const theComment = (
  {
    most,
    name,
    text,
  }: Pick<LineOf<"author" | "on" | "space" | "text">, "most" | "name" | "text">,
  field = "comment-id"
) =>
  `the comment by ${whole(name("author"))} on ${quoted(name("on"), most)} in ${whole(name("space"))} (${text(field)}): ${quoted(name("text"), most, quotedText)}`;

/** Whose comment it is, on what, and what it says. */
const theirNames = (place: Comments, field?: string) => {
  const { author, on, space, text } = commentNames(place, field);
  return { author, on, space, text };
};
/** The same of a comment that gets another text, with what the old one has beside paragraphs. */
const changedNames = (place: Comments, list: string) => ({
  ...theirNames(place),
  formatting: formattingNow(
    `confluence::${list}::list`,
    commentText(place),
    BODY.has
  ),
});
/** The same of the comment a call answers, when it answers one. */
const answered = (place: Comments) => {
  const { author, on, space, text } = theirNames(place, PARENT);
  return { author, replyOn: on, replySpace: space, text };
};
const commenting = (
  call: LineOf<"author" | "on" | "replyOn" | "replySpace" | "space" | "text">,
  what: string
) =>
  call.text(PARENT) === ""
    ? `${what} ${quoted(call.name("on"), call.most)} in ${whole(call.name("space"))}, mailing who watches it`
    : `Reply on ${quoted(call.name("replyOn"), call.most)} in ${whole(call.name("replySpace"))} to ${whole(call.name("author"))}'s comment ${wholeId(call.text(PARENT))}, ${quoted(call.name("text"), call.most, quotedText)}, mailing who watches it`;

const VERSION = {
  "body.version.message": words("noting"),
  "body.version.number": exact("as version"),
};
const commentNow = (place: Comments) =>
  kept(
    (at, given) =>
      at.send({
        method: "GET",
        params: { id: idAt(given, "comment-id"), place },
        path: `${at.v2}/{place}/{id}`,
        query: { "body-format": "storage" },
      }),
    ["body", "resolutionStatus", "version"]
  );

const deletedComment = (place: Comments) =>
  ({
    asks: asks({
      names: commentNames(place),
      said: ["comment-id"],
      says: (call) => {
        const replies = call.name("replies");
        const also =
          replies === "0" ? "" : `, which has ${countSaid(replies)} replies`;
        return `Delete FOR GOOD, for everyone, ${theComment(call)}${also}`;
      },
    }),
    mark: "sends",
    why: "Takes it from everyone who reads the page, with no way back.",
  }) as const;

export const talk: ConfluenceMarks = {
  "api::create-footer-comment": {
    asks: asks({
      also: { "body.body": bodyText("saying") },
      names: { ...commentedOn(...ON), ...answered("footer-comments") },
      said: [...ON, PARENT],
      says: (call) => commenting(call, "Comment on"),
    }),
    mark: "sends",
    refusedFor: firstOf(
      exactlyOne(...ON, PARENT),
      lacks("body.body", "has to be the text"),
      badText("body.body")
    ),
    why: "Who watches the page is mailed.",
    without: { "body.customContentId": APPS },
  },
  "api::create-inline-comment": {
    asks: asks({
      also: {
        "body.body": bodyText("saying"),
        "body.inlineCommentProperties.textSelection": words("on the words"),
        "body.inlineCommentProperties.textSelectionMatchCount": (value) =>
          Predicate.isNumber(value) ? `found ${value} times` : undefined,
        "body.inlineCommentProperties.textSelectionMatchIndex": (value) =>
          Predicate.isNumber(value)
            ? `the one after ${value} others`
            : undefined,
      },
      names: {
        ...commentedOn("body.blogPostId", "body.pageId"),
        ...answered("inline-comments"),
      },
      said: ["body.blogPostId", "body.pageId", PARENT],
      says: (call) => commenting(call, "Comment on a passage of"),
    }),
    mark: "sends",
    refusedFor: firstOf(
      exactlyOne("body.blogPostId", "body.pageId", PARENT),
      lacks("body.body", "has to be the text"),
      badText("body.body"),
      (given) =>
        (textAt(given, "body", "parentCommentId") === undefined) ===
        (valueAt(given, "body", "inlineCommentProperties") !== undefined)
          ? undefined
          : "body.inlineCommentProperties has to say which words, except for a reply"
    ),
    why: "Who watches the page is mailed.",
  },
  "api::delete-footer-comment": deletedComment("footer-comments"),
  "api::delete-inline-comment": deletedComment("inline-comments"),
  "api::update-footer-comment": {
    asks: asks({
      also: {
        body: (value, call) => {
          const text = bodyText("to say")(valueAt(value, "body") ?? null, call);
          const version = valueAt(value, "version");
          const note = textAt(version, "message");
          return text !== undefined &&
            hasOnly(value, ["body", "version"]) &&
            hasOnly(version, ["message", "number"]) &&
            textAt(version, "number") !== undefined
            ? [
                text,
                `as version ${whole(textAt(version, "number") ?? "")}`,
                ...(note === undefined ? [] : [`noting ${whole(note)}`]),
              ].join(", ")
            : undefined;
        },
      },
      names: changedNames("footer-comments", "comments"),
      said: ["comment-id"],
      says: (call) =>
        `Change, for everyone, ${theComment(call)}${losing(BODY, call)}`,
    }),
    before: commentNow("footer-comments"),
    mark: "sends",
    refusedFor: firstOf(
      lacks("body.body", "has to be the whole new text"),
      lacks("body.version.number", "has to be the next version's number"),
      badText("body.body"),
      formattingSaid()
    ),
    why: "Everyone who reads the page reads it, a colleague's comment too.",
  },
  "api::update-inline-comment": {
    asks: asks({
      also: {
        ...VERSION,
        "body.body": bodyText("to say"),
        "body.resolved": (value) =>
          value === true ? "RESOLVED, so it closes" : "open again",
      },
      names: changedNames("inline-comments", "inline-comments"),
      said: ["comment-id"],
      says: (call) =>
        `Change, for everyone, ${theComment(call)}${losing(BODY, call)}`,
    }),
    before: commentNow("inline-comments"),
    mark: "sends",
    refusedFor: firstOf(
      lacks(
        "body.body",
        "has to be the whole text, the old one to keep it: Atlassian does not say what a comment says without it"
      ),
      only("body.resolved", true, false),
      badText("body.body"),
      formattingSaid()
    ),
    why: "Everyone who reads the page reads it, a colleague's comment too.",
  },
  "api::update-task": {
    asks: asks({
      names: taskNames,
      said: ["body.status", "id"],
      says: (call) =>
        `${call.text("body.status") === "complete" ? "Tick off" : "Open again"} the task ${quoted(call.name("task"), call.most, quotedText)} (${wholeId(call.text("id"))}) of ${whole(call.name("assignee"))} on ${quoted(call.name("on"), call.most)} in ${whole(call.name("space"))}`,
    }),
    mark: "sends",
    why: "It can be a colleague's, and everyone who reads the page sees it.",
    without: Object.fromEntries(
      [
        "assignedTo",
        "blogPostId",
        "completedAt",
        "completedBy",
        "createdAt",
        "createdBy",
        "dueAt",
        "id",
        "localId",
        "pageId",
        "spaceId",
        "updatedAt",
      ].map((field) => [
        `body.${field}`,
        "Atlassian changes only the status here",
      ])
    ),
  },
};
