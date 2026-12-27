// What is said and done on an issue: comments, files, logged time, watchers, votes and links.
// Everyone who sees the issue sees it, and most of it is mailed.
import {
  address,
  exact,
  quoted,
  richText,
  textAt,
  textsAt,
  valueAt,
  whole,
  wholeId,
  words,
} from "atlassian";
import type { Given, Show } from "atlassian";
import { Effect, Predicate } from "effect";
import { quotedText } from "person-approval/line";

import { idOf, kept, orNone } from "../before.ts";
import { sameComment, sameLink, sameLinkOrNew, sameWork } from "../filled.ts";
import { changesNothing, lacks } from "../lacks.ts";
import {
  commentAuthor,
  commentReadBy,
  commentSeenBy,
  commentText,
  fileName,
  issueLink,
  issueTitle,
  webLink,
  workNow,
  workSeenBy,
  worksNow,
} from "../names/issues.ts";
import { asks } from "../names/reads.ts";
import { files } from "../shows/things.ts";
import { API } from "../site.ts";
import {
  halfVisible,
  readersFrom,
  theComment,
  toCustomer,
  wrongReaders,
} from "../visibility.ts";
import { mailing, theIssue, timeLeft } from "./issues.ts";
import type { JiraMarks } from "./refusing.ts";

const UNSHOWN = "nobody asked would see what it does";
const NO_PROPERTIES = { "body.properties": UNSHOWN };

/** Who may read it: everyone who sees the issue, unless it says a role or a group. */
const KINDS = new Set(["group", "role"]);
const visibility = {
  "body.visibility.type": (value, { given }) =>
    Predicate.isString(value) && KINDS.has(value)
      ? `only for the ${value} ${whole(textAt(given, "body", "visibility", "value") ?? "")}`
      : undefined,
  // Said beside its kind: `halfVisible` refuses the one without the other.
  "body.visibility.value": () => "",
} satisfies Readonly<Record<string, Show>>;
/** Below this much room for each text a line has no word to spare. */
const FULL = 24;
/** The same of one that is there: it had other readers, or the same. */
const newVisibility = {
  ...visibility,
  "body.visibility.type": (value, call) => {
    const said = visibility["body.visibility.type"](value, call);
    // In a full line "until now", beside who sees it, says as much.
    return said === undefined || call.most < FULL
      ? said
      : `from now on ${said}`;
  },
} satisfies Readonly<Record<string, Show>>;

const ESTIMATE = {
  adjustEstimate: exact("time left"),
  newEstimate: exact("set to"),
} satisfies Readonly<Record<string, Show>>;
const work = {
  ...ESTIMATE,
  ...visibility,
  "body.comment": richText("saying"),
  "body.started": exact("begun"),
  "body.timeSpent": exact("time"),
  "body.timeSpentSeconds": exact("seconds"),
} satisfies Readonly<Record<string, Show>>;

const VISIBLE = ["visibility"];

/** The issue a link's comment goes on, by Atlassian's description. */
const inwardOf = (given: Given) =>
  textAt(given, "body", "inwardIssue", "key") ?? "";
const hasComment = (given: Given) =>
  valueAt(given, "body", "comment") !== undefined;

/** A comment as it is, to put back. */
const commentNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { comment: idOf(given), issue: idOf(given, "issueIdOrKey") },
      path: `${API}/issue/{issue}/comment/{comment}`,
    }),
  ["body", "jsdPublic", ...VISIBLE]
);

/** A logged time as it is, to put back. */
const worklogNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { issue: idOf(given, "issueIdOrKey"), worklog: idOf(given) },
      path: `${API}/issue/{issue}/worklog/{worklog}`,
    }),
  ["comment", "started", "timeSpent", "timeSpentSeconds", ...VISIBLE]
);

const works = ({
  given,
  names,
}: {
  readonly given: Given;
  readonly names: (key: "works") => readonly string[];
}) =>
  textsAt(given, "body", "ids")
    .map((id, at) => `${whole(names("works")[at] ?? "")} (${wholeId(id)})`)
    .join(", ");

const oneOf = (given: Given, ...paths: readonly string[]) =>
  paths.find((path) => textAt(given, ...path.split(".")) !== undefined);

