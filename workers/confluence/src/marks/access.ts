// Who can see or edit one thing, and how confidential it is. Wider and narrower both ask: somebody
// gains or loses it either way. What a page or a folder hides, it hides for everything under it.
// https://support.atlassian.com/confluence-cloud/docs/add-or-remove-page-restrictions/
import {
  listAt,
  namesGiven,
  textAt,
  valueAt,
  whole,
  wholeId,
  wholeList,
} from "atlassian";
import type { Given, LineOf } from "atlassian";
import { Effect } from "effect";

import { GROUP, needlessId } from "../apart.ts";
import { partOf, whatItIs } from "../before.ts";
import { InputRefused } from "../contracts/shared.ts";
import { firstOf, lacks, only, saidApart, saidName } from "../lacks.ts";
import type { Check } from "../lacks.ts";
import { everyoneIn } from "../lists.ts";
import {
  MOST_LISTED,
  NO_EDITOR,
  OPENS,
  changesOf,
  editorsLeft,
  fallsOff,
  groupNames,
  hadBefore,
  levelChosen,
  levelNow,
  levelOfItsSpace,
  listedNow,
  lastEditorGoes,
  letsOthersEdit,
  losesByName,
  opening,
  opensByTaking,
  peopleOn,
  stateNow,
} from "../names/access.ts";
import { asks } from "../names/reads.ts";
import type { Site } from "../names/reads.ts";
import { read, slideNames, titled } from "../names/things.ts";
import type { Kind } from "../names/things.ts";
import { BY_NAME, LOSES, permissions, whom } from "../shows.ts";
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
const andUnder = ({ counted }: Pick<LineOf<string>, "counted">) =>
  counted ? ", with all under it" : ", and all under it for viewing";
/** What a change of a list is for what stands under the thing: nothing when only editing changes. */
const andBelow = (kind: Kind, call: LineOf<"state">, isAboutViewing: boolean) =>
  hasUnder(kind) && (isAboutViewing || call.name("state") === CLOSED)
    ? andUnder(call)
    : "";
const letsView = (given: Given) =>
  listAt(given, "body", "permissions").some(
    (permission) => textAt(permission, "operation") === "read"
  );
/** A new list without anybody: Atlassian takes everyone off then. */
const isNobody = (given: Given) => {
  const list = valueAt(given, "body", "permissions");
  return Array.isArray(list) && list.length === 0;
};
/** Whether a list that replaces another has nobody who may edit, though the old one had. */
const losesEditors = (call: LineOf<"had" | "loses">) =>
  !isNobody(call.given) &&
  listAt(call.given, "body", "permissions").every(
    (permission) => textAt(permission, "operation") !== "update"
  ) &&
  [...call.names("had"), ...call.names("loses")].some((entry) =>
    entry.endsWith("can edit")
  );
/** Below this, a line has no room for what else may let somebody edit: "by name" says that it may. */
const ROOM_FOR_MORE = 30;
/**
 * By what somebody may edit all the same who loses their own entry for it; undefined when nothing
 * but that entry let them: the list decides who edits, and nobody else on it can who stands for
 * many. A group's people can have an entry of their own, so for a group anybody else counts.
 */
const editsStillBy = (call: LineOf<string>, isGroup: boolean) => {
  if (call.name("state") === "OPEN") {
    return "while it is open";
  }
  const left = isGroup ? [] : call.names("keeps");
  if (left.length > 0) {
    return `by ${wholeList(left)}`;
  }
  return isGroup || letsOthersEdit(call.given, false)
    ? "by another entry"
    : undefined;
};
/** What an entry lets somebody do, in the words `names.had` has for it. */
const rightSaid = (had: string) =>
  /^can (?:edit|view)$/u.test(had) ? had : whole(had);
/**
 * What somebody of the call may do now, beside their name. Whoever may edit and gets the right to
 * view loses their own entry for editing, which is all that is sure where something else may let
 * them, or the people of a group. `leavesNobody` tells whether anybody on the list can edit then.
 */
const hadIt =
  (leavesNobody: (call: LineOf<string>) => boolean) =>
  (call: LineOf<string>, at: number, gets: string, isGroup: boolean) => {
    const had = call.names("had")[at] ?? "";
    if (gets !== "view" || had !== "can edit") {
      return ` (now ${had === "nothing" ? "not on it" : rightSaid(had)})`;
    }
    // While it is open nobody needs an entry to edit it, whoever is left on the list.
    const isOpen = call.name("state") === "OPEN";
    const still =
      leavesNobody(call) && !isOpen ? undefined : editsStillBy(call, isGroup);
    if (still === undefined) {
      return ` (${LOSES})`;
    }
    return ` (${LOSES}${BY_NAME}${call.most < ROOM_FOR_MORE ? "" : `, may keep it ${still}`})`;
  };
