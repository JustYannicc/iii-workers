// Alerts. Creating, reopening, unacknowledging, assigning, escalating and adding somebody can call
// a person at night; acknowledging, snoozing and closing stop the calls, for everyone. The line
// says which of the two it is, first.
// https://support.atlassian.com/jira-service-management-cloud/docs/the-alert-notification-flow/
import {
  exact,
  exactList,
  listAt,
  quoted,
  textsAt,
  valueAt,
  whole,
  wholeList,
  words,
} from "atlassian";
import type { LineOf, Show } from "atlassian";
import { Effect } from "effect";

import { idOf, kept } from "../before.ts";
import { lacks } from "../lacks.ts";
import {
  alertName,
  escalationOfAlert,
  noteAt,
  noteNow,
  priorityNow,
  theirNames,
} from "../names/ops.ts";
import { asks } from "../names/reads.ts";
import { files } from "../shows/files.ts";
import { properties, whom } from "../shows/ops.ts";
import { OPS } from "../site.ts";
import type { DeskMarks } from "./refusing.ts";

const alert = { alert: alertName() };
const theAlert = ({ most, name }: Pick<LineOf<"alert">, "most" | "name">) =>
  `the alert ${quoted(name("alert"), most)}`;

/** Those of `fields` an alert has now, to put back. */
const alertNow = (...fields: readonly string[]) =>
  kept(
    (at, given) =>
      at.send({
        method: "GET",
        params: { alert: idOf(given) },
        path: `${OPS}/alerts/{alert}`,
      }),
    fields
  );

const RESPONDERS = "body.responders";
const VISIBLE = "body.visibleTo";
const raised = {
  [RESPONDERS]: whom("CALLS"),
  "body.actions": exactList("with the buttons"),
  "body.alias": exact("known as"),
  "body.description": words("saying"),
  "body.entity": exact("about"),
  "body.extraProperties": properties,
  "body.note": words("with the note"),
  "body.priority": exact("priority"),
  "body.source": exact("from"),
  "body.tags": exactList("tagged"),
  [VISIBLE]: whom("shown to", RESPONDERS),
} satisfies Readonly<Record<string, Show>>;

/** Atlassian names a service by an address, and no function here reads what it is called. */
const UNNAMED =
  "Atlassian gives a service by an address that says nothing, and no way to read its name";

/** Everyone who follows an alert hears of it. */
const HEARD = "Those called about it hear of it.";

