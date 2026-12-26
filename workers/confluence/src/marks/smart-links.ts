// Who can see or edit a smart link in the page tree. Atlassian retired these functions for the ones in
// access.ts, which take pages, blog posts, whiteboards, databases and folders, and made none for smart
// links. So these are for smart links only: a call says that it is one, and Confluence has to agree.
import { namesGiven, textAt, valueAt, wholeList } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Effect } from "effect";
import type { Schema } from "effect";

import { ANYONE, idsIn } from "../apart.ts";
import { whatItIs } from "../before.ts";
import { firstOf, lacks, only, saidApart, saidName } from "../lacks.ts";
import type { Check } from "../lacks.ts";
import { everyoneByRight, numbers } from "../lists.ts";
import { groupNames, listOrResults, opening } from "../names/access.ts";
import { all, asks, idAt } from "../names/reads.ts";
import {
  RIGHTS,
  SMART_LINK,
  fallsOffLists,
  kind,
  listedNow,
  listsNow,
  opensByReplacing,
  opensByTakingOne,
  peoplePutOn,
  putOn,
  rightsGiven,
  shutsByGiving,
} from "../names/smart-links.ts";
import { readAny, titled } from "../names/things.ts";
import { hasOnly, whom } from "../shows.ts";
import { opensIt, opensSaid } from "./access.ts";
import { the } from "./pages.ts";
import { ONLY_THE_ANSWER } from "./refusing.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const INSTEAD =
  "names.kind has to be smart link. For a page, blog post, whiteboard, database or folder: confluence::api::add-page-permissions, set-page-permissions, delete-page-permissions, set-page-restriction-state and the same for the others";
const isSmartLink: Check = (given) =>
  textAt(given, "names", "kind") === SMART_LINK ? undefined : INSTEAD;
/** The same where the line says who is on its lists. */
const isListed = firstOf(
  isSmartLink,
  saidName("listed", "who is on its lists"),
  saidApart("listed")
);

/** Whoever falls off is on its lists now, so both names say each of them the same way. */
const losesOfListed: Check = (given) => {
  const listed = namesGiven(given, "listed");
  return namesGiven(given, "loses").every((entry) => listed.includes(entry))
    ? undefined
    : "names.loses has somebody who does not stand in names.listed in the same words";
};

const before = whatItIs((at, given) => listsNow(at, idAt(given, "id")));

const itsNames = { ...titled(readAny()), kind };
const names = { ...itsNames, listed: listedNow };
/** Some entries of its lists, where who may edit stands on the one for viewing too. */
const onLists = (
  call: Pick<LineOf<"listed">, "counted" | "given" | "names">,
  entries: readonly string[]
) =>
  everyoneByRight(
    entries,
    call,
    RIGHTS.map(([, can]) => can),
    [...idsIn(call.names("listed")), ...peoplePutOn(call.given)]
  );
const itsList = (call: LineOf<"listed">) => onLists(call, call.names("listed"));
/** That a first entry shuts out everyone who sees or edits it by its place, for each such right. */
const closes = (call: LineOf<"listed">, rights: readonly string[]) => {
  const closed = RIGHTS.flatMap(([right, can]) =>
    rights.includes(right) &&
    !call.names("listed").some((entry) => entry.endsWith(can))
      ? [can]
      : []
  );
  return closed.length === 0
    ? ""
    : `, so nobody else ${closed.join(" or ")} it any more`;
};
const MAY = new Map([
  ["read", "view"],
  ["update", "edit"],
]);
const may = (operation: string | undefined) => MAY.get(operation ?? "");

/** One list of an old restriction's body in words; undefined for what it does not know. */
const listSaid = (
  call: LineOf<string>,
  value: Schema.Json | undefined,
  type: "group" | "user",
  id: "accountId" | "id",
  known_: string
) => {
  const list = listOrResults(value);
  const ids = (list ?? []).map((each) => textAt(each, id));
  // Somebody named twice would be two in a number.
  if (new Set(ids).size !== ids.length) {
    return;
  }
  const said = list?.map((each) =>
    hasOnly(each, [id, "type"]) &&
    [undefined, known_].includes(textAt(each, "type"))
      ? whom(call, type, textAt(each, id))
      : undefined
  );
  const words = said === undefined ? undefined : all(said);
  if (words === undefined) {
    return;
  }
  if (words.length === 0) {
    return type === "user" ? "no people" : "no groups";
  }
  if (!call.counted) {
    return words.join(", ");
  }
  const anyone = words.filter((word) => word === ANYONE);
  const others = words.length - anyone.length;
  return type === "user" ? numbers(others, 0, anyone) : numbers(0, others);
};

/** One right of an old restriction: the people and the groups it names. */
const rightSaid = (call: LineOf<string>, entry: Schema.Json) => {
  const right = may(textAt(entry, "operation"));
  const lists = valueAt(entry, "restrictions");
  if (
    right === undefined ||
    !hasOnly(entry, ["operation", "restrictions"]) ||
    !hasOnly(lists, ["group", "user"])
  ) {
    return;
  }
  const { group, user } = lists;
  const people =
    user === undefined
      ? ""
      : listSaid(call, user, "user", "accountId", "known");
  const groups =
    group === undefined ? "" : listSaid(call, group, "group", "id", "group");
  if (people === undefined || groups === undefined || people + groups === "") {
    return;
  }
  return `${right} for ${[people, groups].filter((part) => part !== "").join(", ")}`;
};

