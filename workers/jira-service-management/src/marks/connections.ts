// Integrations and syncs, the part a line can say: their name, whose they are, whether they are on,
// which alerts they pass on, and the order of their actions. What holds a key or a free form is in
// unshowable.ts, and always refuses.
import { either, exact, listAt, textAt, whole } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";

import { idOf, kept } from "../before.ts";
import { changesNothing, lacks } from "../lacks.ts";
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
import { calledWithId, named, withId } from "../shows/named.ts";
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
  "body.teamId": calledWithId("given to the team", "team"),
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

/**
 * A move of one action beside another. Atlassian: "in the next order of the given successor", which
 * can be either side, and nothing of where one goes without.
 */
const moved = (call: LineOf<"action" | "successor">, what: string) =>
  `Move the ${what} ${named(call.name("action"), call.text("id"), call.most)} next to ${named(call.name("successor"), call.text("body.successorId"), call.most)}, before or after it: Atlassian does not say which,`;
const beside = lacks(
  "body.successorId",
  "has to say beside which: Atlassian does not say where one goes without it"
);

/** Atlassian documents of an update too that `enabled` is false when it is left out. */
const changesConnection = (given: Given) =>
  changesNothing(connection)(given) ??
  lacks(
    "body.enabled",
    "has to say whether it is on, as it is or not: left out, it may be switched off"
  )(given);

const FIRST = "The first that fits an alarm is the one that runs.";

export const connections: DeskMarks = {
  "ops::integration-outgoing-filters-update": {
    asks: asks({
      also: { "body.conditions": filter },
      names: { integration: integrationName("integrationId") },
      said: ["body.conditionMatchType", "integrationId"],
      says: (call) =>
        call.text("body.conditionMatchType") === "match-all"
          ? `Have the integration ${withId(call, "integration", "integrationId")} pass on EVERY alert`
          : `Have the integration ${withId(call, "integration", "integrationId")} pass on, instead of what it passes on now, only alerts where ${call.text("body.conditionMatchType") === "match-any-condition" ? "one of these holds" : "all of these hold"}; others are not passed on`,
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
      says: (call) =>
        `${moved(call, "action")} in the integration ${withId(call, "integration", "integrationId")}. The first that fits an alarm runs`,
    }),
    mark: "sends",
    refusedFor: beside,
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
      says: (call) =>
        `${moved(call, "group of actions")} in the sync ${withId(call, "sync", "syncId")}`,
    }),
    mark: "sends",
    refusedFor: beside,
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
      says: (call) =>
        `${moved(call, "action")} in the sync ${withId(call, "sync", "syncId")}`,
    }),
    mark: "sends",
    refusedFor: beside,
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
        `Change ${ofWhom(call, `the integration ${withId(call, "integration", "id")}`)}. ${REPLACES}`,
    }),
    before: connectionNow("/integrations/{thing}"),
    mark: "sends",
    refusedFor: changesConnection,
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
        `Change ${ofWhom(call, `the sync ${withId(call, "sync", "id")} of alerts with a project's issues`)}. ${REPLACES}`,
    }),
    before: connectionNow("/syncs/{thing}"),
    mark: "sends",
    refusedFor: changesConnection,
    why: "Switched off, alerts and issues no longer follow each other.",
    without: {
      "body.description": UNREAD,
      "body.properties": "they are a free form no line can hold",
    },
  },
};
