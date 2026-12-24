// Filters and dashboards: private at first, but each of these can open one to others, change what
// others already use, or take it from them. What is only the person's has functions of its own.
import { calledAs, either, exact, valueAt, whole, words } from "atlassian";
import type { Given } from "atlassian";

import { idOf, kept, whatItIs } from "../before.ts";
import { fieldNames } from "../names/issues.ts";
import {
  dashboardName,
  dashboardNames,
  filterName,
  gadgetTitle,
  projectName,
  roleName,
} from "../names/places.ts";
import { asks } from "../names/reads.ts";
import {
  dashboardEditedBy,
  dashboardSharedWith,
  filterEditedBy,
  filterOwner,
  filterSharedWith,
  projectNames,
  shareNow,
  shareScope,
} from "../names/sharing.ts";
import { columns, customColumns } from "../shows/fields.ts";
import { sharedProjectsAt, shares } from "../shows/people.ts";
import { API } from "../site.ts";
import type { JiraMarks } from "./refusing.ts";

const SHARED = ["body.sharePermissions", "body.editPermissions"] as const;
const projects = projectNames(SHARED);
const seen = {
  "body.editPermissions": shares(
    "who can change it",
    (given) => sharedProjectsAt(SHARED[0])(given).length
  ),
  "body.sharePermissions": shares("who can see it"),
};
const has =
  (field: string) =>
  (given: Given): boolean =>
    valueAt(given, "body", field) !== undefined;
const ADMINS = "it acts with a Jira admin's rights on what is not the person's";

const nobody = (names: readonly string[]) =>
  names.length === 0 ? "nobody" : names.map(whole).join(", ");

const SHARES = ["description", "editPermissions", "name", "sharePermissions"];

/** A filter as it is, to put back. */
const filterNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { filter: idOf(given) },
      path: `${API}/filter/{filter}`,
    }),
  ["jql", ...SHARES]
);

/** A dashboard as it is, to put back. */
const dashboardNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { dashboard: idOf(given) },
      path: `${API}/dashboard/{dashboard}`,
    }),
  SHARES
);

/** A filter's columns as they are, to put back. */
const columnsNow = whatItIs((at, given) =>
  at.send({
    method: "GET",
    params: { filter: idOf(given) },
    path: `${API}/filter/{filter}/columns`,
  })
);

const NO_PLACE =
  "Atlassian's description gives its two numbers names its API does not know; the person moves it in Jira";

const GADGET = {
  "body.color": exact("colour"),
  "body.title": words("titled"),
};

