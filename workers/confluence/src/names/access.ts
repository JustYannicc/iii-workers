// Who may see or change something now, and how confidential it is.
import { listAt, namesGiven, one, several, textAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Predicate, Schema } from "effect";

import { ANYONE, BY_ID, toldApart } from "../apart.ts";
import { orElse, partOf } from "../before.ts";
import { isAnyone } from "../lists.ts";
import { service } from "../service.ts";
import {
  all,
  groupName,
  idAt,
  known,
  maybe,
  oneOf,
  personName,
  whoItIs,
  text,
} from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";
import { PLACES, read as readThing } from "./things.ts";
import type { Kind } from "./things.ts";

const groupAt = (whom: Schema.Json | undefined, type: string, id: string) =>
  textAt(whom, type)?.toLowerCase() === "group" ? [textAt(whom, id) ?? ""] : [];

/** A list as Atlassian's old restrictions take one: itself, or under `results` and nothing beside. */
export const listOrResults = (value: Schema.Json | undefined) => {
  if (Array.isArray(value)) {
    return listAt({ value }, "value");
  }
  return Predicate.isObject(value) &&
    Object.keys(value).length === 1 &&
    Array.isArray(valueAt(value, "results"))
    ? listAt(value, "results")
    : undefined;
};
/** The groups of an old restriction's body, each by its id. */
const oldGroups = (given: Given) =>
  (listOrResults(given.body) ?? []).flatMap((entry) =>
    (listOrResults(valueAt(entry, "restrictions", "group")) ?? []).flatMap(
      (group) => textAt(group, "id") ?? []
    )
  );

/** The ids of the groups a call lets in or takes off, in its order, each time it names one. */
export const groupsIn = (given: Given): readonly string[] => [
  ...listAt(given, "body", "permissions").flatMap((permission) =>
    listAt(permission, "principals").flatMap((principal) =>
      groupAt(principal, "principalType", "principalId")
    )
  ),
  ...listAt(given, "body").flatMap((assignment) =>
    groupAt(valueAt(assignment, "principal"), "principalType", "principalId")
  ),
  ...groupAt(given, "principal-type", "principal-id"),
  ...groupAt(valueAt(given, "body", "subject"), "type", "identifier"),
  ...oldGroups(given),
  ...(textAt(given, "groupId") === undefined
    ? []
    : [textAt(given, "groupId") ?? ""]),
];

export const groupNames = (of: readonly string[]): Reads =>
  several({
    count: (given) => groupsIn(given).length,
    description:
      "The name of each group the call names by id, in the order of the call; left out when it names none.",
    of,
    read: (given, at) =>
      Effect.forEach(groupsIn(given), (id) => groupName(at, id)).pipe(
        Effect.map(all)
      ),
  });

const CAN = new Map([
  ["read", "can view"],
  ["update", "can edit"],
]);

const Permissions = Schema.Struct({
  _links: maybe(Schema.Struct({ next: text })),
  results: maybe(
    Schema.Array(
      Schema.Struct({
        operation: text,
        principal: maybe(
          Schema.Struct({ principalId: text, principalType: text })
        ),
      })
    )
  ),
});
/** The most entries of a list that are read; one with more is not changed. */
export const MOST_LISTED = 250;

type Entry = NonNullable<
  NonNullable<(typeof Permissions.Type)["results"]>[number]
>;
/** The entries of a thing's own list, those a filter meets; undefined when they are not all there. */
const entriesOf = (
  kind: Kind,
  given: Given,
  at: Site,
  filter: Readonly<Record<string, string | undefined>> = {}
) =>
  at
    .send({
      method: "GET",
      params: { id: idAt(given, "id"), place: PLACES[kind] },
      path: `${at.v2}/{place}/{id}/permissions`,
      query: { limit: MOST_LISTED, ...filter },
    })
    .pipe(
      service.as(Permissions),
      Effect.map(({ _links, results }): readonly Entry[] | undefined =>
        known(_links?.next) === undefined ? known(results) : undefined
      )
    );
/** Whether a principal is one person, and not a group or everybody of a kind. */
const isUser = (type: string | null | undefined) =>
  type?.toLowerCase() === "user";
/**
 * What entries of a list say, in words, each person told apart from the others in them and from those
 * in the call; undefined when Confluence leaves a part out.
 */
