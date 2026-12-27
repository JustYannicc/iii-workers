// Pages and blog posts. Whoever watches the page or the space is mailed about each change, and
// automation can start from it; Atlassian's API has no way to change one quietly.
// https://support.atlassian.com/confluence-cloud/docs/watch-pages-spaces-and-blogs/
// https://support.atlassian.com/cloud-automation/docs/triggers-in-confluence-automation/
import {
  countSaid,
  exact,
  listAt,
  one,
  quoted,
  textAt,
  valueAt,
  whole,
} from "atlassian";
import type { Given, LineOf } from "atlassian";
import { Effect } from "effect";

import { firstOf, lacks, only } from "../lacks.ts";
import type { Check } from "../lacks.ts";
import { asks, has, known } from "../names/reads.ts";
import type { Site } from "../names/reads.ts";
import { storedDraft, storedSaid, withStored } from "../names/stored.ts";
import type { Written } from "../names/stored.ts";
import {
  parentTitle,
  read,
  readAny,
  readDraft,
  spaceOfId,
  spaceOfKey,
  titled,
  under,
} from "../names/things.ts";
import { hasOnly } from "../shows.ts";
import { badText, bodyText } from "../texts.ts";
import { ONLY_THE_ANSWER } from "./refusing.ts";
import type { ConfluenceMarks } from "./refusing.ts";

type Titled = Pick<LineOf<"space" | "title">, "most" | "name">;

/** A thing as a line names it: what it is, its title, and its space. */
export const the = (what: string, { most, name }: Titled) =>
  `the ${what} ${quoted(name("title"), most)} in ${whole(name("space"))}`;

/** How many things go up a level, and what that does to them. */
export const leaving = (count: string) =>
  count === "" || count === "0"
    ? ""
    : `. The ${countSaid(count)} right under it move up and lose what it hid from others`;

export const isYes = (given: Given, ...path: readonly string[]) =>
  valueAt(given, ...path) === true;

export const MAILS = "mailing its watchers";
export const VIEWS = { expand: ONLY_THE_ANSWER };

/** Who gets to see something new, and that they hear of it. */
const audience = (given: Given) => {
  const seen = has("body.parentId")(given) ? ", seen by whoever sees that" : "";
  const alone = isYes(given, "private") ? ", for you alone" : "";
  if (textAt(given, "body", "status") === "draft") {
    return `${alone}, unpublished`;
  }
  return alone === "" ? `${seen}, ${MAILS}` : alone;
};

const newThing = (
  call: Pick<LineOf<"space">, "given" | "most" | "name" | "text">,
  what: string,
  where: string
) =>
  `${textAt(call.given, "body", "status") === "draft" ? "Create the draft" : "Publish the"} ${what} ${quoted(call.text("body.title"), call.most)} in ${whole(call.name("space"))}${where}${audience(call.given)}`;

const goesUnder = (call: LineOf<"parent">) => {
  if (call.text("body.parentId") !== "") {
    return ` under ${quoted(call.name("parent"), call.most)}`;
  }
  return isYes(call.given, "root-level")
    ? " at its top level"
    : " under its home page";
};

export const STATUSES: Check = only("body.status", "current", "draft");
export const aTitle: Check = lacks("body.title", "has to be the title");
export const oneBody = badText("body.body");

const deleting = (kind: Written, what: string) => ({
  asks: asks<string>({
    names: {
      ...titled(read(kind)),
      // Nothing stands under a blog post.
      ...(kind === "page" ? { under: under(kind) } : undefined),
    },
    said: ["draft", "id", "purge"],
    says: (call) => {
      if (isYes(call.given, "purge")) {
        return `Delete FOR GOOD, out of the trash, ${the(what, call)}, with every version, comment and file`;
      }
      return isYes(call.given, "draft")
        ? `Delete FOR GOOD the draft of ${the(what, call)}`
        : `Move ${the(what, call)} to the trash, ${MAILS}${leaving(textAt(call.given, "names", "under") ?? "")}`;
    },
  }),
  refusedFor: (given: Given) =>
    isYes(given, "purge") && isYes(given, "draft")
      ? "purge and draft are two different deletions"
      : undefined,
});

