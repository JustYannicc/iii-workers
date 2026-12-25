// Who is on a smart link's own lists now, and what a change of them leaves. Atlassian's old
// restrictions keep four lists: people and groups, for viewing and for editing.
import { one, several, textAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { ANYONE, BY_ID, GROUP, toldApart } from "../apart.ts";
import { isAnyone } from "../lists.ts";
import { service } from "../service.ts";
import { SHUTS, fixedWords, listOrResults, opening } from "./access.ts";
import { idAt, known, maybe, personName, text } from "./reads.ts";
import type { Fails, Needs, Site } from "./reads.ts";
import { placeOf } from "./things.ts";

export const SMART_LINK = "smart link";
export const kind = one<Site, Fails, Needs>({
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
      Schema.Array(
        Schema.Struct({
          accountId: text,
          displayName: text,
          id: text,
          name: text,
        })
      )
    ),
  })
);
const Restriction = maybe(
  Schema.Struct({
    restrictions: maybe(Schema.Struct({ group: Listed, user: Listed })),
  })
);
/** One list; undefined when Confluence leaves it out, or it may go on: it says so by its limit. */
const inFull = (list: typeof Listed.Type | undefined) => {
  const found = known(list?.results);
  const limit = known(list?.limit);
  return found === undefined || limit === undefined || found.length >= limit
    ? undefined
    : found;
};
export const listsNow = (at: Site, id: string) =>
  at.send({
    method: "GET",
    params: { id },
    path: `${at.v1}/content/{id}/restriction/byOperation`,
    query: {
      expand: "restrictions.user,restrictions.group",
    },
  });

/** Each right, and how an entry says it. */
export const RIGHTS = [
  ["read", "can view"],
  ["update", "can edit"],
] as const;
const TYPES = ["user", "group"] as const;
/** Somebody on one of its lists: which list, who by id, and their name. */
interface OnIt {
  readonly id: string;
  readonly name: string;
  readonly right: string;
  readonly type: (typeof TYPES)[number];
}
/** Everyone on its lists now; undefined when Confluence leaves out a list, an id or a name. */
const everyoneNow = (at: Site, given: Given) =>
  listsNow(at, idAt(given, "id")).pipe(
    service.as(Schema.Struct({ read: Restriction, update: Restriction })),
    Effect.map((found): readonly OnIt[] | undefined => {
      const entries: OnIt[] = [];
      for (const [right] of RIGHTS) {
        for (const type of TYPES) {
          const list = inFull(found[right]?.restrictions?.[type]);
          if (list === undefined) {
            return undefined;
          }
          for (const each of list) {
            const id = known(type === "user" ? each.accountId : each.id);
            const its = known(type === "user" ? each.displayName : each.name);
            const name = type === "user" && isAnyone(id) ? ANYONE : its;
            if (id === undefined || name === undefined) {
              return undefined;
            }
            entries.push({ id, name, right, type });
          }
        }
      }
      return entries;
    })
  );

/** The ids a call puts on one list; undefined when it does not name that list, which then stays. */
const putOn = (given: Given, right: string, type: OnIt["type"]) => {
  const entry = listOrResults(given.body)?.find(
    (each) => textAt(each, "operation") === right
  );
  return listOrResults(valueAt(entry, "restrictions", type))?.map(
    (each) => textAt(each, type === "user" ? "accountId" : "id") ?? ""
  );
};
/** Everyone a call puts on a list, by account id. */
const peoplePutOn = (given: Given) =>
  RIGHTS.flatMap(([right]) => putOn(given, right, "user") ?? []).filter(
    (id) => !isAnyone(id)
  );
