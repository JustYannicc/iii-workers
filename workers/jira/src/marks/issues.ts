// Issues: every change is mailed by the project's notification scheme, starts automation rules and
// fires webhooks. https://support.atlassian.com/jira-cloud-administration/docs/configure-notification-schemes/
import {
  listAt,
  one,
  quoted,
  several,
  textAt,
  textsAt,
  valueAt,
  whole,
  words,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Effect, Predicate, Schema } from "effect";

import { fieldsNow, issuesNow } from "../before.ts";
import { changesNothing, lacks } from "../lacks.ts";
import {
  oneByOne,
  orInSteps,
  unsaidValues,
  valuesDropped,
} from "../names/dropped.ts";
import {
  fieldNames,
  issueTitle,
  issueTitles,
  parentTitle,
  transitionsOf,
  subtasks,
  subtasksOfAll,
  titlesOf,
  transitionNames,
} from "../names/issues.ts";
import { projectName } from "../names/places.ts";
import { all, asks } from "../names/reads.ts";
import type { Fails, Needs, Site } from "../names/reads.ts";
import { service } from "../service.ts";
import {
  customFieldsAt,
  issueFields,
  issueUpdates,
  manyIssues,
} from "../shows/fields.ts";
import { recipients } from "../shows/people.ts";
import { moveOf, moves } from "../shows/things.ts";
import { API } from "../site.ts";
import type { JiraMarks } from "./refusing.ts";

/** An issue as a line names it: its key and its title. */
export const theIssue = ({
  most,
  name,
  text,
}: Pick<LineOf<"issue">, "most" | "name" | "text">) =>
  `${text("issueIdOrKey")} ${quoted(name("issue"), most)}`;

/** Several issues, each by key and title. */
export const theIssues = (
  keys: readonly string[],
  titles: readonly string[],
  most: number
) =>
  keys.map((key, at) => `${key} ${quoted(titles[at] ?? "", most)}`).join(", ");

const customOf = ({ names }: LineOf<string>) => names("fields");
const customIn = customFieldsAt("body.fields", "body.update");
const inFields = (given: Given) => customFieldsAt("body.fields")(given).length;

const changed = {
  "body.fields": issueFields(customOf),
  "body.update": issueUpdates(customOf, inFields),
};

/** Whether a call has Jira mail those who follow the issue: it does unless told not to. */
export const mailing = ({ given }: Pick<LineOf<string>, "given">) =>
  valueAt(given, "notifyUsers") === false
    ? "asking for no mail"
    : "mailing its followers";

/** What a new list leaves out of the one there is now, by the names the call carries for that. */
export const takingAway = ({
  names,
}: {
  readonly names: (key: "dropped") => readonly string[];
}) => {
  const dropped = names("dropped");
  return dropped.length === 0
    ? ""
    : `, TAKING AWAY ${dropped.map(whole).join(", ")}`;
};

/** How many kinds stand in a line whose texts are this short already; the others are counted. */
const STANDING = new Map([
  [12, 3],
  [10, 1],
]);
/** Whether a line has its texts at the shortest there is, and leaves out what it can do without. */
export const isShortest = (most: number) => STANDING.get(most) === 1;
/**
 * The same where formatting of a text can go: the text is named once, then each kind. A line that has
 * no room for all of them says it shorter, with the shortest names and how many more there are.
 */
export const takingFormatting = (
  field: "description" | "text",
  { most, names }: Pick<LineOf<"dropped">, "most" | "names">
) => {
  const begins = `${field}: `;
  const dropped = names("dropped");
  const values = dropped.filter((said) => !said.startsWith(begins));
  const kinds = dropped
    .filter((said) => said.startsWith(begins))
    .map((said) => said.slice(begins.length));
  const beside = takingAway({ names: () => values });
  const room = STANDING.get(most);
  if (kinds.length === 0) {
    return beside;
  }
  if (room === undefined) {
    return `${beside}, TAKING AWAY FROM THE ${field.toUpperCase()} ${kinds.join(", ")}`;
  }
  const standing = kinds
    .toSorted((kind, other) => kind.length - other.length)
    .slice(0, room);
  const more = kinds.length - standing.length;
  return `${beside}, LOSING ${standing.join(", ")}${more === 0 ? "" : ` AND ${more} MORE`}`;
};