const inWords = (
  at: Site,
  entries: readonly Entry[] | undefined,
  inCall: readonly string[] = []
) =>
  Effect.gen(function* saysEntries() {
    if (entries === undefined) {
      return;
    }
    const found = yield* Effect.all(
      entries.map(({ operation, principal }) =>
        whoItIs(at, principal?.principalType, principal?.principalId).pipe(
          Effect.map((name) => ({
            can: CAN.get(operation ?? ""),
            id: known(principal?.principalId) ?? "",
            isPerson:
              isUser(principal?.principalType) &&
              !isAnyone(principal?.principalId),
            name,
          }))
        )
      )
    );
    const others = yield* Effect.all(
      inCall.map((id) =>
        personName(at, id).pipe(Effect.map((name) => ({ id, name })))
      )
    );
    const people = [...found.filter(({ isPerson }) => isPerson), ...others];
    const called = toldApart(
      people.flatMap(({ id, name }) =>
        name === undefined ? [] : [{ id, name }]
      )
    );
    return all(
      found.map(({ can, id, isPerson, name }) =>
        name === undefined || can === undefined
          ? undefined
          : `${isPerson ? called({ id, name }) : name} ${can}`
      )
    );
  });

/** What an entry of such a list says, and where an agent reads it: the list itself has only ids. */
const entriesFrom = (kind: Kind) =>
  `Each is there once, as in: Ada Example can edit; the group editors can view. Who and which right from confluence::api::get-${kind}-permissions, which answers ids; a person's name (displayName) from confluence::api-v1::get-user, a group's from confluence::api-v1::get-group-by-group-id. ${BY_ID}`;

/**
 * Who stands on a thing's own list now. A call that takes entries off by a filter gets only those
 * its filter meets, which are the ones it takes off.
 */
export const listedNow = (kind: Kind): Reads =>
  several({
    description: `Who is on its own list now, of those the call replaces or takes off; an empty list for nobody. With principal-id only the entry of whoever it names, who then shares their name with nobody. ${entriesFrom(kind)}`,
    of: [],
    read: (given, at) =>
      entriesOf(kind, given, at, {
        operation: textAt(given, "operation"),
        "principal-id": textAt(given, "principal-id"),
        "principal-type": textAt(given, "principal-type"),
      }).pipe(Effect.flatMap((entries) => inWords(at, entries))),
  });

const principals = (given: Given) =>
  listAt(given, "body", "permissions").flatMap((permission) =>
    listAt(permission, "principals")
  );

/** The account ids of everyone a call puts on a list. */
export const peopleOn = (given: Given) =>
  principals(given).flatMap((each) => {
    const id = textAt(each, "principalId");
    return isUser(textAt(each, "principalType")) && !isAnyone(id)
      ? (id ?? [])
      : [];
  });

/** One person or group of a list, by kind and id. */
const keyOf = (type: string | null = "", id: string | null = "") =>
  `${type?.toLowerCase()} ${id}`;
/** The same of one a call names. */
const keyIn = (each: Schema.Json) =>
  keyOf(textAt(each, "principalType"), textAt(each, "principalId"));
/** Who falls off a list that a call replaces: whoever is on it now and not in the call. */
export const fallsOff = (kind: Kind): Reads =>
  several({
    description: `Who falls off the list by this, being on it now and not in the call; [] for nobody. ${entriesFrom(kind)}`,
    of: [],
    read: (given, at) =>
      entriesOf(kind, given, at).pipe(
        Effect.flatMap((entries) => {
          const stays = new Set(principals(given).map(keyIn));
          return inWords(
            at,
            entries?.filter(
              (entry) =>
                !stays.has(
                  keyOf(
                    entry.principal?.principalType,
                    entry.principal?.principalId
                  )
                )
            ),
            peopleOn(given)
          );
        })
      ),
  });

/** What a call has to carry, in these words, when it leaves nobody on a list. */
export const OPENS = "may open it to the space";
/** The same when those who stay may only view. What Confluence makes of that, Atlassian does not say. */
export const NO_EDITOR = "nobody left who may edit by name";
/** What a call has to carry, in these words, when the one it gives a right is the first on a list. */
export const SHUTS = "shuts out everyone else";
/** Words a call has to carry when `holds` says so of what is there; undefined when that cannot be told. */
export const fixedWords = (
  words: string,
  when: string,
  holds: (
    given: Given,
    at: Site
  ) => Effect.Effect<boolean | undefined, Fails, Needs>
): Reads =>
  several<Site, Fails, Needs>({
    description: `["${words}"], in these words, when ${when}; else [].`,
    of: [],
    read: (given, at) =>
      holds(given, at).pipe(
        Effect.map((is) => {
          const said = is === true ? [words] : [];
          return is === undefined ? undefined : said;
        })
      ),
  });