/** An old restriction's body, each right once. */
const restrictions: Show = (value, call) => {
  const entries = listOrResults(value) ?? [];
  const rights = new Set(entries.map((entry) => textAt(entry, "operation")));
  return entries.length === 0 || rights.size !== entries.length
    ? undefined
    : all(entries.map((entry) => rightSaid(call, entry)))?.join("; ");
};

/** Whether somebody the call puts on a list by account id stands on it already, by that id alone. */
const isOnAlready = (given: Given, id: string) =>
  RIGHTS.every(
    ([right, can]) =>
      !(putOn(given, right, "user") ?? []).includes(id) ||
      namesGiven(given, "listed").includes(`${id} ${can}`)
  );

const why =
  "Somebody sees or edits it who could not, or no longer does who could.";
const without = { expand: ONLY_THE_ANSWER };
const aRight = only("operationKey", "read", "update");
const BY_ID = "name them by accountId";
const OLD_IDS = { key: BY_ID, username: BY_ID };

const ofSomebody = (does: "Give" | "Take", field: "accountId" | "groupId") =>
  ({
    asks: asks<string>({
      names: {
        ...itsNames,
        groups: groupNames(["groupId"]),
        ...(does === "Take"
          ? { opens: opensByTakingOne }
          : { shuts: shutsByGiving }),
      },
      said: [field, "id", "operationKey"],
      givesNothing: () => does === "Take",
      says: (call) => {
        const who =
          whom(
            call,
            field === "groupId" ? "group" : "user",
            call.text(field)
          ) ?? "";
        const right = may(call.text("operationKey")) ?? "";
        const it = the(SMART_LINK, call);
        const shuts = call.names("shuts");
        return does === "Give"
          ? `Give ${who} the right to ${right} ${it}${shuts.length === 0 ? "" : `, which ${wholeList(shuts)}`}`
          : `Take ${who} off the list of who can ${right} ${it}${opensIt(call)}`;
      },
    }),
    before,
    mark: "sends",
    refusedFor: firstOf(
      isSmartLink,
      lacks(field, "has to say who"),
      aRight,
      does === "Take"
        ? saidName("opens", "whether that leaves nobody with the right")
        : saidName("shuts", "whether that shuts out everyone else")
    ),
    why,
  }) as const;

const ofLists = (replaces: boolean) =>
  ({
    asks: asks<string>({
      counts: true,
      also: { body: restrictions },
      givesNothing: isOnAlready,
      names: {
        ...names,
        groups: groupNames([
          "body.restrictions.group.id",
          "body.restrictions.group.results.id",
        ]),
        ...(replaces
          ? { loses: fallsOffLists, opens: opensByReplacing }
          : undefined),
      },
      said: ["id"],
      says: (call) => {
        const shut = closes(call, rightsGiven(call.given));
        return replaces
          ? `Replace these lists of ${the(SMART_LINK, call)}${call.counted ? "" : ` (now ${itsList(call)})`}${opensIt(call)}${shut}. OFF: ${onLists(call, call.names("loses"))}. ON`
          : `Add to who opens ${the(SMART_LINK, call)} (now ${itsList(call)})${shut}`;
      },
    }),
    before,
    mark: "sends",
    refusedFor: firstOf(
      isListed,
      lacks("body", "has to be the lists"),
      ...(replaces
        ? [
            saidName("loses", "who falls off the lists"),
            saidApart("loses"),
            losesOfListed,
            saidName("opens", "whether that leaves nobody with a right"),
          ]
        : [])
    ),
    why,
    without,
  }) as const;

export const smartLinks: ConfluenceMarks = {
  "api-v1::add-group-to-content-restriction-by-group-id": ofSomebody(
    "Give",
    "groupId"
  ),
  "api-v1::add-restrictions": ofLists(false),
  "api-v1::add-user-to-content-restriction": {
    ...ofSomebody("Give", "accountId"),
    without: OLD_IDS,
  },
  "api-v1::delete-restrictions": {
    asks: asks({
      counts: true,
      names: { ...names, opens: opening(() => Effect.succeed(true)) },
      said: ["id"],
      says: (call) =>
        `Take EVERYONE off the lists of ${the(SMART_LINK, call)}${opensIt(call)}: ${itsList(call)}`,
    }),
    before,
    mark: "sends",
    refusedFor: firstOf(
      isListed,
      opensSaid(() => true)
    ),
    why,
    without,
  },
  "api-v1::remove-group-from-content-restriction": ofSomebody(
    "Take",
    "groupId"
  ),
  "api-v1::remove-user-from-content-restriction": {
    ...ofSomebody("Take", "accountId"),
    without: OLD_IDS,
  },
  "api-v1::update-restrictions": ofLists(true),
};