/** What Jira does with an issue's time left where a call does not say: it moves by what was logged. */
export const timeLeft = (
  { given }: Pick<LineOf<string>, "given">,
  field = "adjustEstimate"
) => (valueAt(given, field) === undefined ? ", moving its time left" : "");

/** The same of many issues at once. */
const mailingMany = ({ given }: Pick<LineOf<string>, "given">) =>
  valueAt(given, "body", "sendBulkNotification") === false
    ? "without the mail about many changes"
    : "mailing those who follow them";
const MANY = "body.sendBulkNotification";
const SELECTED = "body.selectedIssueIdsOrKeys";

const projectKeys = (given: Given) => [
  ...new Set(
    listAt(given, "body", "issueUpdates").flatMap(
      (issue) => textAt(issue, "fields", "project", "key") ?? []
    )
  ),
];

const steps = (given: Given) => listAt(given, "body", "bulkTransitionInputs");
const moved = (given: Given) =>
  steps(given).flatMap((step) => textsAt(step, "selectedIssueIdsOrKeys"));

/** The subtasks many issues take along, by key. */
const andSubtasks = (keys: readonly string[]) =>
  keys.length === 0 ? "" : `, and their subtasks ${keys.join(", ")}`;

/** What a step's transition says of itself, the same for all of its issues; undefined when they differ. */
const saidOfAll = (at: Site, step: Schema.Json, says: "name" | "to") => {
  const id = textAt(step, "transitionId");
  return Effect.forEach(textsAt(step, "selectedIssueIdsOrKeys"), (issue) =>
    transitionsOf(at, issue).pipe(
      Effect.map((offered) => offered.find((each) => each.id === id)?.[says])
    )
  ).pipe(
    Effect.map(([first, ...others]) =>
      others.every((other) => other === first) ? first : undefined
    )
  );
};
const ofEachStep = (says: "name" | "to", description: string) =>
  several<Site, Fails, Needs>({
    count: (given) => steps(given).length,
    description: `${description}, in order. A transition that is another one for some of its issues is refused: give each a step of its own.`,
    of: [],
    read: (given, at) =>
      Effect.forEach(steps(given), (step) => saidOfAll(at, step, says)).pipe(
        Effect.map(all)
      ),
  });

/** A transition as a line names it: where it leads, its own name, and its id. */
export const taking = (status: string, transition: string, id: string) =>
  `to ${whole(status)} by the transition ${whole(transition)}${id === "" ? "" : ` (${id})`}`;

/** Many issues to their new statuses. */
const transitions: Show = (_value, { given, most, names }) => {
  let from = 0;
  const said = steps(given).map((step, at) => {
    const keys = textsAt(step, "selectedIssueIdsOrKeys");
    const titles = names("issues").slice(from, from + keys.length);
    from += keys.length;
    const isWhole =
      Predicate.isObject(step) &&
      Object.keys(step).length === 2 &&
      textAt(step, "transitionId") !== undefined &&
      keys.length > 0 &&
      keys.length === listAt(step, "selectedIssueIdsOrKeys").length;
    return isWhole
      ? `${theIssues(keys, titles, most)} ${taking(names("statuses")[at] ?? "", names("transitions")[at] ?? "", textAt(step, "transitionId") ?? "")}`
      : undefined;
  });
  const shown = said.filter((part) => part !== undefined);
  return shown.length === said.length ? shown.join("; ") : undefined;
};

const typeName = one<Site, Fails, Needs>({
  description: "The name of the issue type they become.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { type: moveOf(given)?.type },
        path: `${API}/issuetype/{type}`,
      })
      .pipe(
        service.as(Schema.Struct({ name: Schema.String })),
        Effect.map(({ name }) => name)
      ),
});
const targetName = one<Site, Fails, Needs>({
  description: "The name of the project they move to.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { project: moveOf(given)?.project },
        path: `${API}/project/{project}`,
      })
      .pipe(
        service.as(Schema.Struct({ name: Schema.String })),
        Effect.map(({ name }) => name)
      ),
});