/** The same where a call adds to a list: it has the words when the last who can edit goes. */
const addedTo = hadIt((call) => call.names("opens").includes(NO_EDITOR));
/** Refuses a call that takes the right to edit from somebody and leaves out who has it then. */
const saysWhoEdits: Check = (given) => {
  const losing = changesOf(given).filter(losesByName);
  const through = losing.some(({ isPerson }) => isPerson)
    ? saidName("keeps", "through whom they may edit all the same")(given)
    : undefined;
  return losing.length === 0
    ? undefined
    : (through ??
        saidName(
          "opens",
          "whether that leaves nobody who may edit by name"
        )(given));
};
/** Who gets no more on a list than they have: only they may stand there by an account id alone. */
const getsNoMore = (given: Given, id: string) =>
  changesOf(given).every(
    (each) =>
      each.id !== id ||
      each.had === "can edit" ||
      (each.had === "can view" && each.gets === "read")
  );
/** The whole list as Confluence answers it, to put back; one that goes on stops the change. */
const permissionsNow = (kind: Kind) => (given: Given, at: Site) =>
  whatItIs(partOf(kind, "permissions", { limit: MOST_LISTED }))(given, at).pipe(
    Effect.flatMap((list) => {
      if (!Array.isArray(valueAt(list, "results"))) {
        return Effect.fail(
          new InputRefused({
            reason:
              "Confluence did not say who is on its list, so nothing was changed.",
          })
        );
      }
      return textAt(list, "_links", "next") === undefined
        ? Effect.succeed(list)
        : Effect.fail(
            new InputRefused({
              reason: `Its list has more than ${MOST_LISTED} entries, too many to hand back, so nothing was changed.`,
            })
          );
    })
  );
/** Whom it is open to, and the list beside it, which may go when it opens. */
const stateAndList = (kind: Kind) => (given: Given, at: Site) =>
  Effect.gen(function* readStateAndList() {
    const state = yield* whatItIs(partOf(kind, "restriction-state"))(given, at);
    const list = yield* permissionsNow(kind)(given, at);
    return { permissions: list, state };
  });

const FILTER = ["operation", "principal-id", "principal-type"];
/** Confluence takes nobody, somebody, or somebody if they have one right; anything else it refuses. */
const wholeFilter = (given: Given) => {
  const [operation, id, type] = FILTER.map((field) => textAt(given, field));
  return (id === undefined) === (type === undefined) &&
    (operation === undefined || id !== undefined)
    ? undefined
    : "principal-type and principal-id go together, and operation only with them";
};

/** Of whoever the call names by id, only their own entry is there: nobody they share a name with. */
const byNameAlone: Check = (given) =>
  textAt(given, "principal-id") === undefined ||
  needlessId(namesGiven(given, "listed")) === undefined
    ? undefined
    : "names.listed: principal-id says who it is, so their entry has the name alone, as in Ada Example can edit";

/** Whom it is open to now, in a word. */
const now = (call: LineOf<"state">) =>
  ` (${BRIEFLY.get(call.name("state")) ?? whole(call.name("state"))} now)`;
/** What a call that leaves nobody on a list, or nobody who may edit, says beside, in the words it has to carry. */
export const opensIt = (
  call: LineOf<"opens">,
  empty = ", left empty, which"
) => {
  const words = call.names("opens");
  return words.length === 0
    ? ""
    : `${words.includes(OPENS) ? empty : ","} ${wholeList(words)}`;
};
/** Refuses a call that leaves nobody on a list, as `empties` tells, without the words for it. */
export const opensSaid =
  (empties: (given: Given) => boolean): Check =>
  (given) => {
    const said = namesGiven(given, "opens");
    return empties(given) && said[0] !== OPENS
      ? `names.opens has to be ["${OPENS}"]: it leaves nobody on the list`
      : undefined;
  };

/** How a line says a right that Atlassian calls so. */
const rightIn = (operation: string) => (operation === "read" ? "view" : "edit");
/**
 * What the one a call takes off a list can do now, by the entry it carries for them; undefined where
 * that names another, or another right than the call. Nobody has more than one entry on such a list,
 * so whoever loses it is off the list.
 */
