// Filters and dashboards: private at first, but each of these can open one to others, change what
// others already use, or take it from them. What is only the person's has functions of its own.
import {
  either,
  exact,
  listAt,
  textAt,
  textsAt,
  valueAt,
  whole,
  wholeId,
  words,
} from "atlassian";
import type { Given, Show } from "atlassian";
import { Effect, Schema } from "effect";

import { idOf, kept, keptOf, whatItIs } from "../before.ts";
import { sameDashboard, sameFilter } from "../filled.ts";
import { changesNothing } from "../lacks.ts";
import { columnsDropped, unsaidColumns } from "../names/dropped.ts";
import { fieldNames } from "../names/issues.ts";
import {
  dashboardName,
  filterName,
  gadgetTitle,
  projectName,
  roleName,
  theDashboard,
  theDashboardName,
} from "../names/places.ts";
import { asks } from "../names/reads.ts";
import type { Site } from "../names/reads.ts";
import {
  dashboardEditedBy,
  dashboardOwner,
  dashboardSharedWith,
  filterEditedBy,
  filterOwner,
  filterSharedWith,
  listedWithEditors,
  projectNames,
  shareNow,
  shareScope,
} from "../names/sharing.ts";
import { service } from "../service.ts";
import { columns, customColumns } from "../shows/fields.ts";
import { sharedProjectsAt, shares, theGroup } from "../shows/people.ts";
import { API } from "../site.ts";
import { takingAway } from "./issues.ts";
import type { JiraMarks } from "./refusing.ts";
import { named, withId } from "./with-id.ts";

const SHARED = ["body.sharePermissions", "body.editPermissions"] as const;
const projects = projectNames(SHARED);
const has =
  (field: string) =>
  (given: Given): boolean =>
    valueAt(given, "body", field) !== undefined;
const seen = (label = "") => ({
  "body.editPermissions": shares(
    `${label}changed by`,
    (given) => sharedProjectsAt(SHARED[0])(given).length
  ),
  "body.sharePermissions": shares((given) =>
    has("editPermissions")(given) ? "seen by" : `${label}seen by`
  ),
});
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
/** The same with its editors from Jira's search, which go back when a change leaves them out. */
const filterWithEditors = (given: Given, at: Site) =>
  Effect.gen(function* readsFilter() {
    const filter = yield* filterNow(given, at);
    const { editPermissions } = yield* listedWithEditors(
      at,
      idOf(given) ?? ""
    ).pipe(
      service.as(
        Schema.Struct({
          editPermissions: Schema.NullOr(Schema.Array(Schema.Json)),
        })
      )
    );
    return { ...filter, editPermissions };
  });

const sharedNow = kept(
  (at, given) =>
    at.send({
      method: "GET",
      params: { filter: idOf(given) },
      path: `${API}/filter/{filter}`,
    }),
  ["sharePermissions"]
);

/** Below this much room for each text a line says the same in fewer words. */
const ROOM = 24;
/** What a change of a filter can leave out, and then leaves as it is. */
const RESTS = ["description", "jql", "sharePermissions", "editPermissions"];

/** What each kind of share says of whom it is for, by Atlassian's own fields. */
const SHARE_FIELDS = new Map<string, readonly string[]>([
  ["authenticated", []],
  ["global", []],
  ["group", ["groupname"]],
  ["project", ["projectId"]],
  ["projectRole", ["projectId", "projectRoleId"]],
  ["user", ["accountId"]],
]);
/** Why a share is refused: a field its kind does not use would read as if it narrowed it. */
const wrongShare = (given: Given) => {
  const type = textAt(given, "body", "type") ?? "";
  const wanted = SHARE_FIELDS.get(type) ?? [];
  const wrong = ["accountId", "groupname", "projectId", "projectRoleId"].find(
    (field) => has(field)(given) !== wanted.includes(field)
  );
  if (wrong === undefined) {
    return;
  }
  return wanted.includes(wrong)
    ? `a share of the type ${type} needs body.${wrong}`
    : `body.${wrong} is not taken for a share of the type ${type}, which would not keep to it`;
};
/** A share with everyone takes the place of all the others. */
const replacesAll = (given: Given) =>
  ["authenticated", "global"].includes(textAt(given, "body", "type") ?? "");