export const alerts: DeskMarks = {
  "ops::ack-alert": {
    asks: asks({
      names: alert,
      said: ["id"],
      says: (call) =>
        `SILENCES ${theAlert(call)}: acknowledge it in the person's name. It is theirs from then on, and nobody further is called`,
    }),
    mark: "sends",
    why: "Its escalations stop, and the others see who has it.",
  },
  "ops::add-alert-note": {
    asks: asks({
      also: { "body.note": words("saying") },
      names: alert,
      said: ["id"],
      says: (call) => `Add a note to ${theAlert(call)}`,
    }),
    mark: "sends",
    why: HEARD,
  },
  "ops::add-attachment": {
    asks: asks({
      also: { files },
      names: { alert: alertName("alertId") },
      said: ["alertId"],
      says: (call) =>
        `Attach to ${theAlert(call)}, for everyone who sees it, unseen here`,
    }),
    mark: "sends",
    refusedFor: lacks("files", "has to hold a file"),
    why: "Everyone who sees the alert can open the file.",
  },
  "ops::add-extra-property-to-alert": {
    asks: asks({
      also: { "body.extraProperties": properties },
      names: alert,
      said: ["id"],
      says: (call) => `Put details on ${theAlert(call)}. Rules can act on them`,
    }),
    mark: "sends",
    refusedFor: lacks("body.extraProperties", "has to hold one"),
    why: "Others read them, and policies and rules act on them.",
  },
  "ops::add-responder": {
    asks: asks({
      also: { body: whom("CALLS") },
      names: { ...alert, whom: theirNames("body") },
      said: ["id"],
      says: (call) =>
        `Bring somebody into ${theAlert(call)}, at any hour, until it is acknowledged`,
    }),
    mark: "sends",
    why: "Somebody is called, at any hour.",
  },
  "ops::add-services": {
    mark: "sends",
    refuses: UNNAMED,
    route: "The person, in Jira.",
    why: "Tells others which services an alert is about.",
  },
  "ops::add-tags": {
    asks: asks({
      names: alert,
      said: ["body.tags", "id"],
      says: (call) =>
        `Tag ${theAlert(call)} ${wholeList(textsAt(call.given, "body", "tags"))}. Rules can act on tags`,
    }),
    mark: "sends",
    refusedFor: lacks("body.tags", "has to hold one"),
    why: "Policies and rules act on them, and can call or silence.",
  },
  "ops::assign-alert": {
    asks: asks({
      names: alert,
      said: ["body.accountId", "id"],
      says: (call) =>
        `Give ${theAlert(call)} to ${whole(call.person(call.text("body.accountId")))}. They are TOLD, at any hour, and it is theirs from then on`,
    }),
    mark: "sends",
    refusedFor: lacks("body.accountId", "has to name whom"),
    why: "The person is told that they have it.",
  },
  "ops::close-alert": {
    asks: asks({
      names: alert,
      said: ["id"],
      says: (call) =>
        `SILENCES ${theAlert(call)} for everyone: close it. Nobody is called about it any more`,
    }),
    mark: "sends",
    why: "Nobody is called about it any more.",
  },
  "ops::create-alert": {
    asks: asks({
      also: raised,
      names: { whom: theirNames(RESPONDERS, VISIBLE) },
      said: ["body.message"],
      says: ({ given, most, text }) =>
        `Raise the alert ${quoted(text("body.message"), most)}${valueAt(given, "body", "responders") === undefined ? ". CALLS whoever this site's own rules say" : ""}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.message", "has to say what is wrong")(given) ??
      (valueAt(given, "body", "responders") !== undefined &&
      listAt(given, "body", "responders").length === 0
        ? "body.responders has to name somebody, or be left out for the site's own rules"
        : undefined),
    why: "Somebody is called, at any hour.",
    without: { "body.services": UNNAMED },
  },
  "ops::escalate-alert": {
    asks: asks({
      names: { ...alert, escalation: escalationOfAlert },
      said: ["body.escalationId", "id"],
      says: (call) =>
        `CALLS the next in the escalation ${whole(call.name("escalation"))} about ${theAlert(call)}`,
    }),
    mark: "sends",
    why: "Somebody further is called, at any hour.",
  },
  "ops::execute-alert-action": {
    asks: asks({
      names: alert,
      said: ["body.actionName", "id"],
      says: (call) =>
        `Press ${whole(call.text("body.actionName"))} on ${theAlert(call)}. It starts whatever this site's admins put behind that button, which nobody can see from here`,
    }),
    mark: "sends",
    refusedFor: lacks("body.actionName", "has to name the button"),
    why: "What the button does can reach other systems.",
  },
  "ops::snooze-alert": {
    asks: asks({
      names: alert,
      said: ["body.endTime", "id"],
      says: (call) =>
        `SILENCES ${theAlert(call)} for everyone until ${whole(call.text("body.endTime"))}`,
    }),
    before: alertNow("snoozed", "snoozedUntil"),
    mark: "sends",
    why: "Nobody is called about it until then.",
  },
  "ops::unack-alert": {
    asks: asks({
      names: alert,
      said: ["id"],
      says: (call) =>
        `CALLS everyone ${theAlert(call)} goes to, from the start again: take back that somebody has it`,
    }),
    mark: "sends",
    why: "Those it goes to are called again, at any hour.",
  },
  "ops::update-alert-description": {
    asks: asks({
      also: { "body.description": words("to say") },
      names: alert,
      said: ["id"],
      says: (call) => `Replace the description of ${theAlert(call)}`,
    }),
    before: alertNow("description"),
    mark: "sends",
    refusedFor: (given) =>
      valueAt(given, "body", "description") === undefined
        ? "body.description has to be the whole new text"
        : undefined,
    why: "Those called about it read it.",
  },
  "ops::update-alert-message": {
    asks: asks({
      also: { "body.message": words("to say") },
      names: alert,
      said: ["id"],
      says: (call) => `Change what ${theAlert(call)} is called`,
    }),
    before: alertNow("message"),
    mark: "sends",
    why: "Those called about it know it by that.",
  },
  "ops::update-alert-note": {
    asks: asks({
      also: { "body.note": words("to say") },
      names: { alert: alertName("alertId"), note: noteNow },
      said: ["alertId", "id"],
      says: (call) =>
        `Change the note ${quoted(call.name("note"), call.most)} on ${theAlert(call)}`,
    }),
    before: (given, at) =>
      noteAt(given, at).pipe(Effect.map((note) => ({ note: note ?? null }))),
    mark: "sends",
    why: "Those called about the alert read it.",
  },
  "ops::update-alert-priority": {
    asks: asks({
      names: { ...alert, now: priorityNow },
      said: ["body.priority", "id"],
      says: (call) =>
        `Change the priority of ${theAlert(call)} from ${whole(call.name("now"))} to ${whole(call.text("body.priority"))}. Rules can CALL or SILENCE by it`,
    }),
    before: alertNow("priority"),
    mark: "sends",
    why: "Rules decide by it whom an alert calls, and how.",
  },
};