const link = {
  "body.globalId": exact("known as"),
  "body.object.summary": words("about"),
  "body.object.title": words("titled", whole),
  "body.object.url": address("to"),
  "body.relationship": exact("which"),
} satisfies Readonly<Record<string, Show>>;
const LINK = ["application", "globalId", "object", "relationship"];

/** A web link as it is, to put back; null for a new one. */
const linkNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: {
        issue: idOf(given, "issueIdOrKey"),
        link: idOf(given, "linkId"),
      },
      path: `${API}/issue/{issue}/remotelink/{link}`,
    }),
  LINK
);
const linkKnownAs = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { issue: idOf(given, "issueIdOrKey") },
      path: `${API}/issue/{issue}/remotelink`,
      query: { globalId: textAt(given, "body", "globalId") },
    }),
  LINK
);
/** What Jira does where a call does not say: whether there is one already, only its globalId tells. */
const newLink = (given: Given) => {
  const isNamed = valueAt(given, "body", "relationship") !== undefined;
  if (valueAt(given, "body", "globalId") === undefined) {
    return isNamed ? "" : ', which "links to"';
  }
  return `, or change the one of this globalId and keep its rest${isNamed ? "" : '; a new one "links to"'}`;
};
const LINK_WITHOUT = {
  "body.application": UNSHOWN,
  "body.object.icon": "a line cannot show a picture",
  "body.object.status": UNSHOWN,
};

