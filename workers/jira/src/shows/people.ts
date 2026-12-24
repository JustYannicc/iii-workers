// Whom a call reaches, as the line a person reads says it: whom a filter or a dashboard is opened
// to, who gets a mail, who is in a role. A kind of recipient it does not know refuses the call.
import { listAt, shownId, textAt, textsAt, whole } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { after, eachOf, every, hasOnly, isRecord } from "./parts.ts";

/** Whom a share names by project id: a project alone. */
export const sharedProjectsAt =
  (...paths: readonly string[]) =>
  (given: Given): readonly string[] =>
    paths.flatMap((path) =>
      listAt(given, ...path.split(".")).flatMap(
        (share) => textAt(share, "project", "id") ?? []
      )
    );

const EVERYONE = new Map([
  ["authenticated", "EVERYONE who signs in"],
  ["global", "EVERYONE, signed in or not"],
  ["loggedin", "EVERYONE who signs in"],
]);

/** Whom a share of the kind `whose` is for, when it says `by` of them and nothing else. */
const only = (share: Schema.JsonObject, whose: string, by: string) => {
  const { [whose]: held } = share;
  return hasOnly(share, ["type", whose]) &&
    isRecord(held) &&
    hasOnly(held, [by])
    ? textAt(held, by)
    : undefined;
};

/** Whom one share is for; `project` is the call's name for the project it names. */
const sharedWith = (
  share: Schema.Json,
  call: LineOf<string>,
  project: string | undefined
) => {
  if (!isRecord(share)) {
    return;
  }
  const type = textAt(share, "type") ?? "";
  if (type === "group") {
    const group = only(share, "group", "name");
    return group === undefined ? undefined : `the group ${whole(group)}`;
  }
  if (type === "user") {
    const user = only(share, "user", "accountId");
    return user === undefined ? undefined : call.holder(user);
  }
  if (type === "project") {
    return only(share, "project", "id") === undefined || project === undefined
      ? undefined
      : `all in project ${whole(project)}`;
  }
  return hasOnly(share, ["type"]) ? EVERYONE.get(type) : undefined;
};

/** Whom a filter or a dashboard is opened to. `from` is how many projects the call names before. */
export const shares =
  (
    label: string | ((given: Given) => string),
    from: (given: Given) => number = () => 0
  ): Show =>
  (value, call) => {
    const list = Array.isArray(value) ? value : [];
    const before = (at: number) =>
      from(call.given) +
      sharedProjectsAt("shares")({ shares: list.slice(0, at) }).length;
    const said = eachOf(value, (share, at) =>
      sharedWith(share, call, call.names("projects")[before(at)])
    );
    const ahead = Predicate.isString(label) ? label : label(call.given);
    return after(`${ahead} `, said?.length === 0 ? "nobody" : said?.join(", "));
  };

const ROLES = ["assignee", "reporter", "voters", "watchers"] as const;

/** Whether a role of the issue gets the mail; nothing to say when the call leaves it out. */
const role = (value: Schema.JsonObject, name: (typeof ROLES)[number]) => {
  const { [name]: told } = value;
  if (told === undefined) {
    return "";
  }
  if (!Predicate.isBoolean(told)) {
    return;
  }
  return told ? `the ${name}` : `not the ${name}`;
};

/** Whom a mail about an issue goes to. */
export const recipients: Show = (value, { holder }) => {
  if (!isRecord(value) || !hasOnly(value, [...ROLES, "groups", "users"])) {
    return;
  }
  const named = (list: "groups" | "users", by: string) =>
    listAt(value, list).map((each) =>
      isRecord(each) && hasOnly(each, [by]) ? textAt(each, by) : undefined
    );
  const said = every([
    ...ROLES.map((name) => role(value, name)),
    ...named("users", "accountId").map((id) =>
      id === undefined ? undefined : holder(id)
    ),
    ...named("groups", "name").map((name) =>
      name === undefined ? undefined : `the group ${whole(name)}`
    ),
  ]);
  return after("to ", said?.filter((part) => part !== "").join(", "));
};

export const theGroup = (name: string) => `the group ${whole(name)}`;

/** People and groups of a role, by the two lists Jira takes. */
export const PEOPLE_OF_A_ROLE = "atlassian-user-role-actor";
export const GROUPS_OF_A_ROLE = "atlassian-group-role-actor";
export const actors = ({
  given,
  holder,
}: Pick<LineOf<string>, "given" | "holder">) => {
  const held = (kind: string) =>
    textsAt(given, "body", "categorisedActors", kind);
  const everyone = [
    ...held(PEOPLE_OF_A_ROLE).map(holder),
    ...held(GROUPS_OF_A_ROLE).map(theGroup),
  ];
  return everyone.length === 0 ? "nobody" : everyone.join(", ");
};

/** Those of `now`, everyone in a role by name and id, whom the call does not put in again. */
export const leaving = (given: Given, now: readonly string[]) => {
  const held = (kind: string) =>
    textsAt(given, "body", "categorisedActors", kind);
  const people = held(PEOPLE_OF_A_ROLE).map((id) => ` (id ${shownId(id)})`);
  const groups = new Set(
    held(GROUPS_OF_A_ROLE).map((name) => `the group ${name}`)
  );
  return now.filter((each) =>
    each.startsWith("the group ")
      ? !groups.has(each)
      : !people.some((person) => each.endsWith(person))
  );
};