/** Whether a mail has anybody to go to. */
const tellsSomebody = (given: Given) => {
  const to = valueAt(given, "body", "to");
  return (
    Predicate.isObject(to) &&
    (listAt(to, "users").length + listAt(to, "groups").length > 0 ||
      Object.values(to).includes(true))
  );
};

const NOT_HERE = "nobody asked would see what it does";

/**
 * `field` as `record` has it, in whatever case; undefined when it has none. A name with anything
 * but plain letters in it has no line (../shows/fields.ts), so the call is refused for that.
 */
export const spelt = (record: Schema.Json | undefined, field: string) =>
  Predicate.isObject(record)
    ? Object.keys(record).find((each) => each.toLowerCase() === field)
    : undefined;
const hasComment = (record: Schema.Json | undefined) =>
  spelt(record, "comment") !== undefined;

/**
 * Why a comment among an issue's fields or changes at `paths` is refused, in whatever form: a
 * customer may read it, so it goes where the line says who does.
 */
export const commentWithin = (
  given: Schema.Json,
  ...paths: readonly string[]
): string | undefined =>
  paths.some((path) => hasComment(valueAt(given, ...path.split("."))))
    ? "a comment goes through jira::comments::create, or jira::issues::transition with its comment, which say who reads it"
    : undefined;
const aComment = (given: Given) =>
  commentWithin(given, "body.fields", "body.update");

