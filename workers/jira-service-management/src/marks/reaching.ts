// How the account itself is told of an alarm: its own addresses and rules. A team relies on
// reaching whoever is on call, so these ask too: what silences an alarm is never only one's own.
import {
  either,
  exact,
  exactList,
  shownId,
  textAt,
  textsAt,
  valueAt,
  whole,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";

import { idOf, kept } from "../before.ts";
import { changesNothing, lacks } from "../lacks.ts";
import { rulePartsDropped, unsaid } from "../names/dropped.ts";
import { contactNow, ownRuleName, scheduleNames } from "../names/ops.ts";
import { asks } from "../names/reads.ts";
import {
  ROOM,
  eachNamed,
  insteadOf,
  noLonger,
  withId,
} from "../shows/named.ts";
import { again, criteria, ownSteps, reachedAt } from "../shows/ops.ts";
import { onlyIn } from "../shows/when.ts";
import { OPS } from "../site.ts";
import type { DeskMarks } from "./refusing.ts";

const contact = { contact: contactNow };
const theContact = ({ name }: Pick<LineOf<"contact">, "name">) =>
  `this account's own contact ${whole(name("contact"))}`;

const contactKept = (...fields: readonly string[]) =>
  kept(
    (at, given) =>
      at.send({
        method: "GET",
        params: { contact: idOf(given) },
        path: `${OPS}/users/contacts/{contact}`,
      }),
    fields
  );

const inSchedules: Show = (value, { given, most, names }) =>
  Array.isArray(value) && value.length === names("schedules").length
    ? `for the schedules ${eachNamed(textsAt(given, "body", "schedules"), names("schedules"), most) || "none"}`
    : undefined;

const RULE = {
  "body.actionType": exact("on"),
  "body.criteria": criteria,
  "body.enabled": either("switched on", "SWITCHED OFF"),
  "body.notificationTime": exactList("told ahead"),
  "body.order": exact("at the place"),
  "body.repeat": again,
  "body.schedules": inSchedules,
  "body.steps": ownSteps,
  "body.timeRestriction": onlyIn,
} satisfies Readonly<Record<string, Show>>;

const STEP = {
  "body.contact": reachedAt,
  "body.enabled": either("switched on", "SWITCHED OFF"),
  "body.sendAfter": exact("after minutes"),
} satisfies Readonly<Record<string, Show>>;

/** Atlassian wants the name with every change; one that stays says nothing. */
const renamed: Show = (value, call) =>
  value === call.name("rule") ? "" : exact("called")(value, call);

const theRule = (
  call: Pick<LineOf<"rule">, "most" | "name" | "text">,
  field: string
) => `this account's own alarm rule ${withId(call, "rule", field)}`;

const RELIED_ON = "A team relies on reaching whoever is on call.";
/** Of whom is on call, not of alerts: such a rule has schedules, and no criteria. */
const OF_SCHEDULES = new Set(["schedule-end", "schedule-start"]);
/** Atlassian takes a rule without criteria for every alert, and the person has to read that. */
const everyAlert = (given: Given) =>
  valueAt(given, "body", "criteria") === undefined &&
  !OF_SCHEDULES.has(textAt(given, "body", "actionType") ?? "");
const ONLY_FIRST = "The first that fits counts";
/** The same where a line that changes a rule has no more room. */
const onlyFirst = ({ most }: Pick<LineOf<string>, "most">) =>
  most < ROOM ? "First fit counts" : ONLY_FIRST;

export const reaching: DeskMarks = {
  "ops::activate": {
    asks: asks({
      names: contact,
      said: ["id"],
      says: (call) => `Use ${theContact(call)} for alarms again`,
    }),
    before: contactKept("status"),
    mark: "sends",
    why: RELIED_ON,
  },
  "ops::contacts-create": {
    asks: asks({
      said: ["body.method", "body.to"],
      says: ({ text }) =>
        `Have this account also reached by ${whole(text("body.method"))} at ${whole(text("body.to"))}. A code may be sent there, and whoever has it gets the alarms`,
    }),
    mark: "sends",
    refusedFor: lacks("body.to", "has to be the address or number"),
    why: "Something is sent there, and it may be somebody else's.",
  },
  "ops::create-notification-rule": {
    asks: asks({
      also: RULE,
      names: { schedules: scheduleNames },
      said: ["body.name"],
      says: ({ given, text }) =>
        `Add this account's own alarm rule ${whole(text("body.name"))}${everyAlert(given) ? ", for EVERY alert" : ""}. ${ONLY_FIRST}: it can SILENCE another`,
    }),
    mark: "sends",
    why: RELIED_ON,
  },
  "ops::create-notification-rule-step": {
    asks: asks({
      also: STEP,
      names: { rule: ownRuleName("ruleId") },
      said: ["ruleId"],
      says: (call) => `Add a step to ${theRule(call, "ruleId")}`,
    }),
    mark: "sends",
    why: RELIED_ON,
  },
  "ops::deactivate": {
    asks: asks({
      names: contact,
      said: ["id"],
      says: (call) =>
        `SILENCES ${theContact(call)}: no alarm reaches it any more`,
    }),
    before: contactKept("status"),
    mark: "sends",
    why: RELIED_ON,
  },
  "ops::update-1": {
    asks: asks({
      names: contact,
      said: ["body.to", "id"],
      says: (call) =>
        `Change ${theContact(call)} to ${whole(call.text("body.to"))}. Whoever has that gets the alarms`,
    }),
    before: contactKept("method", "to"),
    mark: "sends",
    refusedFor: lacks("body.to", "has to be the new address"),
    why: "Something is sent there, and it may be somebody else's.",
  },
  "ops::update-notification-rule": {
    asks: asks({
      also: { ...RULE, "body.name": renamed },
      names: {
        rule: ownRuleName(),
        schedules: scheduleNames,
        // Last, so that what the call is about is held first.
        dropped: rulePartsDropped,
      },
      said: ["id"],
      says: (call) =>
        `Change ${theRule(call, "id")}${insteadOf(call, { "body.criteria": "conditions", "body.timeRestriction": "hours" }, "it may stay silent for others")}${noLonger(call, "with", "schedules")}. ${onlyFirst(call)}`,
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { rule: idOf(given) },
          path: `${OPS}/notification-rules/{rule}`,
        }),
      [
        "actionType",
        "criteria",
        "enabled",
        "name",
        "notificationTime",
        "order",
        "repeat",
        "schedules",
        "steps",
        "timeRestriction",
      ]
    ),
    mark: "sends",
    refusedFor: (given) =>
      everyAlert(given)
        ? "body.criteria has to be given, as they are or others: Atlassian documents EVERY alert otherwise"
        : unsaid(rulePartsDropped)(given),
    why: RELIED_ON,
  },
  "ops::update-notification-rule-step": {
    asks: asks({
      also: STEP,
      names: { rule: ownRuleName("ruleId") },
      said: ["id", "ruleId"],
      says: (call) =>
        `Change the step ${shownId(call.text("id"))} of ${theRule(call, "ruleId")}`,
    }),
    before: kept(
      (at, given) =>
        at.send({
          method: "GET",
          params: { rule: idOf(given, "ruleId"), step: idOf(given) },
          path: `${OPS}/notification-rules/{rule}/steps/{step}`,
        }),
      ["contact", "enabled", "sendAfter"]
    ),
    mark: "sends",
    refusedFor: changesNothing(STEP),
    why: RELIED_ON,
  },
};
