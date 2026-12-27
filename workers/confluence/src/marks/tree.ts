// Where pages stand: moving, copying, archiving and deleting them with what is under them. What a
// page inherits from above it loses with its place, so each can change who sees it.
// https://support.atlassian.com/confluence-cloud/docs/move-copy-and-hide-pages/
// https://support.atlassian.com/confluence-cloud/docs/archive-pages/
// A copy mails whoever it mentions. A copy or a move into another space can mail again those who had to
// do with the pages, who watch them or have tasks on them:
// https://jira.atlassian.com/browse/CONFCLOUD-59506, https://jira.atlassian.com/browse/CONFCLOUD-73099
import {
  countSaid,
  listAt,
  quoted,
  textAt,
  valueAt,
  whole,
  words,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";

import { holdsFields, only } from "../lacks.ts";
import { asks } from "../names/reads.ts";
import {
  below,
  inSpace,
  SAME,
  manyPages,
  placeAt,
  read,
  spaceAround,
  titled,
} from "../names/things.ts";
import { hasOnly } from "../shows.ts";
import { contentNow } from "./edits.ts";
import { MAILS, VIEWS, isYes, the } from "./pages.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const SPACE = "space";
const copiesToSpace = (given: Given) =>
  textAt(given, "body", "destination", "type") === SPACE;
const COPIED = [
  ["copyAttachments", "files"],
  ["copyLabels", "labels"],
  ["copyProperties", "apps' data"],
  ["copyCustomContents", "apps' content"],
  ["copyPermissions", "its own restrictions"],
] as const;
const COPIES = COPIED.map(([field]) => `body.${field}`);
/** The shortest texts a line is tried with: there a page is its title alone. */
const NO_ROOM = 12;
/** What a copy takes along, and that whoever sees its new place sees it. */
const alongWith = ({ given, most }: Pick<LineOf<string>, "given" | "most">) => {
  const taken = COPIED.flatMap(([field, what]) =>
    isYes(given, "body", field) ? [what] : []
  );
  if (most <= NO_ROOM && taken.length === COPIED.length) {
    return ", with everything it has";
  }
  const open = isYes(given, "body", "copyPermissions")
    ? ""
    : ", WITHOUT restrictions";
  return `${taken.length === 0 ? ", text only" : `, with ${taken.join(", ")}`}${open}`;
};

const onePage = (call: Pick<LineOf<"space" | "title">, "most" | "name">) =>
  call.most > NO_ROOM
    ? the("page", call)
    : `${quoted(call.name("title"), call.most)} in ${whole(call.name("space"))}`;
/** A page and all that goes along with it. */
const wholeTree = (call: LineOf<"below" | "space" | "title">) => {
  const count = call.name("below");
  return `${onePage(call)} and ${/^\d/u.test(count) ? `all ${countSaid(count)}` : countSaid(count)} under it`;
};

/** Whom going into another space can mail; said whenever it does, however little room there is. */
const ELSEWHERE = "may mail watchers and people with tasks";
const mailsAlso = (isElsewhere: boolean) =>
  isElsewhere ? `; ${ELSEWHERE}` : "";

/** How the copies of a tree are called. */
const newTitles: Show = (value) => {
  const prefix = textAt(value, "prefix");
  const search = textAt(value, "search");
  const replace = textAt(value, "replace");
  if (
    !hasOnly(value, ["prefix", "replace", "search"]) ||
    (search === undefined) !== (replace === undefined)
  ) {
    return;
  }
  return [
    ...(prefix === undefined ? [] : [`${whole(prefix)} before titles`]),
    ...(search === undefined
      ? []
      : [`${whole(search)} in titles becomes ${whole(replace ?? "")}`]),
  ].join(", ");
};

const POSITIONS = new Map([
  ["after", "after"],
  ["append", "under"],
  ["before", "before"],
]);

export const tree: ConfluenceMarks = {
  "api-v1::archive-pages": {
    asks: asks({
      names: manyPages,
      said: ["body.pages", "body.suppressNotifications"],
      says: ({ given, most, names }) => {
        const each = names("titles").map((title, at) => {
          const under_ = names("under")[at] ?? "";
          const left =
            under_ === "0" ? "" : `, ${countSaid(under_)} right under it`;
          return `${quoted(title, most)} in ${whole(names("spaces")[at] ?? "")}${left}`;
        });
        const mails = isYes(given, "body", "suppressNotifications")
          ? "with no mail"
          : "mailing who made them";
        return `Archive ${each.join("; ")}, ${mails}. They and what is under them lose the restrictions they had from above, so more people may see them`;
      },
    }),
    mark: "sends",
    refusedFor: (given) => {
      const list = listAt(given, "body", "pages");
      return list.length === 0 ||
        list.some(
          (page) => textAt(page, "id") === undefined || !hasOnly(page, ["id"])
        )
        ? "body.pages has to be a list of { id }"
        : undefined;
    },
    why: "Takes pages from everyone's tree, can show them to more people, and mails who made them unless told not to.",
  },
  "api-v1::copy-page": {
    asks: asks({
      also: { "body.pageTitle": words("titled", whole) },
      names: {
        ...titled(read("page")),
        target: placeAt("body.destination.value", copiesToSpace),
        targetSpace: spaceAround(
          "body.destination.value",
          read("page"),
          copiesToSpace
        ),
      },
      said: [
        ...COPIES,
        "body.destination.type",
        "body.destination.value",
        "id",
      ],
      says: (call) => {
        const target = quoted(call.name("target"), call.most);
        const type = call.text("body.destination.type");
        const inside = inSpace(call.name("targetSpace"));
        const where = new Map([
          ["existing_page", `over the page ${target}${inside}, REPLACING it`],
          ["parent_content", `under the item ${target}${inside}`],
          ["parent_page", `under the page ${target}${inside}`],
          [SPACE, `to the space ${whole(call.name("target"))}`],
        ]).get(type);
        return `Copy ${onePage(call)} ${where ?? ""}${alongWith(call)}, mailing whoever it mentions${mailsAlso(call.name("targetSpace") !== SAME)}`;
      },
    }),
    mark: "sends",
    refusedFor: only(
      "body.destination.type",
      SPACE,
      "existing_page",
      "parent_page",
      "parent_content"
    ),
    why: "Others see the copy, perhaps more than saw the page, or lose the page it replaces. Whoever it mentions is mailed, and into another space perhaps its watchers and people with tasks.",
    without: {
      ...VIEWS,
      "body.body": "copy it, then change the copy with a text of its own",
    },
  },
  "api-v1::copy-page-hierarchy": {
    asks: asks({
      also: { "body.titleOptions": newTitles },
      names: {
        ...titled(read("page")),
        below: below("id"),
        target: placeAt("body.destinationPageId", () => false),
        targetSpace: spaceAround("body.destinationPageId", read("page")),
      },
      said: [...COPIES, "body.copyDescendants", "body.destinationPageId", "id"],
      says: (call) =>
        `Copy ${valueAt(call.given, "body", "copyDescendants") === false ? onePage(call) : wholeTree(call)} under ${quoted(call.name("target"), call.most)}${inSpace(call.name("targetSpace"))}${alongWith(call)}, mailing whoever they mention${mailsAlso(call.name("targetSpace") !== SAME)}`,
    }),
    mark: "sends",
    refusedFor: holdsFields("body.titleOptions"),
    why: "Others see the copies, perhaps more than saw the pages. Whoever they mention is mailed, and into another space perhaps their watchers and people with tasks.",
  },
  "api-v1::delete-page-tree": {
    asks: asks({
      names: { ...titled(read("page")), below: below("id") },
      said: ["id"],
      says: (call) =>
        `Move ${wholeTree(call)} to the trash, ${MAILS}. From there they come back one by one`,
    }),
    mark: "sends",
    why: "Takes pages from everyone.",
  },
  "api-v1::move-page": {
    asks: asks({
      names: {
        ...titled(read("page", "pageId"), ["pageId"]),
        below: below("pageId"),
        target: placeAt("targetId", () => false),
        targetSpace: spaceAround("targetId", read("page", "pageId")),
      },
      said: ["pageId", "position", "targetId"],
      says: (call) =>
        `Move ${wholeTree(call)} ${POSITIONS.get(call.text("position")) ?? ""} ${quoted(call.name("target"), call.most)}${inSpace(call.name("targetSpace"))}. Who sees them changes${mailsAlso(call.name("targetSpace") !== SAME)}`,
    }),
    before: contentNow("page", "pageId"),
    mark: "sends",
    refusedFor: only("position", ...POSITIONS.keys()),
    why: "Changes where everyone finds it, can change who sees it, and can mail people when it goes to another space.",
  },
};