/** What a change of a dashboard's shares does to those the call lists. */
const BULK = new Map([
  ["addPermission", "ALSO"],
  ["changePermission", "then ONLY"],
  ["removePermission", "NO LONGER"],
]);
const actionOf = (given: Given) => textAt(given, "body", "action") ?? "";
const LISTS = ["editPermissions", "sharePermissions"];
/** One of the two lists a bulk change carries; an empty one adds nobody and takes nobody away. */
const bulkShares = (by: string, from?: (given: Given) => number): Show => {
  const said = shares(
    (given) => `${BULK.get(actionOf(given)) ?? ""} ${by}`,
    from
  );
  return (value, call) =>
    Array.isArray(value) &&
    value.length === 0 &&
    actionOf(call.given) !== "changePermission"
      ? `${by} the same as now`
      : said(value, call);
};
/** A list to add or to take away that names nobody. */
const namesNobody = (given: Given) =>
  ["addPermission", "removePermission"].includes(actionOf(given)) &&
  LISTS.every(
    (list) => listAt(given, "body", "permissionDetails", list).length === 0
  );
const wrongBulk = (given: Given) => {
  if (textsAt(given, "body", "entityIds").length !== 1) {
    return "it takes one dashboard at a time, so that the person reads who has it now";
  }
  const [wanted, other] =
    actionOf(given) === "changeOwner"
      ? ["changeOwnerDetails", "permissionDetails"]
      : ["permissionDetails", "changeOwnerDetails"];
  if (!has(wanted)(given)) {
    return `this action needs body.${wanted}`;
  }
  if (has(other)(given)) {
    return `body.${other} is not taken for this action`;
  }
  return namesNobody(given)
    ? "body.permissionDetails has to name whom"
    : undefined;
};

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
  "body.title": words("titled", whole),
};

