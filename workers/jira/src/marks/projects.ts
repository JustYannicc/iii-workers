// One project and who is in it, plans, and what reaches everybody: each names the one thing it
// changes. What several projects share is in shared-setup.ts, and always refuses.
import {
  address,
  addressSaid,
  countSaid,
  cut,
  either,
  exact,
  one,
  someone,
  textAt,
  textsAt,
  valueAt,
  whole,
  wholeId,
  wholeList,
  words,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Effect, Schema } from "effect";

import { idOf, kept, keptOf } from "../before.ts";
import { changesNothing, lacks } from "../lacks.ts";
import { orInSteps } from "../names/dropped.ts";
import {
  categoryName,
  issueCount,
  mailAddress,
  planName,
  projectName,
  roleName,
  sourceNames,
  taskNow,
  teamName,
} from "../names/places.ts";
import { asks } from "../names/reads.ts";
import type { Fails, Needs, Site } from "../names/reads.ts";
import { inRole, webhooksNow } from "../names/sharing.ts";
import { service } from "../service.ts";
import { meaning } from "../shows/parts.ts";
import {
  actors,
  GROUPS_OF_A_ROLE,
  leaving,
  PEOPLE_OF_A_ROLE,
  theGroup,
} from "../shows/people.ts";
import { hooks, sources } from "../shows/things.ts";
import { API } from "../site.ts";
import type { JiraMarks } from "./refusing.ts";
import { calledWithId, withId } from "./with-id.ts";

const project = projectName("projectIdOrKey");
const theProject = ({ name, text }: Pick<LineOf<"project">, "name" | "text">) =>
  `the Jira project ${whole(name("project"))} (${wholeId(text("projectIdOrKey"))})`;
const inAProject = { project, role: roleName("id") };
const theRole = ({
  name,
  text,
}: Pick<LineOf<"project" | "role">, "name" | "text">) =>
  `the role ${whole(name("role"))} of ${theProject({ name, text })}`;

const SHARED_SETUP =
  "many projects share it, and it decides who may see and do what";
const SETUP = "many projects share it; choose it in Jira";
const PROJECT_WITHOUT = {
  "body.issueSecurityScheme": SHARED_SETUP,
  "body.notificationScheme": SHARED_SETUP,
  "body.permissionScheme": SHARED_SETUP,
};
const PROJECT = {
  "body.assigneeType": exact("new issues to"),
  "body.categoryId": calledWithId("in category", "category"),
  "body.description": words("about"),
  "body.leadAccountId": someone("led by"),
  "body.url": address("at"),
} satisfies Readonly<Record<string, Show>>;

/** A project in the bin or the archive, where its own address may no longer answer. */
const putAway = one<Site, Fails, Needs>({
  description: "The project's name.",
  of: ["projectIdOrKey"],
  read: (given, at) => {
    const wanted = textAt(given, "projectIdOrKey") ?? "";
    const by = /^\d+$/u.test(wanted) ? "id" : "keys";
    return at
      .send({
        method: "GET",
        path: `${API}/project/search?status=archived&status=deleted`,
        query: { [by]: wanted },
      })
      .pipe(
        service.as(
          Schema.Struct({
            values: Schema.Array(Schema.Struct({ name: Schema.String })),
          })
        ),
        Effect.map(({ values }) =>
          values.length === 1 ? values[0]?.name : undefined
        )
      );
  },
});

const PROJECT_CHANGES = {
  ...PROJECT,
  "body.key": exact("with the key"),
  "body.name": words("named", whole),
} satisfies Readonly<Record<string, Show>>;
const roleNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { project: idOf(given, "projectIdOrKey"), role: idOf(given) },
      path: `${API}/project/{project}/role/{role}`,
    }),
  ["actors"]
);

const CATEGORY = { "body.description": words("about") };
const CATEGORY_CHANGES = { ...CATEGORY, "body.name": words("named", whole) };
const TEAM = {
  "body.capacity": exact("capacity"),
  "body.memberAccountIds": (value, { given, holder }) =>
    Array.isArray(value)
      ? `with ${textsAt(given, "body", "memberAccountIds").map(holder).join(", ") || "nobody"}`
      : undefined,
  "body.planningStyle": exact("planning by"),
  "body.sprintLength": exact("weeks per sprint"),
} satisfies Readonly<Record<string, Show>>;
const plan = planName("planId");
const bannerNow = kept(
  (at) => at.send({ method: "GET", path: `${API}/announcementBanner` }),
  ["isDismissible", "isEnabled", "message", "visibility"]
);
/** One as `webhooksNow` names it: its address, then its events. */
const webhookSaid = (called: string, most: number) => {
  const { events, url = called } =
    /^(?<url>\S+) \((?<events>.*)\)$/su.exec(called)?.groups ?? {};
  return `${addressSaid(url, most)}${events === undefined ? "" : `: ${whole(events)}`}`;
};
/** Webhooks by their whole addresses, each with its id: two can send the same. */
const theWebhooks = ({
  given,
  most,
  names,
}: Pick<LineOf<"webhooks">, "given" | "most" | "names">) =>
  textsAt(given, "body", "webhookIds")
    .map(
      (id, at) =>
        `${webhookSaid(names("webhooks")[at] ?? "", most)} (id ${wholeId(id)})`
    )
    .join(", ");