export const talk: JiraMarks = {
  "api::add-attachment": {
    asks: asks({
      also: { files },
      names: { issue: issueTitle() },
      said: ["issueIdOrKey"],
      says: (call) =>
        `Attach to ${theIssue(call)}, for everyone who sees it, unseen here`,
    }),
    mark: "sends",
    refusedFor: lacks("files", "has to hold a file"),
    why: "Others can open the file, and they are mailed.",
  },
  "api::add-comment": {
    asks: asks({
      also: { ...visibility, "body.body": richText("saying") },
      names: { issue: issueTitle(), seenBy: commentReadBy() },
      said: ["issueIdOrKey"],
      says: (call) =>
        `${toCustomer(call.given)}Comment on ${theIssue(call)}, mailing its watchers`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.body", "has to be the text")(given) ??
      halfVisible()(given) ??
      wrongReaders(given),
    why: "Its watchers are mailed.",
    without: {
      ...NO_PROPERTIES,
      "body.visibility.identifier": "name the role or the group by value",
    },
  },
  "api::add-vote": {
    asks: asks({
      names: { issue: issueTitle() },
      said: ["issueIdOrKey"],
      says: (call) =>
        `Vote for ${theIssue(call)}. Others see the vote and may see whose`,
    }),
    mark: "sends",
    why: "A vote is a like: others see it.",
  },
  "api::add-watcher": {
    asks: asks({
      names: { issue: issueTitle() },
      people: ["body"],
      said: ["body", "issueIdOrKey"],
      says: (call) =>
        `Make ${call.holder(call.text("body"))} watch ${theIssue(call)}. Jira mails them about it from then on`,
    }),
    mark: "sends",
    refusedFor: lacks("body", "has to say who: Jira takes nobody for you"),
    why: "Jira mails that person from then on.",
  },
  "api::add-worklog": {
    asks: asks({
      also: { ...work, reduceBy: exact("less by") },
      names: { issue: issueTitle() },
      said: ["issueIdOrKey", "notifyUsers"],
      says: (call) =>
        `Log time on ${theIssue(call)}, ${mailing(call)}${timeLeft(call)}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      oneOf(given, "body.timeSpent", "body.timeSpentSeconds") === undefined
        ? "body.timeSpent has to say how long"
        : halfVisible()(given),
    why: "Others see it, and its watchers are mailed.",
    without: {
      ...NO_PROPERTIES,
      "body.visibility.identifier": "name the role or the group by value",
      overrideEditableFlag: "it is for apps",
    },
  },
  "api::bulk-delete-worklogs": {
    asks: asks({
      also: { adjustEstimate: exact("time left") },
      names: { issue: issueTitle(), works: worksNow },
      said: ["body.ids", "issueIdOrKey"],
      says: (call) =>
        `Delete logged time from ${theIssue(call)} for good, telling nobody${timeLeft(call)}: ${works(call)}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.ids", "has to name what is deleted"),
    why: "Takes records from those who logged them, and Jira tells nobody.",
    without: { overrideEditableFlag: "it is for apps" },
  },
  "api::bulk-move-worklogs": {
    asks: asks({
      also: { adjustEstimate: exact("time left") },
      names: {
        issue: issueTitle(),
        target: issueTitle("body.issueIdOrKey"),
        works: worksNow,
      },
      said: ["body.ids", "body.issueIdOrKey", "issueIdOrKey"],
      says: (call) =>
        `Move logged time from ${theIssue(call)} to ${wholeId(call.text("body.issueIdOrKey"))} ${quoted(call.name("target"), call.most)}, with no mail and no history${timeLeft(call)}: ${works(call)}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      textsAt(given, "body", "ids").length === 0
        ? "body.ids has to name what is moved"
        : undefined,
    why: "Changes others' records, and nobody could see that it happened.",
    without: { overrideEditableFlag: "it is for apps" },
  },
  "api::create-or-update-remote-issue-link": {
    asks: asks({
      also: link,
      names: { issue: issueTitle() },
      said: ["issueIdOrKey"],
      says: (call) =>
        `Put a web link on ${theIssue(call)}${newLink(call.given)}`,
    }),
    before: (given, at) =>
      textAt(given, "body", "globalId") === undefined
        ? Effect.succeed(null)
        : orNone(linkKnownAs(given, at)),
    filled: sameLinkOrNew,
    mark: "sends",
    refusedFor: lacks("body.object.url", "has to say where it leads"),
    why: "Everyone who sees the issue sees the link.",
    without: LINK_WITHOUT,
  },
  "api::delete-comment": {
    asks: asks({
      names: { author: commentAuthor, issue: issueTitle(), text: commentText },
      said: ["id", "issueIdOrKey"],
      says: (call) =>
        `Delete for good, for everyone, the comment by ${whole(call.name("author"))} on ${theIssue(call)}: ${quoted(call.name("text"), call.most, quotedText)}`,
    }),
    mark: "sends",
    why: "Takes it from everyone, and the issue's watchers are mailed.",
  },
  "api::delete-issue-link": {
    asks: asks({
      names: { link: issueLink },
      said: ["linkId"],
      says: ({ name }) =>
        `Take away the link between two Jira issues: ${whole(name("link"))}`,
    }),
    mark: "sends",
    why: "Others read both issues, and automation can start from it.",
  },
  "api::delete-remote-issue-link-by-global-id": {
    asks: asks({
      names: { issue: issueTitle(), link: webLink("globalId") },
      said: ["globalId", "issueIdOrKey"],
      says: (call) =>
        `Take the web link ${call.names("link").map(whole).join(", ")} off ${theIssue(call)}`,
    }),
    mark: "sends",
    why: "Everyone who sees the issue loses the link.",
  },
  "api::delete-remote-issue-link-by-id": {
    asks: asks({
      names: { issue: issueTitle(), link: webLink("linkId") },
      said: ["issueIdOrKey", "linkId"],
      says: (call) =>
        `Take the web link ${call.names("link").map(whole).join(", ")} off ${theIssue(call)}`,
    }),
    mark: "sends",
    why: "Everyone who sees the issue loses the link.",
  },
  "api::delete-worklog": {
    asks: asks({
      also: {
        ...ESTIMATE,
        increaseBy: exact("more by"),
      },
      names: { issue: issueTitle(), work: workNow },
      said: ["id", "issueIdOrKey", "notifyUsers"],
      says: (call) =>
        `Delete the logged time ${whole(call.name("work"))} (${wholeId(call.text("id"))}) from ${theIssue(call)} for good, ${mailing(call)}${timeLeft(call)}`,
    }),
    mark: "sends",
    why: "Takes a record others see, and its watchers are mailed.",
    without: { overrideEditableFlag: "it is for apps" },
  },
  "api::link-issues": {
    asks: asks({
      also: {
        "body.comment.body": richText("commenting on the inward one"),
        "body.comment.visibility.type": exact("only for the"),
        "body.comment.visibility.value": exact("called"),
      },
      names: {
        inward: issueTitle("body.inwardIssue.key"),
        outward: issueTitle("body.outwardIssue.key"),
        seenBy: commentReadBy(inwardOf, hasComment),
      },
      said: ["body.inwardIssue.key", "body.outwardIssue.key", "body.type.name"],
      says: ({ given, most, name, text }) =>
        `${toCustomer(given, "THE COMMENT")}Link two Jira issues as ${whole(text("body.type.name"))}: inward ${wholeId(text("body.inwardIssue.key"))} ${quoted(name("inward"), most)}, outward ${wholeId(text("body.outwardIssue.key"))} ${quoted(name("outward"), most)}`,
    }),
    mark: "sends",
    refusedFor: (given) => {
      const missing = [
        "body.inwardIssue.key",
        "body.outwardIssue.key",
        "body.type.name",
      ].find((path) => oneOf(given, path) === undefined);
      return missing === undefined
        ? (halfVisible("body.comment.visibility")(given) ?? wrongReaders(given))
        : `${missing} has to name it`;
    },
    why: "Others read both issues, and automation can start from it.",
  },
  "api::remove-attachment": {
    asks: asks({
      names: { file: fileName },
      said: ["id"],
      says: ({ name, text }) =>
        `Delete the file ${whole(name("file"))} (${wholeId(text("id"))}) from its Jira issue for good, for everyone`,
    }),
    mark: "sends",
    why: "Takes a file from everyone who sees the issue.",
  },
  "api::remove-vote": {
    asks: asks({
      names: { issue: issueTitle() },
      said: ["issueIdOrKey"],
      says: (call) =>
        `Take back the vote for ${theIssue(call)}. Others see the count`,
    }),
    mark: "sends",
    why: "Others see that it is gone.",
  },
  "api::remove-watcher": {
    asks: asks({
      names: { issue: issueTitle() },
      said: ["accountId", "issueIdOrKey"],
      says: (call) =>
        `Stop ${call.holder(call.text("accountId"))} watching ${theIssue(call)}. Jira no longer mails them about it`,
    }),
    mark: "sends",
    refusedFor: lacks("accountId", "has to say who"),
    why: "Somebody stops hearing of an issue they followed.",
  },
  "api::update-comment": {
    asks: asks({
      also: {
        ...newVisibility,
        "body.body": richText("to say"),
      },
      names: {
        author: commentAuthor,
        issue: issueTitle(),
        seenBy: commentSeenBy,
        text: commentText,
      },
      said: ["id", "issueIdOrKey", "notifyUsers"],
      says: (call) =>
        `${toCustomer(call.given)}Change ${theComment(call.name("author"), call.name("seenBy"), readersFrom(call.given, call.name("seenBy")))} on ${theIssue(call)}, ${mailing(call)}, from ${quoted(call.name("text"), call.most, quotedText)}`,
    }),
    before: commentNow,
    filled: sameComment,
    mark: "sends",
    refusedFor: (given) =>
      valueAt(given, "body", "body") === undefined
        ? "body.body has to be the whole new text"
        : halfVisible()(given),
    why: "Everyone who sees the issue reads it, and they are mailed.",
    without: {
      ...NO_PROPERTIES,
      "body.visibility.identifier": "name the role or the group by value",
      overrideEditableFlag: "it is for apps",
    },
  },
  "api::update-remote-issue-link": {
    asks: asks({
      also: link,
      names: { issue: issueTitle(), link: webLink("linkId") },
      said: ["issueIdOrKey", "linkId"],
      says: (call) =>
        `Change the web link ${call.names("link").map(whole).join(", ")} on ${theIssue(call)} and keep its rest`,
    }),
    before: linkNow,
    filled: sameLink,
    mark: "sends",
    refusedFor: changesNothing(link),
    why: "Everyone who sees the issue sees the link.",
    without: LINK_WITHOUT,
  },
  "api::update-worklog": {
    asks: asks({
      also: { ...work, ...newVisibility },
      names: { issue: issueTitle(), seenBy: workSeenBy, work: workNow },
      said: ["id", "issueIdOrKey", "notifyUsers"],
      says: (call) =>
        `Change the logged time ${whole(call.name("work"))} (${wholeId(call.text("id"))})${readersFrom(call.given, call.name("seenBy"))} on ${theIssue(call)}, ${mailing(call)}${timeLeft(call)}`,
    }),
    before: worklogNow,
    filled: sameWork,
    mark: "sends",
    refusedFor: (given) => changesNothing(work)(given) ?? halfVisible()(given),
    why: "Others see it, and its watchers are mailed.",
    without: {
      ...NO_PROPERTIES,
      "body.visibility.identifier": "name the role or the group by value",
      overrideEditableFlag: "it is for apps",
    },
  },
};