/** Whether a call leaves nobody on a list: `ends` says so. */
export const opening = (
  ends: Parameters<typeof fixedWords>[2],
  when: (given: Given) => boolean = () => true
): Reads => ({
  ...fixedWords(OPENS, "the call leaves nobody on the list", ends),
  needs: (given) => (when(given) ? undefined : 0),
});

const edits = ({ operation }: Entry) => operation === "update";
/** What those who stay of a list leave of it, in the words a call has to carry. */
const leftBy = (entries: readonly Entry[], stay: readonly Entry[]) => {
  if (stay.length === 0) {
    return [OPENS];
  }
  return entries.some(edits) && !stay.some(edits) ? [NO_EDITOR] : [];
};
/** What taking off those a filter meets leaves: nobody at all, or nobody who may edit. */
export const opensByTaking = (kind: Kind): Reads =>
  several({
    description: `["${OPENS}"], in these words, when the call leaves nobody on the list; ["${NO_EDITOR}"] when it takes the last who may edit and others stay; else [].`,
    of: [],
    read: (given, at) => {
      const [id, type, operation] = [
        "principal-id",
        "principal-type",
        "operation",
      ].map((field) => textAt(given, field));
      const goes = (entry: Entry) =>
        id === undefined ||
        (keyOf(type, id) ===
          keyOf(entry.principal?.principalType, entry.principal?.principalId) &&
          (operation === undefined || operation === entry.operation));
      return entriesOf(kind, given, at).pipe(
        Effect.map((entries) =>
          entries === undefined
            ? undefined
            : leftBy(
                entries,
                entries.filter((entry) => !goes(entry))
              )
        )
      );
    },
  });

/** The one right in a list of somebody's; undefined when that cannot be told. */
const rightOf = (results: (typeof Permissions.Type)["results"]) => {
  const [first, ...more] = results ?? [];
  if (first === undefined) {
    return results === undefined || results === null ? undefined : "nothing";
  }
  return more.length === 0 ? CAN.get(first.operation ?? "") : undefined;
};

/** What everyone a call adds may do already, one by one: some lose the right to edit by it. */
export const hadBefore = (kind: Kind): Reads =>
  several({
    count: (given) => principals(given).length,
    description:
      "What each person or group the call names is on its list for now, in the order of the call: can view, can edit, or nothing.",
    of: [],
    read: (given, at) =>
      Effect.forEach(principals(given), (principal) =>
        at
          .send({
            method: "GET",
            params: { id: idAt(given, "id"), place: PLACES[kind] },
            path: `${at.v2}/{place}/{id}/permissions`,
            query: {
              "principal-id": textAt(principal, "principalId"),
              "principal-type": textAt(principal, "principalType"),
            },
          })
          .pipe(
            service.as(Permissions),
            Effect.map(({ results }) => rightOf(results))
          )
      ).pipe(Effect.map(all)),
  });

/** Each person or group a call names, in its order: what it gives them, and what it says they had. */
export const changesOf = (given: Given) => {
  const had = namesGiven(given, "had");
  return listAt(given, "body", "permissions")
    .flatMap((permission) =>
      listAt(permission, "principals").map((principal) => ({
        gets: textAt(permission, "operation"),
        id: textAt(principal, "principalId"),
        isPerson: isUser(textAt(principal, "principalType")),
      }))
    )
    .map((each, at) => ({ ...each, had: had[at] }));
};
type Change = ReturnType<typeof changesOf>[number];
/** Whether somebody's own entry for editing goes: they had one, and get one for viewing. */
export const losesByName = ({ gets, had }: Change) =>
  gets === "read" && had === "can edit";
/** Whether the call lets others edit: a group or everybody, or with `orPeople` anybody. */
export const letsOthersEdit = (given: Given, orPeople: boolean) =>
  changesOf(given).some(
    ({ gets, id, isPerson }) =>
      gets === "update" && (orPeople || !isPerson || isAnyone(id))
  );
