// Integrations and syncs, the part a line can say: their name, whose they are, whether they are on,
// which alerts they pass on, and the order of their actions. What holds a key or a free form is in
// unshowable.ts, and always refuses.
import { calledAs, either, exact, listAt, textAt, whole } from "atlassian";
import type { LineOf, Show } from "atlassian";

import { idOf, kept } from "../before.ts";
import { changesNothing } from "../lacks.ts";
import {
  integrationActions,
  integrationName,
  ownerNow,
  syncActions,
  syncGroups,
  syncName,
  teamName,
} from "../names/ops.ts";
import { asks } from "../names/reads.ts";
import { conditions } from "../shows/ops.ts";
import { OPS } from "../site.ts";
import type { DeskMarks } from "./refusing.ts";

const OWNER =
  'Whose it is now: the team Ops, by the team\'s name, or "the whole site" when it has none.';

const UNREAD =
  "Atlassian does not answer what it was, so it could not be put back";
const connection = {
  "body.enabled": either("switched on", "SWITCHED OFF"),
  "body.name": exact("called"),
  "body.teamId": calledAs("given to the team", "team"),
} satisfies Readonly<Record<string, Show>>;

/** An integration or a sync by its name, and whose it is: EVERY team's when it has none. */
const ofWhom = ({ name }: Pick<LineOf<"owner">, "name">, what: string) =>
  name("owner") === "the whole site"
    ? `${what} of the WHOLE SITE`
    : `${what} of ${whole(name("owner"))}`;

const connectionNow = (path: string) =>
  kept(
    (at, given) =>
      at.send({
        method: "GET",
        params: { thing: idOf(given) },
        path: `${OPS}${path}`,
      }),
    ["enabled", "name", "teamId"]
  );

const REPLACES = "Alarms and tickets go through it, or no longer do";

const filter: Show = (value, { given }) => {
  const how = textAt(given, "body", "conditionMatchType") ?? "";
  return how === "match-all" ? undefined : conditions(value, how);
};

/** A move of one action before another, or to the end. */
const moved = (
  action: string,
  successor: string,
  hasOne: boolean,
  what: string
) =>
  `Move the ${what} ${whole(action)} ${hasOne ? `before ${whole(successor)}` : "to the end"}`;

const FIRST = "The first that fits an alarm is the one that runs.";

export const connections: DeskMarks = {
  "ops::integration-outgoing-filters-update": {
    asks: asks({
      also: { "body.conditions": filter },
      names: { integration: integrationName("integrationId") },
      said: ["body.conditionMatchType", "integrationId"],
      says: (call) =>
        call.text("body.conditionMatchType") === "match-all"
          ? `Have the integration ${whole(call.name("integration"))} pass on EVERY alert`
          : `Have the integration ${whole(call.name("integration"))} pass on only alerts where ${call.text("body.conditionMatchType") === "match-any-condition" ? "one of these holds" : "all of these hold"}`,
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { integration: idOf(given, "integrationId") },
          path: `${OPS}/integrations/{integration}/outgoing/alert-filter/main`,
        }),
      ["conditionMatchType", "conditions"]
    ),
    mark: "sends",
    refusedFor: (given) => {
      const isAll = textAt(given, "body", "conditionMatchType") === "match-all";
      if (textAt(given, "body", "conditionMatchType") === undefined) {
        return "body.conditionMatchType has to say which alerts pass";
      }
      return isAll === (listAt(given, "body", "conditions").length === 0)
        ? undefined
        : "body.conditions goes with match-any-condition and match-all-conditions, and only with them";
    },
    why: "Others hear of an alert through it, or no longer do.",
  },
  "ops::reorder": {
    asks: asks({
      names: {
        action: integrationActions.action,
        integration: integrationName("integrationId"),
        successor: integrationActions.successor,
      },
      said: ["body.successorId", "id", "integrationId"],
      says: ({ name, text }) =>
        `${moved(name("action"), name("successor"), text("body.successorId") !== "", "action")} in the integration ${whole(name("integration"))}. The first that fits an alarm runs`,
    }),
    mark: "sends",
    why: FIRST,
  },
  "ops::reorder-1": {
    asks: asks({
      names: {
        action: syncGroups.action,
        successor: syncGroups.successor,
        sync: syncName("syncId"),
      },
      said: ["body.successorId", "id", "syncId"],
      says: ({ name }) =>
        `${moved(name("action"), name("successor"), true, "group of actions")} in the sync ${whole(name("sync"))}`,
    }),
    mark: "sends",
    why: FIRST,
  },
  "ops::sync-actions-reorder": {
    asks: asks({
      names: {
        action: syncActions.action,
        successor: syncActions.successor,
        sync: syncName("syncId"),
      },
      said: ["body.successorId", "id", "syncId"],
      says: ({ name, text }) =>
        `${moved(name("action"), name("successor"), text("body.successorId") !== "", "action")} in the sync ${whole(name("sync"))}`,
    }),
    mark: "sends",
    why: FIRST,
  },
  "ops::update-2": {
    asks: asks({
      also: connection,
      names: {
        integration: integrationName("id"),
        owner: ownerNow("/integrations/{thing}", OWNER),
        team: teamName("body.teamId"),
      },
      said: ["id"],
      says: (call) =>
        `Change ${ofWhom(call, `the integration ${whole(call.name("integration"))}`)}. ${REPLACES}`,
    }),
    before: connectionNow("/integrations/{thing}"),
    mark: "sends",
    refusedFor: changesNothing(connection),
    why: "Switched off, its alarms no longer come or go.",
    without: {
      "body.description": UNREAD,
      "body.typeSpecificProperties":
        "they can hold a key, which is not taken in clear",
    },
  },
  "ops::update-sync": {
    asks: asks({
      also: connection,
      names: {
        owner: ownerNow("/syncs/{thing}", OWNER),
        sync: syncName("id"),
        team: teamName("body.teamId"),
      },
      said: ["id"],
      says: (call) =>
        `Change ${ofWhom(call, `the sync ${whole(call.name("sync"))} of alerts with a project's issues`)}. ${REPLACES}`,
    }),
    before: connectionNow("/syncs/{thing}"),
    mark: "sends",
    refusedFor: changesNothing(connection),
    why: "Switched off, alerts and issues no longer follow each other.",
    without: {
      "body.description": UNREAD,
      "body.properties": "they are a free form no line can hold",
    },
  },
};
