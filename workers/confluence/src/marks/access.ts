// Who can see or edit one thing, and how confidential it is. Wider and narrower both ask: somebody
// gains or loses it either way. What a page or a folder hides, it hides for everything under it.
// https://support.atlassian.com/confluence-cloud/docs/add-or-remove-page-restrictions/
import { listAt, textAt, valueAt, whole, wholeList } from "atlassian";
import type { Given, LineOf } from "atlassian";

import { partOf, whatItIs } from "../before.ts";
import { firstOf, lacks, only } from "../lacks.ts";
import {
  groupNames,
  hadBefore,
  levelChosen,
  levelNow,
  levelOfItsSpace,
  listedNow,
  stateNow,
} from "../names/access.ts";
import { asks } from "../names/reads.ts";
import { read, slideNames, titled } from "../names/things.ts";
import type { Kind } from "../names/things.ts";
import { permissions, whom } from "../shows.ts";
import { the } from "./pages.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const CLOSED = "VIEW_RESTRICTED";
/** Who sees a thing is who sees what is under it; who edits it says nothing of what is under it. */
const stateSaid = (state: string, under: string) =>
  new Map([
    [
      "EDIT_RESTRICTED",
      "seen by whoever sees its place, edited by its own list only",
    ],
    ["OPEN", "open to whoever sees its place"],
    [CLOSED, `seen${under} by its own list only`],
  ]).get(state) ?? whole(state);
/** The same in a word, where a list says the rest. */
const BRIEFLY = new Map([
  ["EDIT_RESTRICTED", "open to view"],
  ["OPEN", "open"],
  [CLOSED, "closed"],
]);

const PRINCIPALS = "body.permissions.principals.principalId";
const LOCKED_OUT = {
  "allow-self-lockout": "the person could shut themselves out",
};
const hasUnder = (kind: Kind) => kind === "folder" || kind === "page";
/** What a change of a list is for what stands under the thing: nothing when only editing changes. */
const andBelow = (kind: Kind, call: LineOf<"state">, isAboutViewing: boolean) =>
  hasUnder(kind) && (isAboutViewing || call.name("state") === CLOSED)
    ? ", and all under it for viewing"
    : "";
const letsView = (given: Given) =>
  listAt(given, "body", "permissions").some(
    (permission) => textAt(permission, "operation") === "read"
  );
const permissionsNow = (kind: Kind) => whatItIs(partOf(kind, "permissions"));

const FILTER = ["operation", "principal-id", "principal-type"];
/** Confluence takes nobody, somebody, or one right of somebody; anything else it refuses. */
const wholeFilter = (given: Given) => {
  const [operation, id, type] = FILTER.map((field) => textAt(given, field));
  return (id === undefined) === (type === undefined) &&
    (operation === undefined || id !== undefined)
    ? undefined
    : "principal-type and principal-id go together, and operation only with them";
};

const now = (call: LineOf<"state">) =>
  ` (${BRIEFLY.get(call.name("state")) ?? whole(call.name("state"))} now)`;
/** The shortest texts a line is tried with, and the most entries it then still names. */
const NO_ROOM = 12;
const FEW = 3;
/** Who is on the list now; how many, where a long one leaves no room, and then the answer names them. */
const itsList = (call: LineOf<"listed">) => {
  const listed = call.names("listed");
  if (listed.length === 0) {
    return "nobody";
  }
  return call.most <= NO_ROOM && listed.length > FEW
    ? `ALL ${listed.length} ENTRIES (read the list first)`
    : wholeList(listed);
};