export const sharedViews: JiraMarks = {
  "api::add-gadget": {
    asks: asks({
      also: {
        "body.color": exact("colour"),
        "body.moduleKey": exact("kind"),
        "body.title": words("titled", whole),
        "body.uri": exact("from"),
      },
      names: { dashboard: dashboardName("dashboardId") },
      said: ["dashboardId"],
      says: ({ most, name, text }) =>
        `Add a gadget to the dashboard ${withId({ most, name, text }, "dashboard", "dashboardId")}, for everyone who sees it`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      has("moduleKey")(given) === has("uri")(given)
        ? "body.moduleKey or body.uri has to say which gadget, one of the two"
        : undefined,
    why: "Changes a dashboard others may have.",
    without: {
      "body.ignoreUriAndModuleKeyValidation": "it adds one Jira does not know",
      "body.position": NO_PLACE,
    },
  },
  "api::add-share-permission": {
    asks: asks({
      names: {
        filter: filterName("id"),
        project: projectName("body.projectId"),
        role: roleName("body.projectRoleId"),
        seenBy: filterSharedWith(replacesAll),
      },
      said: [
        "body.accountId",
        "body.groupname",
        "body.projectId",
        "body.projectRoleId",
        "body.type",
        "id",
      ],
      says: (call) => {
        const project = `the project ${whole(call.name("project"))}`;
        const who = new Map([
          ["authenticated", "EVERYONE who signs in"],
          ["global", "EVERYONE, signed in or not"],
          ["group", theGroup(call.text("body.groupname"))],
          ["project", `everyone in ${project}`],
          ["projectRole", `the role ${whole(call.name("role"))} of ${project}`],
          ["user", call.holder(call.text("body.accountId"))],
        ]);
        const instead = replacesAll(call.given)
          ? `, instead of ${nobody(call.names("seenBy"))}`
          : "";
        return `Show the filter ${withId(call, "filter", "id")} to ${who.get(call.text("body.type")) ?? ""}${instead}`;
      },
    }),
    before: sharedNow,
    mark: "sends",
    refusedFor: wrongShare,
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
          "renaming it where the name is taken",
          "failing where the name is taken"
        ),
        "body.permissionDetails.sharePermissions": bulkShares("seen by"),
        "body.permissionDetails.editPermissions": bulkShares(
          "changed by",
          (given) =>
            sharedProjectsAt("body.permissionDetails.sharePermissions")(given)
              .length
        ),
      },
      names: {
        dashboard: theDashboardName,
        editedBy: dashboardEditedBy(() => true, theDashboard),
        owner: dashboardOwner,
        projects: projectNames([
          "body.permissionDetails.sharePermissions",
          "body.permissionDetails.editPermissions",
        ]),
        seenBy: dashboardSharedWith(() => true, theDashboard),
      },
      people: ["body.changeOwnerDetails.newOwner"],
      said: [
        "body.action",
        "body.changeOwnerDetails.newOwner",
        "body.entityIds",
      ],
      says: (call) => {
        const owner = call.text("body.changeOwnerDetails.newOwner");
        const what = `the dashboard ${named(call.name("dashboard"), theDashboard(call.given), call.most)}`;
        const now = `now seen by ${nobody(call.names("seenBy"))}, changed by ${nobody(call.names("editedBy"))}`;
        return owner === ""
          ? `Share ${what} otherwise, ${now}`
          : `Give ${what} of ${whole(call.name("owner"))} to ${call.holder(owner)}, ${now}`;
      },
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { dashboard: theDashboard(given) },
          path: `${API}/dashboard/{dashboard}`,
        }),
      ["editPermissions", "owner", "sharePermissions"]
    ),
    mark: "sends",
    refusedFor: wrongBulk,
    why: "Changes who sees it, or gives it away.",
    without: { "body.extendAdminPermissions": ADMINS },
  },
  "api::change-filter-owner": {
    asks: asks({
      names: { filter: filterName("id"), owner: filterOwner },
      said: ["body.accountId", "id"],
      says: (call) =>
        `Give the filter ${withId(call, "filter", "id")} of ${whole(call.name("owner"))} to ${call.holder(call.text("body.accountId"))}. Only they or an admin can give it back`,
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { filter: idOf(given) },
          path: `${API}/filter/{filter}`,
        }),
      ["owner"]
    ),
    mark: "sends",
    why: "Gives it away.",
  },
  "api::copy-dashboard": {
    asks: asks({
      also: { "body.description": words("about"), ...seen() },
      names: { dashboard: dashboardName("id"), projects },
      said: ["body.name", "id"],
      says: ({ most, name, text }) =>
        `Copy the dashboard ${withId({ most, name, text }, "dashboard", "id")} as ${whole(text("body.name"))}`,
    }),
    mark: "sends",
    why: "The copy can be opened to others.",
    without: { extendAdminPermissions: ADMINS },
  },
  "api::create-dashboard": {
    asks: asks({
      also: { "body.description": words("about"), ...seen() },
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
        ...seen(),
      },
      names: { projects, scope: shareScope },
      said: ["body.name"],
      says: ({ name, text }) =>
        `Save the Jira filter ${whole(text("body.name"))}. Without its own shares it is shared by the person's default, now ${wholeId(name("scope"))}`,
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
      says: ({ most, name, names, text }) =>
        `Delete the dashboard ${withId({ most, name, text }, "dashboard", "id")}, open to ${nobody(names("seenBy"))}, perhaps for good: at most an admin can bring it back, for 60 days`,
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
      says: ({ most, name, names, text }) =>
        `Delete for good the filter ${withId({ most, name, text }, "filter", "id")} of ${whole(name("owner"))}, open to ${nobody(names("seenBy"))}. Boards and gadgets on it break`,
    }),
    mark: "sends",
    why: "Takes it from everyone who uses it, with no bin.",
  },
  "api::delete-share-permission": {
    asks: asks({
      names: { filter: filterName("id"), share: shareNow },
      said: ["id", "permissionId"],
      says: ({ most, name, text }) =>
        `No longer show the filter ${withId({ most, name, text }, "filter", "id")} to ${whole(name("share"))}`,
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
      says: ({ most, name, text }) =>
        `Take the gadget ${withId({ most, name, text }, "gadget", "gadgetId")} off the dashboard ${withId({ most, name, text }, "dashboard", "dashboardId")} for everyone. Its settings are lost`,
    }),
    mark: "sends",
    why: "Changes a dashboard others may have, and its settings are gone.",
  },
  "api::reset-columns": {
    asks: asks({
      names: { filter: filterName("id") },
      said: ["id"],
      says: ({ most, name, text }) =>
        `Put the columns of the filter ${withId({ most, name, text }, "filter", "id")} back to the default, for everyone who uses it`,
    }),
    before: columnsNow,
    mark: "sends",
    why: "Everyone who uses the filter sees its columns.",
  },
  "api::set-columns": {
    asks: asks({
      also: { "body.columns": columns },
      names: {
        fields: fieldNames(customColumns),
        filter: filterName("id"),
        dropped: columnsDropped,
      },
      said: ["id"],
      says: (call) =>
        `Set the columns of the filter ${withId(call, "filter", "id")} for everyone who uses it${takingAway(call)}`,
    }),
    before: columnsNow,
    mark: "sends",
    refusedFor: (given) =>
      has("columns")(given)
        ? unsaidColumns(given)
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
        return `Show every new filter and dashboard of the person to ${who} (${scope}), now ${wholeId(name("scope"))}`;
      },
    }),
    before: kept(
      (at) =>
        at.send({ method: "GET", path: `${API}/filter/defaultShareScope` }),
      ["scope"]
    ),
    mark: "sends",
    why: "Decides who sees what the person makes later.",
  },
  "api::update-dashboard": {
    asks: asks({
      also: { "body.description": words("about"), ...seen("then ") },
      names: {
        dashboard: dashboardName("id"),
        editedBy: dashboardEditedBy(),
        projects,
        seenBy: dashboardSharedWith(),
      },
      said: ["body.name", "id"],
      says: ({ given, most, name, names, text }) =>
        `Replace the dashboard ${withId({ most, name, text }, "dashboard", "id")}, seen by ${nobody(names("seenBy"))}, changed by ${nobody(names("editedBy"))}, named ${whole(text("body.name"))}${valueAt(given, "body", "description") === undefined ? ", keeping its description" : ""}`,
    }),
    before: dashboardNow,
    filled: sameDashboard,
    mark: "sends",
    why: "Changes it for everyone who has it, and who that is.",
    without: { extendAdminPermissions: ADMINS },
  },
  "api::update-filter": {
    asks: asks({
      also: {
        "body.description": words("about"),
        "body.jql": exact("finding"),
        ...seen("then "),
      },
      names: {
        editedBy: filterEditedBy(has("editPermissions")),
        filter: filterName("id"),
        projects,
        seenBy: filterSharedWith(has("sharePermissions")),
      },
      said: ["body.name", "id"],
      says: ({ given, most, name, names, text }) => {
        const now = [
          has("sharePermissions")(given) &&
            `now seen by ${nobody(names("seenBy"))}`,
          has("editPermissions")(given) &&
            `changed by ${nobody(names("editedBy"))}`,
        ].filter((part) => part !== false);
        const keepsRest = RESTS.some((field) => !has(field)(given));
        const isShort = most < ROOM;
        const rest = isShort ? "rest kept" : "keeping the rest";
        return [
          `Change ${isShort ? "filter" : "the filter"} ${withId({ most, name, text }, "filter", "id")} for ${isShort ? "all" : "everyone"}, named ${whole(text("body.name"))}`,
          ...now,
          ...(keepsRest ? [rest] : []),
        ].join(", ");
      },
    }),
    before: filterWithEditors,
    filled: sameFilter,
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
      says: ({ most, name, text }) =>
        `Change the gadget ${withId({ most, name, text }, "gadget", "gadgetId")} on the dashboard ${withId({ most, name, text }, "dashboard", "dashboardId")}, for everyone who sees it`,
    }),
    before: keptOf(
      (at, given) =>
        at.send({
          method: "GET",
          params: { dashboard: idOf(given, "dashboardId") },
          path: `${API}/dashboard/{dashboard}/gadget`,
        }),
      "gadgets",
      (gadget, given) => textAt(gadget, "id") === idOf(given, "gadgetId"),
      ["color", "title"]
    ),
    mark: "sends",
    refusedFor: changesNothing(GADGET),
    why: "Changes a dashboard others may have.",
    without: { "body.position": NO_PLACE },
  },
};