export const sharedViews: JiraMarks = {
  "api::add-gadget": {
    asks: asks({
      also: {
        "body.color": exact("colour"),
        "body.moduleKey": exact("kind"),
        "body.title": words("titled"),
        "body.uri": exact("from"),
      },
      names: { dashboard: dashboardName("dashboardId") },
      said: ["dashboardId"],
      says: ({ name }) =>
        `Add a gadget to the dashboard ${whole(name("dashboard"))}, for everyone who sees it`,
    }),
    mark: "sends",
    why: "Changes a dashboard others may have.",
    without: {
      "body.ignoreUriAndModuleKeyValidation": "it adds one Jira does not know",
      "body.position": NO_PLACE,
    },
  },
  "api::add-share-permission": {
    asks: asks({
      also: {
        "body.groupname": exact("the group"),
        "body.projectId": calledAs("everyone in the project", "project"),
        "body.projectRoleId": calledAs("in the role", "role"),
      },
      names: {
        filter: filterName("id"),
        project: projectName("body.projectId"),
        role: roleName("body.projectRoleId"),
      },
      said: ["body.accountId", "body.type", "id"],
      says: (call) => {
        const type = call.text("body.type");
        const who = call.text("body.accountId");
        const all = ["authenticated", "global"].includes(type)
          ? `EVERYONE (${type}), replacing its other shares`
          : `a ${type}`;
        return `Show the filter ${whole(call.name("filter"))} to ${all}${who === "" ? "" : ` ${whole(call.person(who))}`}`;
      },
    }),
    mark: "sends",
    why: "Shows others what they could not see.",
    without: {
      "body.groupId": "name the group by body.groupname",
      "body.rights": "Atlassian does not say what its numbers allow",
    },
  },
  "api::bulk-edit-dashboards": {
    asks: asks({
      also: {
        "body.changeOwnerDetails.autofixName": either(
          "renaming where the name is taken",
          "failing where the name is taken"
        ),
        "body.permissionDetails.editPermissions": shares(
          "who can change it",
          (given) =>
            sharedProjectsAt("body.permissionDetails.sharePermissions")(given)
              .length
        ),
        "body.permissionDetails.sharePermissions": shares("who can see it"),
      },
      names: {
        dashboards: dashboardNames,
        projects: projectNames([
          "body.permissionDetails.sharePermissions",
          "body.permissionDetails.editPermissions",
        ]),
      },
      people: ["body.changeOwnerDetails.newOwner"],
      said: [
        "body.action",
        "body.changeOwnerDetails.newOwner",
        "body.entityIds",
      ],
      says: (call) => {
        const owner = call.text("body.changeOwnerDetails.newOwner");
        const to = owner === "" ? "" : ` to ${whole(call.person(owner))}`;
        return `${whole(call.text("body.action"))}${to} on the dashboards ${call.names("dashboards").map(whole).join(", ")}`;
      },
    }),
    mark: "sends",
    why: "Changes who sees them, or gives them away.",
    without: { "body.extendAdminPermissions": ADMINS },
  },
  "api::change-filter-owner": {
    asks: asks({
      names: { filter: filterName("id"), owner: filterOwner },
      said: ["body.accountId", "id"],
      says: (call) =>
        `Give the filter ${whole(call.name("filter"))} of ${whole(call.name("owner"))} to ${whole(call.person(call.text("body.accountId")))}. Only they or an admin can give it back`,
    }),
    mark: "sends",
    why: "Gives it away.",
  },
  "api::copy-dashboard": {
    asks: asks({
      also: { "body.description": words("about"), ...seen },
      names: { dashboard: dashboardName("id"), projects },
      said: ["body.name", "id"],
      says: ({ name, text }) =>
        `Copy the dashboard ${whole(name("dashboard"))} as ${whole(text("body.name"))}`,
    }),
    mark: "sends",
    why: "The copy can be opened to others.",
    without: { extendAdminPermissions: ADMINS },
  },
  "api::create-dashboard": {
    asks: asks({
      also: { "body.description": words("about"), ...seen },
      names: { projects },
      said: ["body.name"],
      says: ({ text }) => `Make the Jira dashboard ${whole(text("body.name"))}`,
    }),
    mark: "sends",
    why: "It can be opened to others.",
    without: { extendAdminPermissions: ADMINS },
  },
  "api::create-filter": {
    asks: asks({
      also: {
        "body.description": words("about"),
        "body.favourite": either("starred", "not starred"),
        "body.jql": exact("finding"),
        ...seen,
      },
      names: { projects, scope: shareScope },
      said: ["body.name"],
      says: ({ name, text }) =>
        `Save the Jira filter ${whole(text("body.name"))}. Without its own shares it is shared by the person's default, now ${name("scope")}`,
    }),
    mark: "sends",
    why: "It can be opened to others, also by the person's default.",
    without: { overrideSharePermissions: ADMINS },
  },
  "api::delete-dashboard": {
    asks: asks({
      names: {
        dashboard: dashboardName("id"),
        seenBy: dashboardSharedWith(),
      },
      said: ["id"],
      says: ({ name, names }) =>
        `Delete the dashboard ${whole(name("dashboard"))}, open to ${nobody(names("seenBy"))}, perhaps for good: at most an admin can bring it back, for 60 days`,
    }),
    mark: "sends",
    why: "Takes it from everyone who has it.",
  },
  "api::delete-filter": {
    asks: asks({
      names: {
        filter: filterName("id"),
        owner: filterOwner,
        seenBy: filterSharedWith(),
      },
      said: ["id"],
      says: ({ name, names }) =>
        `Delete for good the filter ${whole(name("filter"))} of ${whole(name("owner"))}, open to ${nobody(names("seenBy"))}. Boards and gadgets on it break`,
    }),
    mark: "sends",
    why: "Takes it from everyone who uses it, with no bin.",
  },
  "api::delete-share-permission": {
    asks: asks({
      names: { filter: filterName("id"), share: shareNow },
      said: ["id", "permissionId"],
      says: ({ name }) =>
        `No longer show the filter ${whole(name("filter"))} to ${whole(name("share"))}`,
    }),
    mark: "sends",
    why: "Takes it from others.",
  },
  "api::remove-gadget": {
    asks: asks({
      names: {
        dashboard: dashboardName("dashboardId"),
        gadget: gadgetTitle,
      },
      said: ["dashboardId", "gadgetId"],
      says: ({ name }) =>
        `Take the gadget ${whole(name("gadget"))} off the dashboard ${whole(name("dashboard"))} for everyone. Its settings are lost`,
    }),
    mark: "sends",
    why: "Changes a dashboard others may have, and its settings are gone.",
  },
  "api::reset-columns": {
    asks: asks({
      names: { filter: filterName("id") },
      said: ["id"],
      says: ({ name }) =>
        `Put the columns of the filter ${whole(name("filter"))} back to the default, for everyone who uses it`,
    }),
    before: columnsNow,
    mark: "sends",
    why: "Everyone who uses the filter sees its columns.",
  },
  "api::set-columns": {
    asks: asks({
      also: { "body.columns": columns },
      names: { fields: fieldNames(customColumns), filter: filterName("id") },
      said: ["id"],
      says: ({ name }) =>
        `Set the columns of the filter ${whole(name("filter"))} for everyone who uses it`,
    }),
    before: columnsNow,
    mark: "sends",
    refusedFor: (given) =>
      has("columns")(given)
        ? undefined
        : "body.columns has to list them; an empty list removes all",
    why: "Everyone who uses the filter sees its columns.",
  },
  "api::set-default-share-scope": {
    asks: asks({
      names: { scope: shareScope },
      said: ["body.scope"],
      says: ({ name, text }) => {
        const scope = text("body.scope");
        const who =
          scope === "PRIVATE"
            ? "the person alone"
            : "EVERYONE who signs in to this Jira";
        return `Show every new filter and dashboard of the person to ${who} (${scope}), now ${name("scope")}`;
      },
    }),
    mark: "sends",
    why: "Decides who sees what the person makes later.",
  },
  "api::update-dashboard": {
    asks: asks({
      also: { "body.description": words("about"), ...seen },
      names: {
        dashboard: dashboardName("id"),
        editedBy: dashboardEditedBy(),
        projects,
        seenBy: dashboardSharedWith(),
      },
      said: ["body.name", "id"],
      says: ({ name, names, text }) =>
        `Replace the dashboard ${whole(name("dashboard"))}, seen by ${nobody(names("seenBy"))}, changed by ${nobody(names("editedBy"))}, naming it ${whole(text("body.name"))}`,
    }),
    before: dashboardNow,
    mark: "sends",
    why: "Changes it for everyone who has it, and who that is.",
    without: { extendAdminPermissions: ADMINS },
  },
  "api::update-filter": {
    asks: asks({
      also: {
        "body.description": words("about"),
        "body.jql": exact("finding"),
        ...seen,
      },
      names: {
        editedBy: filterEditedBy(has("editPermissions")),
        filter: filterName("id"),
        projects,
        seenBy: filterSharedWith(has("sharePermissions")),
      },
      said: ["body.name", "id"],
      says: ({ given, name, names, text }) => {
        const now = [
          has("sharePermissions")(given) &&
            `now seen by ${nobody(names("seenBy"))}`,
          has("editPermissions")(given) &&
            `now changed by ${nobody(names("editedBy"))}`,
        ].filter((part) => part !== false);
        return [
          `Change the filter ${whole(name("filter"))} for all who use it, naming it ${whole(text("body.name"))}`,
          ...now,
        ].join(", ");
      },
    }),
    before: filterNow,
    mark: "sends",
    why: "Changes it for everyone who uses it, and who that is.",
    without: {
      "body.favourite": "jira::api::set-favourite-for-filter stars it",
      overrideSharePermissions: ADMINS,
    },
  },
  "api::update-gadget": {
    asks: asks({
      also: GADGET,
      names: {
        dashboard: dashboardName("dashboardId"),
        gadget: gadgetTitle,
      },
      said: ["dashboardId", "gadgetId"],
      says: ({ name }) =>
        `Change the gadget ${whole(name("gadget"))} on the dashboard ${whole(name("dashboard"))}, for everyone who sees it`,
    }),
    mark: "sends",
    why: "Changes a dashboard others may have.",
    without: { "body.position": NO_PLACE },
  },
};