/** Those on a list who can edit and whom a call that adds to it does not name. */
const otherEditors = (given: Given, entries: readonly Entry[]) => {
  const inCall = new Set(principals(given).map(keyIn));
  return entries.filter(
    (entry) =>
      edits(entry) &&
      !inCall.has(
        keyOf(entry.principal?.principalType, entry.principal?.principalId)
      )
  );
};
/** Through whom somebody added for viewing may edit all the same: who is on the list for many. */
export const editorsLeft = (kind: Kind): Reads => ({
  ...several<Site, Fails, Needs>({
    description: `When a person who can edit is added for viewing: every group on the list that can edit, and ${ANYONE} if that can, since they may edit through it all the same; without those the call names itself; each as in: the group editors. [] for none. From confluence::api::get-${kind}-permissions.`,
    of: [],
    read: (given, at) =>
      entriesOf(kind, given, at).pipe(
        Effect.flatMap((entries) =>
          inWords(
            at,
            entries &&
              otherEditors(given, entries).filter(
                ({ principal }) =>
                  !isUser(principal?.principalType) ||
                  isAnyone(principal?.principalId)
              )
          )
        ),
        Effect.map((entries) =>
          entries?.map((entry) => entry.replace(/ can edit$/u, ""))
        )
      ),
  }),
  needs: (given) =>
    changesOf(given).some((each) => each.isPerson && losesByName(each))
      ? undefined
      : 0,
});
/** Whether adding for viewing takes the last who can edit off a list. */
export const lastEditorGoes = (kind: Kind): Reads => ({
  ...fixedWords(
    NO_EDITOR,
    "somebody who can edit is added for viewing and nobody else on the list can edit then",
    (given, at) =>
      entriesOf(kind, given, at).pipe(
        Effect.map((entries) =>
          entries === undefined
            ? undefined
            : !letsOthersEdit(given, true) &&
              otherEditors(given, entries).length === 0
        )
      )
  ),
  needs: (given) => (changesOf(given).some(losesByName) ? undefined : 0),
});

/** Whom a thing is open to now, as Confluence calls it. */
export const stateNow = (kind: Kind): Reads =>
  one({
    description: `Its state now: OPEN, EDIT_RESTRICTED or VIEW_RESTRICTED, from confluence::api::get-${kind}-restriction-state.`,
    of: [],
    read: (given, at) =>
      partOf(kind, "restriction-state")(at, given).pipe(
        service.as(Schema.Struct({ state: text })),
        Effect.map(({ state }) => known(state))
      ),
  });

const Level = Schema.NullOr(Schema.Struct({ name: text }));
/** What a classification level reads where none is set. */
const NO_LEVEL = "none";
const levelOf = (level: typeof Level.Type) =>
  level === null ? NO_LEVEL : known(level.name);

export const levelNow = (kind: Kind): Reads =>
  one({
    description: `Its classification level now, by name, from confluence::api::get-${kind}-classification-level; "${NO_LEVEL}" for none.`,
    of: [],
    read: (given, at) =>
      orElse(
        at
          .send({
            method: "GET",
            params: { id: idAt(given, "id"), place: PLACES[kind] },
            path: `${at.v2}/{place}/{id}/classification-level`,
            // Only pages and posts have a draft of their own to ask for.
            query:
              kind === "page" || kind === "blog-post"
                ? { status: textAt(given, "body", "status") }
                : {},
          })
          .pipe(service.as(Level), Effect.map(levelOf)),
        NO_LEVEL
      ),
  });

const spaceLevel = (at: Site, space: string) =>
  orElse(
    at
      .send({
        method: "GET",
        params: { space },
        path: `${at.v2}/spaces/{space}/classification-level/default`,
      })
      .pipe(service.as(Level), Effect.map(levelOf)),
    NO_LEVEL
  );
const ITS_DEFAULT = `The classification level the space gives what has none of its own, by name; "${NO_LEVEL}" for none.`;

/** The level of the space a call names itself. */
export const spaceLevelNow: Reads = one({
  description: ITS_DEFAULT,
  of: [],
  read: (given, at) => spaceLevel(at, idAt(given, "id")),
});

/** The level a thing falls back to: its space's. */
export const levelOfItsSpace = (kind: Kind): Reads =>
  one({
    description: ITS_DEFAULT,
    of: [],
    read: (given, at) =>
      readThing(kind)(at, given).pipe(
        Effect.flatMap((thing) => {
          const space = known(thing?.spaceId);
          return space === undefined
            ? Effect.succeed(undefined)
            : spaceLevel(at, space);
        })
      ),
  });

/** What the level a call chooses by id is called. */
export const levelChosen: Reads = oneOf(
  "The name of the classification level it gets, from confluence::api::get-classification-levels.",
  "body.id",
  (at, id) =>
    at.send({ method: "GET", path: `${at.v2}/classification-levels` }).pipe(
      service.as(Schema.Array(Schema.Struct({ id: text, name: text }))),
      Effect.map((levels) =>
        known(levels.find((level) => level.id === id)?.name)
      )
    )
);