const allSaid = (given: Given, ...fields: readonly string[]) => {
  const missing = fields.find(
    (field) => valueAt(given, ...field.split(".")) === undefined
  );
  return missing === undefined ? undefined : `${missing} has to be said`;
};

export const projects: JiraMarks = {
  "api::add-actor-users": {
    asks: asks({
      names: inAProject,
      people: ["body.user"],
      said: ["body.group", "body.user", "id", "projectIdOrKey"],
      says: (call) => {
        const who = [
          ...textsAt(call.given, "body", "user").map(call.holder),
          ...textsAt(call.given, "body", "group").map(theGroup),
        ];
        return `Let ${who.join(", ")} into ${theRole(call)}`;
      },
    }),
    mark: "sends",
    refusedFor: (given) =>
      textsAt(given, "body", "user").length +
        textsAt(given, "body", "group").length ===
      0
        ? "body.user or body.group has to say who"
        : undefined,
    why: "Gives them access.",
    without: { "body.groupId": "name the group by body.group" },
  },
  "api::archive-plan": {
    asks: asks({
      names: { plan },
      said: ["planId"],
      says: ({ most, name, text }) =>
        `Archive the plan ${withId({ most, name, text }, "plan", "planId")} for everyone. An admin can bring it back`,
    }),
    mark: "sends",
    why: "Takes it from everyone who uses it.",
  },
  "api::archive-project": {
    asks: asks({
      names: { project },
      said: ["projectIdOrKey"],
      says: (call) =>
        `Archive ${theProject(call)}: it closes for everyone until an admin restores it`,
    }),
    mark: "sends",
    why: "Takes it from everyone in it.",
  },
  "api::cancel-task": {
    asks: asks({
      names: { task: taskNow },
      said: ["taskId"],
      says: ({ name, text }) =>
        `Stop the Jira background job ${whole(name("task"))} (${wholeId(text("taskId"))}), which can leave it half done`,
    }),
    mark: "sends",
    why: "It can be a colleague's, and it can stop halfway.",
  },
  "api::create-plan": {
    asks: asks({
      also: {
        "body.issueSources": sources,
        "body.scheduling.dependencies": exact("dependencies"),
        "body.scheduling.estimation": exact("estimated in"),
        "body.scheduling.inferredDates": exact("dates from"),
      },
      names: { sources: sourceNames },
      people: ["body.leadAccountId"],
      said: ["body.leadAccountId", "body.name"],
      says: (call) => {
        const lead = call.text("body.leadAccountId");
        const led = lead === "" ? "" : ` led by ${call.holder(lead)}`;
        return `Make the Jira plan ${whole(call.text("body.name"))}${led}, seen by whom Jira's default says`;
      },
    }),
    mark: "sends",
    why: "Others can see it.",
    without: {
      "body.crossProjectReleases": "it names releases by bare ids",
      "body.customFields": "it names fields by bare ids",
      "body.exclusionRules": "it names issues and statuses by bare ids",
      "body.permissions": "say who sees it in Jira",
    },
  },
  "api::create-plan-only-team": {
    asks: asks({
      also: TEAM,
      names: { plan },
      people: ["body.memberAccountIds"],
      said: ["body.name", "planId"],
      says: ({ most, name, text }) =>
        `Make the team ${whole(text("body.name"))} in the plan ${withId({ most, name, text }, "plan", "planId")}`,
    }),
    mark: "sends",
    why: "Everyone who sees the plan sees it.",
    without: { "body.issueSourceId": "it is a bare id" },
  },
  "api::create-project": {
    asks: asks({
      also: {
        ...PROJECT,
        "body.projectTemplateKey": exact("made from"),
        "body.projectTypeKey": exact("of the kind"),
      },
      names: { category: categoryName("body.categoryId") },
      people: ["body.leadAccountId"],
      said: ["body.key", "body.name"],
      says: ({ text }) =>
        `Make the Jira project ${whole(text("body.name"))} (${whole(text("body.key"))}), open to whom Jira's default says`,
    }),
    mark: "sends",
    refusedFor: (given) => allSaid(given, "body.leadAccountId"),
    why: "Others can see it, and it starts automation.",
    without: {
      ...PROJECT_WITHOUT,
      "body.fieldConfigurationScheme": SETUP,
      "body.fieldScheme": SETUP,
      "body.issueTypeScheme": SETUP,
      "body.issueTypeScreenScheme": SETUP,
      "body.workflowScheme": SETUP,
    },
  },
  "api::create-project-category": {
    asks: asks({
      also: CATEGORY,
      said: ["body.name"],
      says: ({ text }) =>
        `Make the project category ${whole(text("body.name"))}, for everyone on this Jira`,
    }),
    mark: "sends",
    refusedFor: (given) => allSaid(given, "body.name"),
    why: "Everyone sees it.",
  },
  "api::delete-actor": {
    asks: asks({
      names: inAProject,
      people: ["user"],
      said: ["group", "id", "projectIdOrKey", "user"],
      says: (call) => {
        const user = call.text("user");
        const group = call.text("group");
        const who = [
          ...(user === "" ? [] : [call.holder(user)]),
          ...(group === "" ? [] : [theGroup(group)]),
        ];
        return `Take ${who.join(" and ")} out of ${theRole(call)}`;
      },
    }),
    mark: "sends",
    refusedFor: (given) =>
      textAt(given, "user") === undefined &&
      textAt(given, "group") === undefined
        ? "user or group has to say who"
        : undefined,
    why: "Takes their access.",
    without: { groupId: "name the group by group" },
  },
  "api::delete-plan-only-team": {
    asks: asks({
      names: { plan, team: teamName },
      said: ["planId", "planOnlyTeamId"],
      says: ({ most, name, text }) =>
        `Delete the team ${withId({ most, name, text }, "team", "planOnlyTeamId")} from the plan ${withId({ most, name, text }, "plan", "planId")} for good`,
    }),
    mark: "sends",
    why: "Takes it from everyone who sees the plan.",
  },
  "api::delete-project": {
    asks: asks({
      names: { issues: issueCount, project },
      said: ["projectIdOrKey"],
      says: (call) =>
        `Put ${theProject(call)} with its ${countSaid(call.name("issues"))} issues in the bin, for everyone. Only an admin can bring it back, for 60 days; then it is gone`,
    }),
    mark: "sends",
    why: "Takes it from everyone in it.",
    without: { enableUndo: "it always goes to the bin" },
  },
  "api::delete-project-asynchronously": {
    asks: asks({
      names: { issues: issueCount, project },
      said: ["projectIdOrKey"],
      says: (call) =>
        `Delete ${theProject(call)} with its ${countSaid(call.name("issues"))} issues, for everyone, perhaps for good: Atlassian does not say that it can be brought back`,
    }),
    mark: "sends",
    why: "Takes it from everyone in it; whether it reaches the bin is not documented.",
  },
  "api::delete-webhook-by-id": {
    asks: asks({
      names: { webhooks: webhooksNow },
      said: ["body.webhookIds"],
      says: (call) => `Stop sending Jira's events to ${theWebhooks(call)}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.webhookIds", "has to name them"),
    why: "Something that depends on them stops.",
  },
  "api::duplicate-plan": {
    asks: asks({
      names: { plan },
      said: ["body.name", "planId"],
      says: ({ most, name, text }) =>
        `Copy the plan ${withId({ most, name, text }, "plan", "planId")} as ${whole(text("body.name"))}`,
    }),
    mark: "sends",
    why: "Others can see the copy.",
  },
  "api::refresh-webhooks": {
    asks: asks({
      names: { webhooks: webhooksNow },
      said: ["body.webhookIds"],
      says: (call) =>
        `Go on sending Jira's events for 30 more days to ${theWebhooks(call)}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.webhookIds", "has to name them"),
    why: "Sends what happens in Jira to an outside address.",
  },
  "api::register-dynamic-webhooks": {
    asks: asks({
      also: { "body.webhooks": hooks },
      said: ["body.url"],
      says: ({ most, text }) =>
        `Send Jira's events for 30 days to the outside address ${addressSaid(text("body.url"), most)}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.webhooks", "has to say which events"),
    why: "Sends what happens in Jira to an outside address.",
  },
  "api::remove-project-category": {
    asks: asks({
      names: { category: categoryName("id") },
      said: ["id"],
      says: ({ most, name, text }) =>
        `Delete the project category ${withId({ most, name, text }, "category", "id")} for good, for everyone; its projects lose it`,
    }),
    mark: "sends",
    why: "Every project that has it loses it.",
  },
  "api::restore": {
    asks: asks({
      names: { project: putAway },
      said: ["projectIdOrKey"],
      says: (call) =>
        `Bring back ${theProject(call)} with its issues, for everyone who was in it`,
    }),
    mark: "sends",
    why: "Shows it again to everyone who was in it.",
  },
  "api::set-actors": {
    asks: asks({
      names: { ...inAProject, now: inRole },
      people: [`body.categorisedActors.${PEOPLE_OF_A_ROLE}`],
      said: [
        `body.categorisedActors.${GROUPS_OF_A_ROLE}`,
        `body.categorisedActors.${PEOPLE_OF_A_ROLE}`,
        "id",
        "projectIdOrKey",
      ],
      says: (call) => {
        const goes = leaving(call.given, call.names("now"));
        return `Replace everyone in ${theRole(call)}: out ${goes.length === 0 ? "nobody" : wholeList(goes)}, in from now on ${actors(call)}`;
      },
      tooMuch: orInSteps(
        () =>
          "let one in alone by jira::api::add-actor-users, and take one out by jira::api::delete-actor"
      ),
    }),
    before: roleNow,
    mark: "sends",
    refusedFor: lacks(
      "body.categorisedActors",
      "has to say who is in the role from now on, everybody else goes; jira::api::add-actor-users lets one in alone"
    ),
    why: "Gives and takes access.",
  },
  "api::set-banner": {
    asks: asks({
      also: {
        "body.isDismissible": either(
          "they can close it",
          "they cannot close it"
        ),
        "body.isEnabled": either("shown", "switched off"),
        "body.visibility": meaning({
          private: "to those who sign in",
          public: "to EVERYONE, signed in or not",
        }),
      },
      said: ["body.message"],
      says: ({ most, text }) =>
        `Set the message above every page of this Jira to ${cut(text("body.message"), most)}`,
    }),
    before: bannerNow,
    mark: "sends",
    refusedFor: (given) =>
      allSaid(given, "body.message", "body.isEnabled", "body.visibility"),
    why: "Every user reads it.",
  },
  "api::toggle-feature-for-project": {
    asks: asks({
      names: { project },
      said: ["body.state", "featureKey", "projectIdOrKey"],
      says: (call) =>
        `Set the feature ${whole(call.text("featureKey"))} of ${theProject(call)} to ${whole(call.text("body.state"))} for everyone`,
    }),
    before: keptOf(
      (at, given) =>
        at.send({
          method: "GET",
          params: { project: idOf(given, "projectIdOrKey") },
          path: `${API}/project/{project}/features`,
        }),
      "features",
      ({ feature }, given) => feature === idOf(given, "featureKey"),
      ["state"]
    ),
    mark: "sends",
    refusedFor: (given) => allSaid(given, "body.state"),
    why: "Changes what everyone in the project can use.",
  },
  "api::trash-plan": {
    asks: asks({
      names: { plan },
      said: ["planId"],
      says: ({ most, name, text }) =>
        `Put the plan ${withId({ most, name, text }, "plan", "planId")} in the bin for everyone. An admin can bring it back for 60 days; then it is gone`,
    }),
    mark: "sends",
    why: "Takes it from everyone who uses it.",
  },
  "api::update-project": {
    asks: asks({
      also: PROJECT_CHANGES,
      names: { category: categoryName("body.categoryId"), project },
      people: ["body.leadAccountId"],
      said: ["projectIdOrKey"],
      says: (call) => `Change ${theProject(call)} for everyone`,
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { project: idOf(given, "projectIdOrKey") },
          path: `${API}/project/{project}`,
        }),
      [
        "assigneeType",
        "description",
        "key",
        "lead",
        "name",
        "projectCategory",
        "url",
      ]
    ),
    mark: "sends",
    refusedFor: changesNothing(PROJECT_CHANGES),
    why: "Everyone in the project sees it, and a new lead can get its issues.",
    without: {
      ...PROJECT_WITHOUT,
      "body.releasedProjectKeys": "it gives old keys away for good",
    },
  },
  "api::update-project-category": {
    asks: asks({
      also: CATEGORY_CHANGES,
      names: { category: categoryName("id") },
      said: ["id"],
      says: ({ most, name, text }) =>
        `Change the project category ${withId({ most, name, text }, "category", "id")} for everyone on this Jira`,
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { category: idOf(given) },
          path: `${API}/projectCategory/{category}`,
        }),
      ["description", "name"]
    ),
    mark: "sends",
    refusedFor: changesNothing(CATEGORY_CHANGES),
    why: "Everyone sees it.",
  },
  "api::update-project-email": {
    asks: asks({
      names: { now: mailAddress, project: projectName("projectId") },
      said: ["body.emailAddress", "projectId"],
      says: ({ most, name, text }) => {
        const mail = (at: string) =>
          at === "" ? "Jira's default address" : addressSaid(at, most);
        return `Send the mails of the project ${whole(name("project"))} from ${mail(text("body.emailAddress"))} instead of ${mail(name("now"))}; answers go there too`;
      },
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { project: idOf(given, "projectId") },
          path: `${API}/project/{project}/email`,
        }),
      ["emailAddress"]
    ),
    mark: "sends",
    refusedFor: (given) => allSaid(given, "body.emailAddress"),
    why: "Changes where answers from others go.",
  },
};