const accessOf = (
  kind: Kind,
  what: string,
  called = titled(read(kind))
): ConfluenceMarks => {
  const names = { ...called, state: stateNow(kind) };
  const groups = groupNames([PRINCIPALS]);
  const why =
    "Somebody sees or edits it who could not, or no longer does who could.";
  return {
    [`api::add-${kind}-permissions`]: {
      asks: asks({
        also: {
          "body.permissions": permissions(
            (call, at) => ` (now ${call.names("had")[at] ?? ""})`
          ),
        },
        names: { ...names, groups, had: hadBefore(kind) },
        said: ["id"],
        says: (call) =>
          `Change who opens ${the(what, call)}${andBelow(kind, call, letsView(call.given))}${now(call)}`,
      }),
      before: permissionsNow(kind),
      mark: "sends",
      refusedFor: lacks("body.permissions", "has to say who"),
      why,
      without: LOCKED_OUT,
    },
    [`api::delete-${kind}-permissions`]: {
      asks: asks({
        names: {
          ...names,
          groups: groupNames(["principal-id"]),
          listed: listedNow(kind),
        },
        people: [],
        said: ["id", ...FILTER],
        says: (call) => {
          const id = call.text("principal-id");
          const who =
            id === ""
              ? "EVERYONE"
              : (whom(call, call.text("principal-type"), id) ?? "");
          const right = call.text("operation");
          return `Take ${who} off the list of ${the(what, call)}${andBelow(kind, call, right !== "update")}${right === "" ? "" : `, only for the right to ${right === "read" ? "view" : "edit"}`}${now(call)}: ${itsList(call)}`;
        },
      }),
      before: permissionsNow(kind),
      mark: "sends",
      refusedFor: wholeFilter,
      why,
      without: LOCKED_OUT,
    },
    [`api::set-${kind}-permissions`]: {
      asks: asks({
        also: {
          "body.permissions": (value, call) =>
            Array.isArray(value) && value.length === 0
              ? "nobody"
              : permissions(() => "")(value, call),
        },
        names: { ...names, groups, listed: listedNow(kind) },
        said: ["id"],
        says: (call) =>
          `Take ${itsList(call)} off ${the(what, call)}${andBelow(kind, call, letsView(call.given) || call.names("listed").some((entry) => entry.endsWith("can view")))}${now(call)} and list instead`,
      }),
      before: permissionsNow(kind),
      mark: "sends",
      refusedFor: (given) =>
        Array.isArray(valueAt(given, "body", "permissions"))
          ? undefined
          : "body.permissions has to be the whole new list",
      why,
      without: LOCKED_OUT,
    },
    [`api::set-${kind}-restriction-state`]: {
      asks: asks({
        names: { ...names, listed: listedNow(kind) },
        said: ["body.state", "id"],
        says: (call) => {
          const under = hasUnder(kind) ? ", with all under it," : "";
          return `Make ${the(what, call)} ${stateSaid(call.text("body.state"), under)}. It is ${stateSaid(call.name("state"), under)} now. On its list: ${itsList(call)}`;
        },
      }),
      before: whatItIs(partOf(kind, "restriction-state")),
      mark: "sends",
      why,
      without: LOCKED_OUT,
    },
  };
};

const confidentialityOf = (
  kind: Exclude<Kind, "folder" | "slide" | "smart-link">,
  what: string
): ConfluenceMarks => {
  const names = { ...titled(read(kind)), now: levelNow(kind) };
  const why =
    "Everyone sees the level, and the company's rules on export, links and downloads can hang on it.";
  const before = whatItIs(partOf(kind, "classification-level"));
  const ofIt = (call: LineOf<"space" | "title">) =>
    the(call.text("body.status") === "draft" ? "draft of" : what, call);
  return {
    [`api::post-${kind}-classification-level`]: {
      asks: asks({
        names: { ...names, level: levelOfItsSpace(kind) },
        said: ["body.status", "id"],
        says: (call) =>
          `Put the classification of ${ofIt(call)} back from ${whole(call.name("now"))} to its space's, ${whole(call.name("level"))}`,
      }),
      before,
      mark: "sends",
      refusedFor: only("body.status", "current", "draft"),
      why,
    },
    [`api::put-${kind}-classification-level`]: {
      asks: asks({
        names: { ...names, level: levelChosen },
        said: ["body.id", "body.status", "id"],
        says: (call) =>
          `Classify ${ofIt(call)} as ${whole(call.name("level"))} instead of ${whole(call.name("now"))}`,
      }),
      before,
      mark: "sends",
      refusedFor: firstOf(
        lacks("body.id", "has to be the level"),
        only("body.status", "current", "draft")
      ),
      why,
    },
  };
};

export const access: ConfluenceMarks = {
  ...accessOf("blog-post", "blog post"),
  ...accessOf("database", "database"),
  ...accessOf("folder", "folder"),
  ...accessOf("page", "page"),
  ...accessOf("slide", "slide deck", slideNames),
  ...accessOf("whiteboard", "whiteboard"),
  ...confidentialityOf("blog-post", "blog post"),
  ...confidentialityOf("database", "database"),
  ...confidentialityOf("page", "page"),
  ...confidentialityOf("whiteboard", "whiteboard"),
};
