// Boards, sprints, the backlog, epics, versions and components: where a team plans its work.
// Sprints and versions start automation; moving an issue changes a field others follow.
import {
  address,
  calledAs,
  either,
  exact,
  quoted,
  someone,
  textAt,
  textsAt,
  whole,
  wholeId,
  words,
} from "atlassian";
import type { LineOf, Show } from "atlassian";

import { idOf, kept, keptOf, plannedNow } from "../before.ts";
import { sameSprint } from "../filled.ts";
import { changesNothing, lacks } from "../lacks.ts";
import { issueTitle, issueTitles } from "../names/issues.ts";
import {
  boardName,
  componentName,
  componentProject,
  filterName,
  projectName,
  relatedTitle,
  sprintName,
  versionName,
  versionProject,
} from "../names/places.ts";
import { asks } from "../names/reads.ts";
import { meaning } from "../shows/parts.ts";
import { AGILE, API } from "../site.ts";
import { theIssue, theIssues } from "./issues.ts";
import type { JiraMarks } from "./refusing.ts";
import { withId } from "./with-id.ts";

const RANK = {
  "body.rankAfterIssue": exact("right after"),
  "body.rankBeforeIssue": exact("right before"),
} satisfies Readonly<Record<string, Show>>;
const RANK_FIELD = {
  "body.rankCustomFieldId": "it is a bare id; Jira uses its own rank field",
};

/** The issues of `body.issues`, each by key and title. */
const theirs = ({ given, most, names }: LineOf<"issues">) =>
  theIssues(textsAt(given, "body", "issues"), names("issues"), most);

const NO_ISSUES = lacks("body.issues", "has to name the issues");

const sprintNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { sprint: idOf(given, "sprintId") },
      path: `${AGILE}/sprint/{sprint}`,
    }),
  ["endDate", "goal", "name", "startDate", "state"]
);
const SPRINT = {
  "body.endDate": exact("ending"),
  "body.goal": words("goal"),
  "body.name": words("named", whole),
  "body.startDate": exact("starting"),
} satisfies Readonly<Record<string, Show>>;
const state = meaning({
  active: "STARTING it",
  closed: "COMPLETING it, which cannot be undone",
  future: "not started",
});

const SPRINT_CHANGES = { ...SPRINT, "body.state": state };

const EPIC = {
  "body.color.key": exact("colour"),
  "body.done": either("done", "not done"),
  "body.name": words("named", whole),
  "body.summary": words("titled", whole),
} satisfies Readonly<Record<string, Show>>;
/** The sprint and the epic each issue is in, to put it back. */
const placesNow = plannedNow(
  (given) => textsAt(given, "body", "issues"),
  ["sprint", "epic", "status"]
);

const VERSION = {
  "body.archived": either("archived", "not archived"),
  "body.description": words("about"),
  "body.driver": someone("driven by"),
  "body.releaseDate": exact("due"),
  "body.released": either("RELEASED", "not released"),
  "body.startDate": exact("starting"),
} satisfies Readonly<Record<string, Show>>;
const VERSION_WITHOUT = {
  "body.approvers": "each of them is asked to approve; name them in Jira",
  "body.moveUnfixedIssuesTo":
    "it names a version by its address; move the issues first",
};
const versionNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { version: idOf(given) },
      path: `${API}/version/{version}`,
    }),
  [
    "archived",
    "description",
    "driver",
    "name",
    "releaseDate",
    "released",
    "startDate",
  ]
);
const theVersion = ({ name }: Pick<LineOf<"project" | "version">, "name">) =>
  `the version ${whole(name("version"))} of the project ${whole(name("project"))}`;
const version = { project: versionProject, version: versionName("id") };

const VERSION_CHANGES = { ...VERSION, "body.name": words("named", whole) };

const COMPONENT = {
  "body.assigneeType": exact("new issues to"),
  "body.description": words("about"),
  "body.leadAccountId": someone("led by"),
} satisfies Readonly<Record<string, Show>>;
const componentNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { component: idOf(given) },
      path: `${API}/component/{component}`,
    }),
  ["assigneeType", "description", "leadAccountId", "name"]
);
const theComponent = ({
  name,
}: Pick<LineOf<"component" | "project">, "name">) =>
  `the component ${whole(name("component"))} of the project ${whole(name("project"))}`;