const theirRight = (
  call: Pick<LineOf<"groups" | "listed">, "names" | "person" | "text">
) => {
  const name =
    call.text("principal-type").toLowerCase() === "group"
      ? `${GROUP}${call.names("groups")[0] ?? ""}`
      : call.person(call.text("principal-id"));
  const [entry, ...more] = call.names("listed");
  const withId = `${name} (id ${wholeId(call.text("principal-id"))})`;
  const right = ["view", "edit"].find((each) =>
    [name, withId].some((who) => entry === `${who} can ${each}`)
  );
  const asked = call.text("operation");
  return more.length === 0 && (asked === "" || rightIn(asked) === right)
    ? right
    : undefined;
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
          "body.permissions": permissions(addedTo),
        },
        names: {
          ...names,
          groups,
          had: hadBefore(kind),
          keeps: editorsLeft(kind),
          opens: lastEditorGoes(kind),
        },
        givesNothing: getsNoMore,
        said: ["id"],
        says: (call) =>
          `Change who opens ${the(what, call)}${andBelow(kind, call, letsView(call.given))}${now(call)}${opensIt(call)}`,
      }),
      before: permissionsNow(kind),
      mark: "sends",
      refusedFor: firstOf(
        lacks("body.permissions", "has to say who"),
        saysWhoEdits
      ),
      why,
      without: LOCKED_OUT,
    },
    [`api::delete-${kind}-permissions`]: {
      asks: asks({
        names: {
          ...names,
          groups: groupNames(["principal-id"]),
          listed: listedNow(kind),
          opens: opensByTaking(kind),
        },
        people: [],
        givesNothing: () => true,
        said: ["id", ...FILTER],
        tooMuch: (given) =>
          `${textAt(given, "principal-id") === undefined ? "take them off one at a time by principal-id, or give [] as" : "leave out account and site where they are the default, or give the others as"} the whole new list with confluence::api::set-${kind}-permissions`,
        says: (call) => {
          const id = call.text("principal-id");
          const list = (isAboutViewing: boolean) =>
            `off the list of ${the(what, call)}${andBelow(kind, call, isAboutViewing)}${now(call)}`;
          const listed = `: ${everyoneIn(call.names("listed"), call)}`;
          if (id === "") {
            return `Take EVERYONE ${list(true)}${opensIt(call)}${listed}`;
          }
          const who = whom(call, call.text("principal-type"), id) ?? "";
          const opens = opensIt(call, ", which");
          const right = theirRight(call);
          // Their name and right stand there once, so that it fits where names are long too.
          if (right !== undefined) {
            return `Take ${who}, who can ${right}, ${list(right === "view")}${opens}`;
          }
          const asked = call.text("operation");
          return `Take ${who} ${list(asked !== "update")}${asked === "" ? "" : `, if they can ${rightIn(asked)}`}${opens}${listed}`;
        },
      }),
      before: permissionsNow(kind),
      mark: "sends",
      refusedFor: firstOf(
        wholeFilter,
        saidName("listed", "who goes off it"),
        saidApart("listed"),
        byNameAlone,
        opensSaid((given) => textAt(given, "principal-id") === undefined),
        saidName("opens", "whether that leaves nobody on it")
      ),
      why,
      without: LOCKED_OUT,
    },
    [`api::set-${kind}-permissions`]: {
      asks: asks({
        counts: true,
        givesNothing: getsNoMore,
        tooMuch: `add and take off one at a time, by confluence::api::add-${kind}-permissions and delete-${kind}-permissions`,
        also: {
          "body.permissions": (value, call) =>
            isNobody(call.given)
              ? "nobody"
              : permissions(hadIt(losesEditors))(value, call),
        },
        names: {
          ...names,
          groups,
          had: hadBefore(kind),
          loses: fallsOff(kind),
          opens: opening(() => Effect.succeed(true), isNobody),
        },
        said: ["id"],
        says: (call) =>
          `Set the list of ${the(what, call)}${andBelow(kind, call, letsView(call.given) || [...call.names("had"), ...call.names("loses")].some((entry) => entry.endsWith("can view")))}${call.counted ? "" : now(call)}${opensIt(call)}${losesEditors(call) ? `, ${NO_EDITOR}` : ""}. OFF: ${everyoneIn(call.names("loses"), call, peopleOn(call.given))}. ON`,
      }),
      before: permissionsNow(kind),
      mark: "sends",
      refusedFor: firstOf(
        (given) =>
          Array.isArray(valueAt(given, "body", "permissions"))
            ? undefined
            : "body.permissions has to be the whole new list",
        saidName("loses", "who falls off the list"),
        // Whoever falls off is not in the call, so somebody there of that name is another person.
        saidApart("loses", (given) => namesGiven(given, "people")),
        opensSaid(isNobody)
      ),
      why,
      without: LOCKED_OUT,
    },
    [`api::set-${kind}-restriction-state`]: {
      asks: asks({
        counts: true,
        tooMuch:
          "leave out account and site where they are the default, or let a person change it in Confluence",
        names: { ...names, listed: listedNow(kind) },
        said: ["body.state", "id"],
        says: (call) => {
          const under = hasUnder(kind) ? ", with all under it," : "";
          const listed = call.names("listed");
          // Where the line counts, the call has the words for what it is now.
          const is = call.counted
            ? now(call)
            : `. It is ${stateSaid(call.name("state"), under)} now`;
          return `Make ${the(what, call)} ${stateSaid(call.text("body.state"), under)}${is}. ${listed.length} ${call.text("body.state") === "OPEN" ? "may lose their place on its list" : "on its list"}: ${everyoneIn(listed, call)}`;
        },
      }),
      before: stateAndList(kind),
      mark: "sends",
      refusedFor: firstOf(
        saidName("listed", "who is on its list"),
        saidApart("listed")
      ),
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