/** What some of its entries say, each person told apart from all others on it and in the call. */
const inWords = (
  at: Site,
  given: Given,
  entries: readonly OnIt[] | undefined,
  which: (entry: OnIt) => boolean = () => true
) =>
  Effect.gen(function* saysEntries() {
    if (entries === undefined) {
      return;
    }
    const people = entries.filter(
      ({ id, type }) => type === "user" && !isAnyone(id)
    );
    const there = new Set(people.map(({ id }) => id));
    const others = yield* Effect.forEach(
      peoplePutOn(given).filter((id) => !there.has(id)),
      (id) => personName(at, id).pipe(Effect.map((name) => ({ id, name })))
    );
    const called = toldApart([
      ...people,
      ...others.flatMap(({ id, name }) =>
        name === undefined ? [] : [{ id, name }]
      ),
    ]);
    const can = new Map<string, string>(RIGHTS);
    const who = (entry: OnIt) => {
      if (entry.type === "group") {
        return `${GROUP}${entry.name}`;
      }
      return isAnyone(entry.id) ? entry.name : called(entry);
    };
    return entries.flatMap((entry) =>
      which(entry) ? [`${who(entry)} ${can.get(entry.right) ?? ""}`] : []
    );
  });

export const listedNow = several<Site, Fails, Needs>({
  description: `Who is on its lists now, each as in: Ada Example can view; the group editors can edit. From confluence::api-v1::get-restrictions-by-operation; an empty list for nobody. ${BY_ID}`,
  of: [],
  read: (given, at) =>
    everyoneNow(at, given).pipe(
      Effect.flatMap((entries) => inWords(at, given, entries))
    ),
});

/** The rights for which a call names somebody. */
export const rightsGiven = (given: Given) =>
  RIGHTS.flatMap(([right]) =>
    TYPES.some((type) => (putOn(given, right, type) ?? []).length > 0)
      ? [right]
      : []
  );
/** Whether a call that replaces lists leaves this entry on. */
const stays = (given: Given, { id, right, type }: OnIt) =>
  putOn(given, right, type)?.includes(id) ?? true;

/** Who falls off the lists a call replaces. */
export const fallsOffLists = several<Site, Fails, Needs>({
  description: `Who falls off a list the call replaces, being on it now and not in the call, each as in: Ada Example can view. [] for nobody. In the same words as in names.listed.`,
  of: [],
  read: (given, at) =>
    everyoneNow(at, given).pipe(
      Effect.flatMap((entries) =>
        inWords(at, given, entries, (entry) => !stays(given, entry))
      )
    ),
});
/** Whether a call that replaces lists leaves nobody with a right it names. */
const leavesNobody = (given: Given, entries: readonly OnIt[]) => {
  const some = new Set<string>(rightsGiven(given));
  return RIGHTS.some(
    ([right]) =>
      TYPES.some((type) => putOn(given, right, type) !== undefined) &&
      !some.has(right) &&
      !entries.some((entry) => entry.right === right && stays(given, entry))
  );
};
/** The same of the lists as they are: a right that nobody has by a list is open again. */
export const opensByReplacing = opening((given, at) =>
  everyoneNow(at, given).pipe(
    Effect.map((entries) =>
      entries === undefined ? undefined : leavesNobody(given, entries)
    )
  )
);
/** Whether the one a call gives a right is the first on its list, which closes it to all others. */
export const shutsByGiving = fixedWords(
  SHUTS,
  "nobody has that right by a list yet, so that whoever has it by its place loses it",
  (given, at) =>
    everyoneNow(at, given).pipe(
      Effect.map((entries) =>
        entries === undefined
          ? undefined
          : !entries.some(
              ({ right }) => right === textAt(given, "operationKey")
            )
      )
    )
);
/** Whether taking one off a list leaves nobody with that right, which opens it again. */
export const opensByTakingOne = opening((given, at) =>
  everyoneNow(at, given).pipe(
    Effect.map((entries) =>
      entries === undefined
        ? undefined
        : !entries.some(
            ({ id, right }) =>
              right === textAt(given, "operationKey") &&
              id !== textAt(given, "accountId") &&
              id !== textAt(given, "groupId")
          )
    )
  )
);