const component = { component: componentName("id"), project: componentProject };

const COMPONENT_CHANGES = { ...COMPONENT, "body.name": words("named", whole) };

const RELATED = {
  "body.category": exact("as"),
  "body.title": words("titled", whole),
  "body.url": address("to"),
} satisfies Readonly<Record<string, Show>>;
const PLANNED = "A team plans its work with it.";

export const planning: JiraMarks = {
  "agile::create-board": {
    asks: asks({
      also: {
        "body.location.projectKeyOrId": calledAs("in the project", "project"),
        "body.location.type": exact("under a"),
        "body.type": exact("of the kind"),
      },
      names: {
        filter: filterName("body.filterId"),
        project: projectName("body.location.projectKeyOrId"),
      },
      said: ["body.filterId", "body.name"],
      says: ({ most, name, text }) =>
        `Make the Jira board ${whole(text("body.name"))} on the filter ${withId({ most, name, text }, "filter", "body.filterId")}: whoever sees the filter sees the board`,
    }),
    mark: "sends",
    refusedFor: lacks("body.filterId", "has to name the filter"),
    why: "Others who see its filter see it.",
  },
  "agile::create-sprint": {
    asks: asks({
      also: {
        "body.endDate": exact("ending"),
        "body.goal": words("goal"),
        "body.startDate": exact("starting"),
      },
      names: { board: boardName("body.originBoardId") },
      said: ["body.name", "body.originBoardId"],
      says: ({ most, name, text }) =>
        `Make the sprint ${whole(text("body.name"))} on the board ${withId({ most, name, text }, "board", "body.originBoardId")}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.originBoardId", "has to name the board"),
    why: PLANNED,
  },
  "agile::delete-board": {
    asks: asks({
      names: { board: boardName("boardId") },
      said: ["boardId"],
      says: ({ most, name, text }) =>
        `Delete the Jira board ${withId({ most, name, text }, "board", "boardId")} for good, for everyone; its issues stay`,
    }),
    mark: "sends",
    why: "Takes it from everyone who uses it.",
  },
  "agile::delete-sprint": {
    asks: asks({
      names: { sprint: sprintName("sprintId") },
      said: ["sprintId"],
      says: ({ most, name, text }) =>
        `Delete the sprint ${withId({ most, name, text }, "sprint", "sprintId")} for good, for everyone; its open issues go to the backlog`,
    }),
    mark: "sends",
    why: "Takes it from the team, and moves its issues.",
  },
  "agile::estimate-issue-for-board": {
    asks: asks({
      names: { board: boardName("boardId"), issue: issueTitle() },
      said: ["boardId", "body.value", "issueIdOrKey"],
      says: (call) =>
        `Estimate ${theIssue(call)} at ${whole(call.text("body.value"))}, in the field the board ${withId(call, "board", "boardId")} uses`,
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { issue: idOf(given, "issueIdOrKey") },
          path: `${AGILE}/issue/{issue}/estimation`,
          query: { boardId: textAt(given, "boardId") },
        }),
      ["value"]
    ),
    mark: "sends",
    refusedFor: (given) =>
      lacks("boardId", "decides which field")(given) ??
      lacks("body.value", "has to say how much")(given),
    why: "Its watchers are mailed.",
  },
  "agile::move-issues-to-backlog": {
    asks: asks({
      names: { issues: issueTitles() },
      said: ["body.issues"],
      says: (call) =>
        `Take out of their sprints, to the backlog: ${theirs(call)}`,
    }),
    before: placesNow,
    mark: "sends",
    refusedFor: NO_ISSUES,
    why: PLANNED,
  },
  "agile::move-issues-to-backlog-for-board": {
    asks: asks({
      also: RANK,
      names: { board: boardName("boardId"), issues: issueTitles() },
      said: ["boardId", "body.issues"],
      says: (call) =>
        `Move to the backlog of the board ${withId(call, "board", "boardId")}: ${theirs(call)}`,
    }),
    before: placesNow,
    mark: "sends",
    refusedFor: NO_ISSUES,
    why: PLANNED,
    without: RANK_FIELD,
  },
  "agile::move-issues-to-board": {
    asks: asks({
      also: RANK,
      names: { board: boardName("boardId"), issues: issueTitles() },
      said: ["boardId", "body.issues"],
      says: (call) =>
        `Move from the backlog onto the board ${withId(call, "board", "boardId")}, which can change their status: ${theirs(call)}`,
    }),
    before: placesNow,
    mark: "sends",
    refusedFor: NO_ISSUES,
    why: "Can change their status, which is mailed.",
    without: RANK_FIELD,
  },
  "agile::move-issues-to-epic": {
    asks: asks({
      names: { epic: issueTitle("epicIdOrKey"), issues: issueTitles() },
      said: ["body.issues", "epicIdOrKey"],
      says: (call) =>
        `Put into the epic ${wholeId(call.text("epicIdOrKey"))} ${quoted(call.name("epic"), call.most)}, out of any other: ${theirs(call)}`,
    }),
    before: placesNow,
    mark: "sends",
    refusedFor: NO_ISSUES,
    why: "Their watchers are mailed.",
  },
  "agile::move-issues-to-sprint-and-rank": {
    asks: asks({
      also: RANK,
      names: { issues: issueTitles(), sprint: sprintName("sprintId") },
      said: ["body.issues", "sprintId"],
      says: (call) =>
        `Put into the sprint ${withId(call, "sprint", "sprintId")}: ${theirs(call)}`,
    }),
    before: placesNow,
    mark: "sends",
    refusedFor: NO_ISSUES,
    why: PLANNED,
    without: RANK_FIELD,
  },
  "agile::partially-update-epic": {
    asks: asks({
      also: EPIC,
      names: { epic: issueTitle("epicIdOrKey") },
      said: ["epicIdOrKey"],
      says: ({ most, name, text }) =>
        `Change the epic ${wholeId(text("epicIdOrKey"))} ${quoted(name("epic"), most)}`,
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { epic: idOf(given, "epicIdOrKey") },
          path: `${AGILE}/epic/{epic}`,
        }),
      ["color", "done", "name", "summary"]
    ),
    mark: "sends",
    refusedFor: changesNothing(EPIC),
    why: "Its watchers are mailed.",
  },
  "agile::partially-update-sprint": {
    asks: asks({
      also: SPRINT_CHANGES,
      names: { sprint: sprintName("sprintId") },
      said: ["sprintId"],
      says: ({ most, name, text }) =>
        `Change the sprint ${withId({ most, name, text }, "sprint", "sprintId")} for its team`,
    }),
    before: sprintNow,
    mark: "sends",
    refusedFor: changesNothing(SPRINT_CHANGES),
    why: "Starting or completing it starts automation, and completing cannot be undone.",
  },
  "agile::rank-epics": {
    asks: asks({
      also: {
        "body.rankAfterEpic": exact("right after"),
        "body.rankBeforeEpic": exact("right before"),
      },
      names: { epic: issueTitle("epicIdOrKey") },
      said: ["epicIdOrKey"],
      says: ({ most, name, text }) =>
        `Move the epic ${wholeId(text("epicIdOrKey"))} ${quoted(name("epic"), most)} in the team's order`,
    }),
    mark: "sends",
    why: PLANNED,
    without: RANK_FIELD,
  },
  "agile::rank-issues": {
    asks: asks({
      also: RANK,
      names: { issues: issueTitles() },
      said: ["body.issues"],
      says: (call) => `Move in the team's order: ${theirs(call)}`,
    }),
    mark: "sends",
    refusedFor: NO_ISSUES,
    why: PLANNED,
    without: RANK_FIELD,
  },
  "agile::remove-issues-from-epic": {
    asks: asks({
      names: { issues: issueTitles() },
      said: ["body.issues"],
      says: (call) => `Take out of their epics: ${theirs(call)}`,
    }),
    before: placesNow,
    mark: "sends",
    refusedFor: NO_ISSUES,
    why: "Their watchers are mailed.",
  },
  "agile::swap-sprint": {
    asks: asks({
      names: {
        other: sprintName("body.sprintToSwapWith"),
        sprint: sprintName("sprintId"),
      },
      said: ["body.sprintToSwapWith", "sprintId"],
      says: ({ most, name, text }) =>
        `Swap the places of the sprints ${withId({ most, name, text }, "sprint", "sprintId")} and ${withId({ most, name, text }, "other", "body.sprintToSwapWith")}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.sprintToSwapWith", "has to name the other one"),
    why: PLANNED,
  },
  "agile::toggle-features": {
    asks: asks({
      also: { "body.enabling": either("switched ON", "switched OFF") },
      names: { board: boardName("boardId") },
      said: ["boardId", "body.feature"],
      says: ({ most, name, text }) =>
        `Change the feature ${whole(text("body.feature"))} of the board ${withId({ most, name, text }, "board", "boardId")} for everyone`,
    }),
    before: keptOf(
      (at, given) =>
        at.send({
          method: "GET",
          params: { board: idOf(given, "boardId") },
          path: `${AGILE}/board/{board}/features`,
        }),
      "features",
      ({ boardFeature, featureId }, given) =>
        [boardFeature, featureId].includes(
          textAt(given, "body", "feature") ?? ""
        ),
      ["state"]
    ),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.feature", "has to name it")(given) ??
      lacks("body.enabling", "has to say on or off")(given),
    why: PLANNED,
  },
  "agile::update-sprint": {
    asks: asks({
      also: SPRINT_CHANGES,
      names: { sprint: sprintName("sprintId") },
      said: ["sprintId"],
      says: ({ most, name, text }) =>
        `Change the sprint ${withId({ most, name, text }, "sprint", "sprintId")} for its team and keep its rest`,
    }),
    before: sprintNow,
    filled: sameSprint,
    mark: "sends",
    refusedFor: changesNothing(SPRINT_CHANGES),
    why: "Starting or completing it starts automation.",
  },
  "api::create-component": {
    asks: asks({
      also: COMPONENT,
      names: { project: projectName("body.project") },
      people: ["body.leadAccountId"],
      said: ["body.name", "body.project"],
      says: ({ name, text }) =>
        `Make the component ${whole(text("body.name"))} in the project ${whole(name("project"))}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.project", "has to name the project by its key")(given) ??
      lacks("body.name", "has to name it")(given),
    why: "Can give new issues to its lead.",
  },
  "api::create-related-work": {
    asks: asks({
      also: RELATED,
      names: version,
      said: ["id"],
      says: (call) => `Put a link on ${theVersion(call)}`,
    }),
    mark: "sends",
    refusedFor: changesNothing(RELATED),
    why: "Everyone in the project sees it.",
  },
  "api::create-version": {
    asks: asks({
      also: VERSION,
      names: { project: projectName("body.projectId") },
      people: ["body.driver"],
      said: ["body.name", "body.projectId"],
      says: ({ name, text }) =>
        `Make the version ${whole(text("body.name"))} in the project ${whole(name("project"))}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.projectId", "has to name the project")(given) ??
      lacks("body.name", "has to name it")(given),
    why: "Starts automation, and everyone in the project sees it.",
    without: VERSION_WITHOUT,
  },
  "api::delete-and-replace-version": {
    asks: asks({
      also: {
        "body.moveAffectedIssuesTo": calledAs(
          "issues it affects get",
          "affected"
        ),
        "body.moveFixIssuesTo": calledAs("issues it fixes get", "fixed"),
      },
      names: {
        ...version,
        affected: versionName("body.moveAffectedIssuesTo"),
        fixed: versionName("body.moveFixIssuesTo"),
      },
      said: ["id"],
      says: (call) =>
        `Delete ${theVersion(call)} for good. Issues lose it unless another is named here; custom fields always do`,
    }),
    mark: "sends",
    why: "Takes it from everyone and off every issue.",
    without: {
      "body.customFieldReplacementList":
        "it names fields and versions by bare ids, so a field that picks a version always loses this one",
    },
  },
  "api::delete-component": {
    asks: asks({
      also: { moveIssuesTo: calledAs("its issues get", "other") },
      names: { ...component, other: componentName("moveIssuesTo") },
      said: ["id"],
      says: (call) =>
        `Delete ${theComponent(call)} for good. Its issues lose it unless another is named here`,
    }),
    mark: "sends",
    why: "Takes it from everyone and off every issue.",
  },
  "api::delete-related-work": {
    asks: asks({
      names: {
        project: versionProject,
        version: versionName("versionId"),
        work: relatedTitle("relatedWorkId"),
      },
      said: ["relatedWorkId", "versionId"],
      says: (call) =>
        `Take the link ${withId(call, "work", "relatedWorkId")} off ${theVersion(call)} for good`,
    }),
    mark: "sends",
    why: "Everyone in the project loses it.",
  },
  "api::delete-version": {
    asks: asks({
      also: {
        moveAffectedIssuesTo: calledAs("issues it affects get", "affected"),
        moveFixIssuesTo: calledAs("issues it fixes get", "fixed"),
      },
      names: {
        ...version,
        affected: versionName("moveAffectedIssuesTo"),
        fixed: versionName("moveFixIssuesTo"),
      },
      said: ["id"],
      says: (call) =>
        `Delete ${theVersion(call)} for good. Issues lose it unless another is named here`,
    }),
    mark: "sends",
    why: "Takes it from everyone and off every issue.",
  },
  "api::merge-versions": {
    asks: asks({
      names: { ...version, other: versionName("moveIssuesTo") },
      said: ["id", "moveIssuesTo"],
      says: (call) =>
        `Delete ${theVersion(call)} for good; issues it fixes get ${whole(call.name("other"))}`,
    }),
    mark: "sends",
    why: "Takes one of them from everyone, and changes its issues.",
  },
  "api::move-version": {
    asks: asks({
      names: version,
      said: ["body.position", "id"],
      says: (call) =>
        `Move ${theVersion(call)} in everyone's list: ${whole(call.text("body.position"))}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.position", "has to say where"),
    why: "Everyone in the project sees the order.",
    without: { "body.after": "it names a version by its address" },
  },
  "api::update-component": {
    asks: asks({
      also: COMPONENT_CHANGES,
      names: component,
      people: ["body.leadAccountId"],
      said: ["id"],
      says: (call) => `Change ${theComponent(call)} for everyone`,
    }),
    before: componentNow,
    mark: "sends",
    refusedFor: changesNothing(COMPONENT_CHANGES),
    why: "Can change who gets new issues.",
  },
  "api::update-related-work": {
    asks: asks({
      also: RELATED,
      names: { ...version, work: relatedTitle("body.relatedWorkId") },
      said: ["body.relatedWorkId", "id"],
      says: (call) =>
        `Change the link ${withId(call, "work", "body.relatedWorkId")} on ${theVersion(call)}`,
    }),
    before: keptOf(
      (at, given) =>
        at.send({
          method: "GET",
          params: { version: idOf(given) },
          path: `${API}/version/{version}/relatedwork`,
        }),
      undefined,
      ({ relatedWorkId }, given) =>
        relatedWorkId === textAt(given, "body", "relatedWorkId"),
      ["category", "title", "url"]
    ),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.relatedWorkId", "has to say which")(given) ??
      changesNothing(RELATED)(given),
    why: "Everyone in the project sees it.",
  },
  "api::update-version": {
    asks: asks({
      also: VERSION_CHANGES,
      names: version,
      people: ["body.driver"],
      said: ["id"],
      says: (call) => `Change ${theVersion(call)} for everyone`,
    }),
    before: versionNow,
    mark: "sends",
    refusedFor: (given) =>
      textAt(given, "body", "name") === ""
        ? "body.name may not be empty"
        : changesNothing(VERSION_CHANGES)(given),
    why: "Releasing it starts automation.",
    without: VERSION_WITHOUT,
  },
};