export const issues: JiraMarks = {
  "api::archive-issues": {
    asks: asks({
      names: { issues: issueTitles("body.issueIdsOrKeys") },
      said: ["body.issueIdsOrKeys"],
      says: ({ given, most, names }) =>
        `Archive, for everyone: ${theIssues(textsAt(given, "body", "issueIdsOrKeys"), names("issues"), most)}, each with its subtasks. An admin can bring them back`,
    }),
    mark: "sends",
    refusedFor: lacks("body.issueIdsOrKeys", "has to name the issues"),
    why: "Takes issues off everybody's boards and lists.",
  },
  "api::archive-issues-async": {
    mark: "sends",
    refuses:
      "what its query finds can change between the approval and the run, up to 100,000 issues",
    route: "jira::api::archive-issues, which names each issue.",
    why: "Takes issues off everybody's boards and lists.",
  },
  "api::assign-issue": {
    asks: asks({
      names: { issue: issueTitle() },
      said: ["body.accountId", "issueIdOrKey"],
      says: (call) =>
        `Assign ${theIssue(call)} to ${call.holder(call.text("body.accountId"))}. They are told`,
    }),
    before: fieldsNow("assignee"),
    mark: "sends",
    refusedFor: (given) =>
      ["", "-1"].includes(textAt(given, "body", "accountId") ?? "")
        ? "it has to name whom, by body.accountId; jira::issues::update with assignee_id null leaves an issue unassigned"
        : undefined,
    why: "The person is told that they have it.",
  },
  "api::create-issue": {
    asks: asks({
      also: changed,
      names: {
        fields: fieldNames(customIn),
        parent: issueTitle("body.fields.parent.key"),
        project: projectName("body.fields.project.key"),
      },
      said: [],
      says: ({ most, name }) => {
        const parent = name("parent");
        return `Create a Jira issue in ${whole(name("project"))}${parent === "" ? "" : ` under ${quoted(parent, most)}`}`;
      },
    }),
    mark: "sends",
    refusedFor: (given) =>
      textAt(given, "body", "fields", "project", "key") === undefined
        ? "body.fields.project has to name the project by its key"
        : aComment(given),
    why: "A new issue on a shared tracker; those the project tells are mailed.",
    without: { "body.historyMetadata": NOT_HERE, "body.properties": NOT_HERE },
  },
  "api::create-issues": {
    asks: asks({
      also: { "body.issueUpdates": manyIssues },
      names: {
        fields: fieldNames(customFieldsAt("body.issueUpdates")),
        projects: several<Site, Fails, Needs>({
          count: (given) => projectKeys(given).length,
          description:
            "The name of each project the issues go to, each once, in the order of the call.",
          of: [],
          read: (given, at) =>
            Effect.forEach(projectKeys(given), (project) =>
              at
                .send({
                  method: "GET",
                  params: { project },
                  path: `${API}/project/{project}`,
                })
                .pipe(
                  service.as(Schema.Struct({ name: Schema.String })),
                  Effect.map(({ name }) => name)
                )
            ),
        }),
      },
      said: [],
      says: ({ names }) =>
        `Create Jira issues in ${names("projects").map(whole).join(", ")}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.issueUpdates", "has to hold an issue")(given) ??
      (listAt(given, "body", "issueUpdates").some(
        (issue) => textAt(issue, "fields", "project", "key") === undefined
      )
        ? "each issue has to name its project by its key"
        : listAt(given, "body", "issueUpdates")
            .map((issue) => commentWithin(issue, "fields", "update"))
            .find((why) => why !== undefined)),
    why: "New issues on a shared tracker; those the project tells are mailed.",
  },
  "api::delete-issue": {
    asks: asks({
      names: { issue: issueTitle(), subtasks },
      said: ["deleteSubtasks", "issueIdOrKey"],
      says: (call) => {
        const below = call.names("subtasks");
        const also =
          below.length === 0 ? "" : ` and its subtasks ${below.join(", ")}`;
        return `Delete ${theIssue(call)}${also} for good, for everyone (deleteSubtasks ${call.text("deleteSubtasks") || "left out"})`;
      },
    }),
    mark: "sends",
    refusedFor: (given) =>
      listAt(given, "names", "subtasks").length > 0 &&
      textAt(given, "deleteSubtasks") !== "true"
        ? "Jira deletes an issue with subtasks only with deleteSubtasks true"
        : undefined,
    why: "Takes it from everyone, with no bin.",
  },
  "api::do-transition": {
    asks: asks({
      tooMuch: orInSteps(oneByOne),
      also: changed,
      names: {
        fields: fieldNames(customIn),
        issue: issueTitle(),
        ...transitionNames(
          (given) => textAt(given, "body", "transition", "id") ?? "",
          (offered, wanted) => offered.filter(({ id }) => id === wanted)
        ),
        dropped: valuesDropped,
      },
      said: ["body.transition.id", "issueIdOrKey"],
      says: (call) =>
        `Move ${theIssue(call)} ${taking(call.name("status"), call.name("transition"), call.text("body.transition.id"))}, mailing its watchers${takingAway(call)}`,
    }),
    before: fieldsNow("status"),
    mark: "sends",
    refusedFor: (given) =>
      textAt(given, "body", "transition", "id") === undefined
        ? "body.transition.id has to name the transition"
        : (aComment(given) ?? unsaidValues(given)),
    why: "Its watchers are mailed, and the workflow can act by itself.",
    without: { "body.historyMetadata": NOT_HERE, "body.properties": NOT_HERE },
  },
  "api::edit-issue": {
    asks: asks({
      tooMuch: orInSteps(oneByOne),
      also: changed,
      names: {
        fields: fieldNames(customIn),
        issue: issueTitle(),
        parent: issueTitle("body.fields.parent.key"),
        dropped: valuesDropped,
      },
      said: ["issueIdOrKey", "notifyUsers"],
      says: (call) => {
        const parent = call.name("parent");
        const mails =
          valueAt(call.given, "notifyUsers") === false
            ? "asking for no mail (admins only)"
            : mailing(call);
        return `Change ${theIssue(call)}, ${mails}${parent === "" ? "" : `, putting it under ${quoted(parent, call.most)}`}${takingAway(call)}`;
      },
    }),
    before: fieldsNow(),
    mark: "sends",
    refusedFor: (given) =>
      changesNothing(changed)(given) ?? aComment(given) ?? unsaidValues(given),
    why: "Its watchers are mailed.",
    without: {
      "body.historyMetadata": NOT_HERE,
      "body.properties": NOT_HERE,
      "body.transition": "Jira ignores it here",
    },
  },
  "api::notify": {
    asks: asks({
      also: {
        "body.to": recipients,
        "body.subject": words("subject"),
        "body.textBody": words("saying"),
      },
      names: { issue: issueTitle() },
      said: ["issueIdOrKey"],
      says: (call) => `Mail about ${theIssue(call)}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      tellsSomebody(given) ? undefined : "body.to has to say who gets it",
    why: "It is a mail.",
    without: {
      "body.htmlBody": "the person would read markup; use body.textBody",
      "body.restrict": "it hides who does not get it",
    },
  },
  "api::submit-bulk-delete": {
    asks: asks({
      names: {
        issues: issueTitles(SELECTED),
        subtasks: subtasksOfAll(SELECTED),
      },
      said: [SELECTED, MANY],
      says: ({ given, most, names }) =>
        `Delete for good, for everyone, ${mailingMany({ given })}: ${theIssues(textsAt(given, "body", "selectedIssueIdsOrKeys"), names("issues"), most)}${andSubtasks(names("subtasks"))}`,
    }),
    mark: "sends",
    refusedFor: lacks(SELECTED, "has to name the issues"),
    why: "Takes them from everyone, with no bin.",
  },
  "api::submit-bulk-edit": {
    mark: "sends",
    refuses:
      "Atlassian takes its fields and most values as ids, which say nothing to the person asked",
    route:
      "jira::api::edit-issue, issue by issue, which names fields and values.",
    why: "The watchers of up to 1,000 issues are mailed.",
  },
  "api::submit-bulk-move": {
    asks: asks({
      also: {
        "body.targetToSourcesMapping": moves,
      },
      names: {
        issues: titlesOf((given) => moveOf(given)?.issues ?? []),
        parent: parentTitle((given) => moveOf(given)?.parent),
        project: targetName,
        type: typeName,
      },
      said: [MANY],
      says: ({ given }) => `Move, ${mailingMany({ given })}`,
    }),
    before: issuesNow(
      (given) => moveOf(given)?.issues ?? [],
      ["project", "issuetype", "parent", "status"]
    ),
    mark: "sends",
    refusedFor: (given) =>
      (moveOf(given)?.issues ?? []).length === 0
        ? "it takes one target, as PROJECT,<issue type id> or PROJECT,<issue type id>,<parent key>, and the issues that go there"
        : undefined,
    why: "Shows issues to another project's people, and takes them from the old one's.",
  },
  "api::submit-bulk-transition": {
    asks: asks({
      also: {
        "body.bulkTransitionInputs": transitions,
      },
      names: {
        issues: titlesOf(moved),
        statuses: ofEachStep(
          "to",
          "The status each transition of the call moves its issues to"
        ),
        transitions: ofEachStep(
          "name",
          "Each transition's own name, such as Approve"
        ),
      },
      said: [MANY],
      says: ({ given }) => `Move, ${mailingMany({ given })}`,
    }),
    before: issuesNow(moved, ["status"]),
    mark: "sends",
    refusedFor: lacks("body.bulkTransitionInputs", "has to name the issues"),
    why: "Their watchers are mailed, and workflows can act by themselves.",
  },
  "api::unarchive-issues": {
    asks: asks({
      names: { issues: issueTitles("body.issueIdsOrKeys") },
      said: ["body.issueIdsOrKeys"],
      says: ({ given, most, names }) =>
        `Bring back out of the archive, for everyone: ${theIssues(textsAt(given, "body", "issueIdsOrKeys"), names("issues"), most)}, each with its subtasks`,
    }),
    mark: "sends",
    refusedFor: lacks("body.issueIdsOrKeys", "has to name the issues"),
    why: "Shows issues again to everyone in their projects.",
  },
};