const ancestors = (given: Given) => listAt(given, "body", "ancestors");
const publishing = {
  asks: asks<string>({
    counts: true,
    also: { "body.version.number": exact("as version") },
    names: {
      parent: one({
        description: "What the page goes under is called now.",
        of: ["body.ancestors.id"],
        read: (given: Given, at: Site) =>
          readAny("above")(at, {
            above: textAt(ancestors(given)[0], "id") ?? "",
          }).pipe(Effect.map((thing) => known(thing?.title))),
        when: (given: Given) => ancestors(given).length > 0,
      }),
      space: spaceOfKey("body.space.key"),
      title: titled(readDraft("draftId"), ["draftId"]).title,
      ...storedDraft("draftId"),
    },
    said: [
      "body.ancestors",
      "body.space.key",
      "body.status",
      "body.title",
      "body.type",
      "draftId",
      "status",
    ],
    says: (call) =>
      `Publish the draft ${quoted(call.name("title"), call.most)} as ${quoted(call.text("body.title"), call.most)} in ${whole(call.name("space"))}${call.name("parent") === "" ? "" : ` under ${quoted(call.name("parent"), call.most)}`}, ${MAILS}${withStored(call, true)}`,
  }),
  mark: "sends",
  refusedFor: firstOf(
    storedSaid(),
    lacks(
      "body.space.key",
      "has to say the space, the one the draft is in to leave it there"
    ),
    only("body.status", "current"),
    only("body.type", "page"),
    only("status", "draft"),
    (given) =>
      valueAt(given, "body", "ancestors") !== undefined &&
      (ancestors(given).length !== 1 ||
        ancestors(given).some(
          (each) => textAt(each, "id") === undefined || !hasOnly(each, ["id"])
        ))
        ? "body.ancestors has to be one { id }: Confluence takes only the last"
        : undefined
  ),
  why: "Others see it from then on, and who watches the space is mailed.",
  without: VIEWS,
} as const;

export const pages: ConfluenceMarks = {
  "api-v1::publish-legacy-draft": publishing,
  "api-v1::publish-shared-draft": publishing,
  "api::create-blog-post": {
    asks: asks({
      counts: true,
      also: {
        "body.body": bodyText("text"),
        "body.createdAt": exact("dated"),
      },
      names: { space: spaceOfId() },
      said: ["body.spaceId", "body.status", "body.title", "private"],
      says: (call) => newThing(call, "blog post", ""),
    }),
    mark: "sends",
    refusedFor: firstOf(aTitle, STATUSES, oneBody),
    why: "Everyone in the space can read it, and who watches the space is mailed.",
  },
  "api::create-page": {
    asks: asks({
      counts: true,
      also: { "body.body": bodyText("text") },
      names: { parent: parentTitle(), space: spaceOfId() },
      said: [
        "body.parentId",
        "body.spaceId",
        "body.status",
        "body.subtype",
        "body.title",
        "private",
        "root-level",
      ],
      says: (call) =>
        newThing(
          call,
          call.text("body.subtype") === "live" ? "live doc" : "page",
          goesUnder(call)
        ),
    }),
    mark: "sends",
    refusedFor: firstOf(
      aTitle,
      STATUSES,
      only("body.subtype", "live"),
      oneBody,
      (given) =>
        isYes(given, "root-level") && has("body.parentId")(given)
          ? "root-level and body.parentId are two different places"
          : undefined
    ),
    why: "Whoever sees its place can read it, and who watches the space is mailed.",
    without: { embedded: "it is for apps" },
  },
  "api::delete-blog-post": {
    ...deleting("blog-post", "blog post"),
    mark: "sends",
    why: "Takes it from everyone, for good when it says so.",
  },
  "api::delete-page": {
    ...deleting("page", "page"),
    mark: "sends",
    why: "Takes it from everyone, for good when it says so, and can show others what was under it.",
  },
};
