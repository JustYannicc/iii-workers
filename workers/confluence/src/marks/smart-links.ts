// Who can see or edit a smart link in the page tree. Atlassian retired these functions for the ones in
// access.ts, which take pages, blog posts, whiteboards, databases and folders, and made none for smart
// links. So these are for smart links only: a call says that it is one, and Confluence has to agree.
import { one, several, textAt, valueAt, wholeList } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Effect, Schema } from "effect";

import { whatItIs } from "../before.ts";
import { firstOf, lacks, only } from "../lacks.ts";
import { groupNames, listOrResults } from "../names/access.ts";
import { all, asks, idAt, known, maybe, text } from "../names/reads.ts";
import type { Fails, Needs, Site } from "../names/reads.ts";
import { placeOf, readAny, titled } from "../names/things.ts";
import { service } from "../service.ts";
import { hasOnly, whom } from "../shows.ts";
import { the } from "./pages.ts";
import { ONLY_THE_ANSWER } from "./refusing.ts";
import type { ConfluenceMarks } from "./refusing.ts";

const SMART_LINK = "smart link";
const INSTEAD =
  "names.kind has to be smart link. For a page, blog post, whiteboard, database or folder: confluence::api::add-page-permissions, set-page-permissions, delete-page-permissions, set-page-restriction-state and the same for the others";
const isSmartLink = (given: Given) =>
  textAt(given, "names", "kind") === SMART_LINK ? undefined : INSTEAD;

const kind = one<Site, Fails, Needs>({
  description: `What the item is. These functions are for a ${SMART_LINK} only, in these words. Atlassian's staff wrote in October 2026 that smart links do not support content permissions, so Confluence may refuse the change or do nothing.`,
  of: [],
  read: (given, at) =>
    placeOf(at, idAt(given, "id")).pipe(
      Effect.map((place) =>
        place === "embeds" ? SMART_LINK : (place ?? "something else")
      )
    ),
});

const Listed = maybe(
  Schema.Struct({
    limit: maybe(Schema.Int),
    results: maybe(
      Schema.Array(Schema.Struct({ displayName: text, name: text }))
    ),
  })
);
const Restriction = maybe(
  Schema.Struct({
    restrictions: maybe(Schema.Struct({ group: Listed, user: Listed })),
  })
);
/** Who is on one list; undefined when Confluence leaves it out, or it may go on: it says so by its limit. */
const everyoneOn = (
  list: typeof Listed.Type | undefined,
  says: (one: {
    displayName?: string | null;
    name?: string | null;
  }) => string | undefined
) => {
  const found = known(list?.results);
  const limit = known(list?.limit);
  return found === undefined || limit === undefined || found.length >= limit
    ? undefined
    : all(found.map(says));
};
const now = (at: Site, id: string) =>
  at.send({
    method: "GET",
    params: { id },
    path: `${at.v1}/content/{id}/restriction/byOperation`,
    query: {
      expand: "restrictions.user,restrictions.group",
    },
  });
const listedNow = several<Site, Fails, Needs>({
  description:
    "Who is on its lists now, each as in: Ada Example can view; the group editors can edit. From confluence::api-v1::get-restrictions-by-operation; an empty list for nobody.",
  of: [],
  read: (given, at) =>
    now(at, idAt(given, "id")).pipe(
      service.as(Schema.Struct({ read: Restriction, update: Restriction })),
      Effect.map((found) => {
        const lists = (
          [
            [found.read, "can view"],
            [found.update, "can edit"],
          ] as const
        ).flatMap(([entry, can]) => [
          everyoneOn(entry?.restrictions?.user, ({ displayName }) => {
            const name = known(displayName);
            return name === undefined ? undefined : `${name} ${can}`;
          }),
          everyoneOn(entry?.restrictions?.group, ({ name }) => {
            const group = known(name);
            return group === undefined
              ? undefined
              : `the group ${group} ${can}`;
          }),
        ]);
        return lists.some((list) => list === undefined)
          ? undefined
          : lists.flatMap((list) => list ?? []);
      })
    ),
});
const before = whatItIs((at, given) => now(at, idAt(given, "id")));

const names = { ...titled(readAny()), kind, listed: listedNow };
const itsList = (call: LineOf<"listed">) =>
  call.names("listed").length === 0
    ? "nobody"
    : wholeList(call.names("listed"));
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
  const said = list?.map((each) =>
    hasOnly(each, [id, "type"]) &&
    [undefined, known_].includes(textAt(each, "type"))
      ? whom(call, type, textAt(each, id))
      : undefined
  );
  const words = said === undefined ? undefined : all(said);
  return words === undefined
    ? undefined
    : words.join(", ") || (type === "user" ? "no people" : "no groups");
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

const why =
  "Somebody sees or edits it who could not, or no longer does who could.";
const without = { expand: ONLY_THE_ANSWER };
const aRight = only("operationKey", "read", "update");
const BY_ID = "name them by accountId";
const OLD_IDS = { key: BY_ID, username: BY_ID };

const ofSomebody = (does: "Give" | "Take", field: "accountId" | "groupId") =>
  ({
    asks: asks({
      names: { ...names, groups: groupNames(["groupId"]) },
      said: [field, "id", "operationKey"],
      says: (call) => {
        const who =
          whom(
            call,
            field === "groupId" ? "group" : "user",
            call.text(field)
          ) ?? "";
        const right = `the right to ${may(call.text("operationKey")) ?? ""} ${the(SMART_LINK, call)}`;
        return `${does === "Give" ? `Give ${who} ${right}` : `Take from ${who} ${right}`}. On its lists now: ${itsList(call)}`;
      },
    }),
    before,
    mark: "sends",
    refusedFor: firstOf(isSmartLink, lacks(field, "has to say who"), aRight),
    why,
  }) as const;

const ofLists = (says: string) =>
  ({
    asks: asks({
      also: { body: restrictions },
      names: {
        ...names,
        groups: groupNames([
          "body.restrictions.group.id",
          "body.restrictions.group.results.id",
        ]),
      },
      said: ["id"],
      says: (call) => `${says} ${the(SMART_LINK, call)} (now ${itsList(call)})`,
    }),
    before,
    mark: "sends",
    refusedFor: firstOf(isSmartLink, lacks("body", "has to be the lists")),
    why,
    without,
  }) as const;

export const smartLinks: ConfluenceMarks = {
  "api-v1::add-group-to-content-restriction-by-group-id": ofSomebody(
    "Give",
    "groupId"
  ),
  "api-v1::add-restrictions": ofLists("Add to who opens"),
  "api-v1::add-user-to-content-restriction": {
    ...ofSomebody("Give", "accountId"),
    without: OLD_IDS,
  },
  "api-v1::delete-restrictions": {
    asks: asks({
      names,
      said: ["id"],
      says: (call) =>
        `Take EVERYONE off the lists of ${the(SMART_LINK, call)}, so whoever sees its place sees it: ${itsList(call)}`,
    }),
    before,
    mark: "sends",
    refusedFor: isSmartLink,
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
  "api-v1::update-restrictions": ofLists(
    "Set, keeping lists not named, who opens"
  ),
};
