// Who is on call and who is called next, one team's: asked about, since a wrong change shows only
// when an alarm reaches nobody. The line says NOBODY, SILENCES and SWITCHED OFF in capitals. What
// reaches every team is in everyone.ts, and always refuses.
import {
  calledAs,
  either,
  exact,
  exactList,
  listAt,
  quoted,
  textAt,
  textsAt,
  valueAt,
  whole,
  wholeList,
  words,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";

import { idOf, kept, keptOf } from "../before.ts";
import { changesNothing, lacks } from "../lacks.ts";
import {
  escalationName,
  forwardingNow,
  heartbeatThere,
  maintenanceName,
  overrideNow,
  placeNow,
  policyName,
  rotationName,
  rotationNames,
  routingRuleName,
  scheduleName,
  switchedNow,
  teamName,
  theirNames,
  turnsNow,
} from "../names/ops.ts";
import { asks, idsAt } from "../names/reads.ts";
import {
  criteria,
  onlyIn,
  startingOver,
  steps,
  switched,
  whom,
} from "../shows/ops.ts";
import { OPS } from "../site.ts";
import type { DeskMarks } from "./refusing.ts";

const ON = either("switched on", "SWITCHED OFF");

const theTeam = ({ name }: Pick<LineOf<"team">, "name">) =>
  `the team ${whole(name("team"))}`;
const theSchedule = ({ name }: Pick<LineOf<"schedule">, "name">) =>
  `the schedule ${whole(name("schedule"))}`;
const until = ({ text }: Pick<LineOf<string>, "text">) =>
  `from ${whole(text("body.startDate"))} until ${whole(text("body.endDate"))}`;
const nobodyOr = (name: string) => (name === "nobody" ? "NOBODY" : whole(name));

/** Those of `fields` a thing of Operations has now, by where it stands and the ids that say which. */
const now = (
  path: string,
  ids: Readonly<Record<string, string>>,
  fields: readonly string[]
) =>
  kept(
    (at, given) =>
      at.send({
        method: "GET",
        params: idsAt(given, ids),
        path: `${OPS}${path}`,
      }),
    fields
  );

const FORWARDED = ["body.fromUserId", "body.toUserId"];
const DATES = ["body.endDate", "body.startDate"];
const fromTo = ({ person, text }: Pick<LineOf<string>, "person" | "text">) =>
  `${whole(person(text("body.fromUserId")))} to ${whole(person(text("body.toUserId")))}`;

/** An override that puts nobody on call takes no id, and one that puts somebody there needs it. */
const wrongResponder = (given: Given) =>
  (textAt(given, "body", "responder", "type") === "user") ===
  (textAt(given, "body", "responder", "id") !== undefined)
    ? undefined
    : "body.responder needs an id for a user, and none for noone";
const onRotations: Show = (value, { names }) => {
  if (value === null) {
    return "in every rotation";
  }
  return Array.isArray(value) && value.length === names("rotations").length
    ? `only in the rotations ${wholeList(names("rotations"))}`
    : undefined;
};
const override = {
  "body.responder": whom("on call"),
  "body.rotationIds": onRotations,
} satisfies Readonly<Record<string, Show>>;

const schedule = {
  "body.description": words("about"),
  "body.enabled": ON,
  "body.name": exact("called"),
  "body.teamId": calledAs("for the team", "team"),
  "body.timezone": exact("in the time zone"),
} satisfies Readonly<Record<string, Show>>;
const { "body.name": _named, ...unnamed } = schedule;
const ROTATIONS =
  "a list replaces them all, and no line holds it; jira-service-management::ops::create-rotation and ::update-rotation take one each";

const rotation = {
  "body.endDate": exact("until"),
  "body.length": exact("length"),
  "body.name": exact("called"),
  "body.participants": whom("taking turns"),
  "body.startDate": exact("from"),
  "body.timeRestriction": onlyIn,
  "body.type": exact("turns"),
} satisfies Readonly<Record<string, Show>>;

const escalation = {
  "body.description": words("about"),
  "body.enabled": ON,
  "body.repeat": startingOver,
  "body.rules": steps,
} satisfies Readonly<Record<string, Show>>;

const routing = {
  "body.criteria": criteria,
  "body.name": exact("called"),
  "body.notify": whom("CALLS"),
  "body.order": exact("at the place"),
  "body.timeRestriction": onlyIn,
  "body.timezone": exact("in the time zone"),
} satisfies Readonly<Record<string, Show>>;

const heartbeat = {
  "body.alertMessage": words("alarm"),
  "body.alertPriority": exact("priority"),
  "body.alertTags": exactList("tagged"),
  "body.description": words("about"),
  "body.enabled": ON,
  "body.interval": exact("every"),
  "body.intervalUnit": exact("counted in"),
} satisfies Readonly<Record<string, Show>>;
const {
  "body.interval": _every,
  "body.intervalUnit": _unit,
  ...beat
} = heartbeat;

const pings: DeskMarks[string] = {
  asks: asks({
    names: { heartbeat: heartbeatThere, team: teamName() },
    said: ["name", "teamId"],
    says: (call) =>
      `SILENCES the alarm of the heartbeat ${whole(call.name("heartbeat"))} of ${theTeam(call)}: say that this system is alive. A DEAD system then looks alive`,
  }),
  mark: "sends",
  refusedFor: (given) =>
    textAt(given, "name") === textAt(given, "names", "heartbeat")
      ? undefined
      : "names.heartbeat has to be the heartbeat's name, as name has it",
  why: "Nobody is called about a system that is said to be alive.",
};

const maintenance = {
  "body.description": words("because"),
  "body.rules": switched,
} satisfies Readonly<Record<string, Show>>;
/** Ahead of a line that switches something off: its alarms do not come. */
const silencing = (given: Given) =>
  listAt(given, "body", "rules").some(
    (rule) => textAt(rule, "state") === "disabled"
  )
    ? "SILENCES what it switches off. "
    : "";
const theMaintenance = (call: LineOf<"maintenance">) =>
  call.name("maintenance") === ""
    ? "the maintenance without a description"
    : `the maintenance ${quoted(call.name("maintenance"), call.most)}`;

const policy = { policy: policyName, team: teamName() };
const POLICY = { policy: "policyId", team: "teamId" };
const thePolicy = (call: LineOf<"policy" | "team">) =>
  `the policy ${whole(call.name("policy"))} of ${theTeam(call)}`;
const POLICY_DOES = "It can change, delay or SILENCE the team's alarms";
const policyNow = now("/teams/{team}/policies/{policy}", POLICY, [
  "enabled",
  "order",
]);

const ONE_TEAM = "Who hears a team's alarms, and when, follows from it.";

export const onCall: DeskMarks = {
  "ops::cancel-team-maintenance": {
    asks: asks({
      names: { maintenance: maintenanceName, team: teamName() },
      said: ["id", "teamId"],
      says: (call) =>
        `End now, for good, ${theMaintenance(call)} of ${theTeam(call)}: what it switched off works again, and its alarms come`,
    }),
    mark: "sends",
    why: ONE_TEAM,
  },
  "ops::change-routing-rule-order": {
    asks: asks({
      names: {
        place: placeNow("/teams/{team}/routing-rules/{rule}", {
          rule: "id",
          team: "teamId",
        }),
        rule: routingRuleName,
        team: teamName(),
      },
      said: ["body.order", "id", "teamId"],
      says: (call) =>
        `Move the routing rule ${whole(call.name("rule"))} of ${theTeam(call)} from place ${call.name("place")} to ${call.text("body.order")}: the first that fits an alarm decides whom it CALLS`,
    }),
    before: now(
      "/teams/{team}/routing-rules/{rule}",
      { rule: "id", team: "teamId" },
      ["order"]
    ),
    mark: "sends",
    why: ONE_TEAM,
  },
  "ops::create-escalation": {
    asks: asks({
      also: escalation,
      names: { team: teamName(), whom: theirNames("body.rules.recipient") },
      said: ["body.name", "teamId"],
      says: (call) =>
        `Add the escalation ${whole(call.text("body.name"))} to ${theTeam(call)}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.rules", "has to hold a step"),
    why: ONE_TEAM,
  },
  "ops::create-forwarding": {
    asks: asks({
      people: FORWARDED,
      said: [...DATES, ...FORWARDED],
      says: (call) => `Send every alarm of ${fromTo(call)}, ${until(call)}`,
    }),
    mark: "sends",
    why: "One person is no longer called, and another is.",
  },
  "ops::create-heartbeat": {
    asks: asks({
      also: beat,
      names: { team: teamName() },
      said: ["body.interval", "body.intervalUnit", "body.name", "teamId"],
      says: (call) =>
        `Add the heartbeat ${whole(call.text("body.name"))} to ${theTeam(call)}: it raises an alarm when a system is quiet for ${call.text("body.interval")} ${call.text("body.intervalUnit")}`,
    }),
    mark: "sends",
    why: "The team is called when the system goes quiet.",
  },
  "ops::create-override": {
    asks: asks({
      also: override,
      names: {
        rotations: rotationNames,
        schedule: scheduleName(),
        whom: theirNames("body.responder"),
      },
      said: [...DATES, "scheduleId"],
      says: (call) =>
        `Change for a while who is on call in ${theSchedule(call)}, ${until(call)}`,
    }),
    mark: "sends",
    refusedFor: wrongResponder,
    why: "Somebody else, or nobody, is called.",
  },
  "ops::create-rotation": {
    asks: asks({
      also: rotation,
      names: {
        schedule: scheduleName(),
        whom: theirNames("body.participants"),
      },
      said: ["scheduleId"],
      says: (call) => `Add a rotation to ${theSchedule(call)}`,
    }),
    mark: "sends",
    refusedFor: lacks("body.participants", "has to say who takes turns"),
    why: ONE_TEAM,
  },
  "ops::create-routing-rule": {
    asks: asks({
      also: routing,
      names: { team: teamName(), whom: theirNames("body.notify") },
      said: ["teamId"],
      says: (call) => `Add a rule for whom the alarms of ${theTeam(call)} call`,
    }),
    mark: "sends",
    why: ONE_TEAM,
  },
  "ops::create-schedule": {
    asks: asks({
      also: unnamed,
      names: { team: teamName("body.teamId") },
      said: ["body.name"],
      says: ({ text }) =>
        `Make the on-call schedule ${whole(text("body.name"))}, with nobody on call yet`,
    }),
    mark: "sends",
    why: ONE_TEAM,
    without: { "body.rotations": ROTATIONS },
  },
  "ops::create-team-maintenance": {
    asks: asks({
      also: maintenance,
      names: { team: teamName(), whom: theirNames("body.rules.entity") },
      said: [...DATES, "teamId"],
      says: (call) =>
        `${silencing(call.given)}Add a maintenance to ${theTeam(call)}, ${until(call)}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.rules", "has to say what is switched")(given) ??
      lacks("body.startDate", "has to say when it begins")(given) ??
      lacks("body.endDate", "has to say when it ends")(given),
    why: ONE_TEAM,
  },
  "ops::enable-operations": {
    asks: asks({
      names: { team: teamName() },
      people: ["body.adminAccountIds"],
      said: ["body.adminAccountIds", "teamId"],
      says: (call) =>
        `Give ${theTeam(call)} alarms and on-call, with ${wholeList(textsAt(call.given, "body", "adminAccountIds").map(call.person))} as its admins there`,
    }),
    mark: "sends",
    why: "Those it names decide from then on whom the team's alarms call.",
  },
  "ops::ping-heartbeat": pings,
  "ops::ping-heartbeat-with-patch": pings,
  "ops::ping-heartbeat-with-post": pings,
  "ops::ping-heartbeat-with-put": pings,
  "ops::team-policies-create-global-policy": {
    asks: asks({
      names: {
        ...policy,
        place: placeNow("/teams/{team}/policies/{policy}", POLICY),
      },
      said: ["body.order", "policyId", "teamId"],
      says: (call) =>
        `Move ${thePolicy(call)} from place ${call.name("place")} to ${call.text("body.order")}. ${POLICY_DOES}`,
    }),
    before: policyNow,
    mark: "sends",
    refusedFor: lacks("body.order", "has to be the new place"),
    why: ONE_TEAM,
  },
  "ops::team-policies-disable-global-policy": {
    asks: asks({
      names: policy,
      said: ["policyId", "teamId"],
      says: (call) => `SWITCH OFF ${thePolicy(call)}. ${POLICY_DOES}`,
    }),
    before: policyNow,
    mark: "sends",
    why: ONE_TEAM,
  },
  "ops::team-policies-enable-global-policy": {
    asks: asks({
      names: policy,
      said: ["policyId", "teamId"],
      says: (call) => `Switch on ${thePolicy(call)}. ${POLICY_DOES}`,
    }),
    before: policyNow,
    mark: "sends",
    why: ONE_TEAM,
  },
  "ops::update-escalation": {
    asks: asks({
      also: { ...escalation, "body.name": exact("called") },
      names: {
        escalation: escalationName,
        team: teamName(),
        whom: theirNames("body.rules.recipient"),
      },
      said: ["id", "teamId"],
      says: (call) =>
        `Change the escalation ${whole(call.name("escalation"))} of ${theTeam(call)}${valueAt(call.given, "body", "rules") === undefined ? "" : ", ALL its steps"}`,
    }),
    before: now(
      "/teams/{team}/escalations/{escalation}",
      { escalation: "id", team: "teamId" },
      ["description", "enabled", "name", "repeat", "rules"]
    ),
    mark: "sends",
    refusedFor: (given) =>
      valueAt(given, "body", "rules") !== undefined &&
      listAt(given, "body", "rules").length === 0
        ? "body.rules has to hold a step: without one nobody is called"
        : changesNothing({ ...escalation, "body.name": exact("") })(given),
    why: ONE_TEAM,
  },
  "ops::update-forwarding": {
    asks: asks({
      names: { now: forwardingNow },
      people: FORWARDED,
      said: [...DATES, ...FORWARDED, "id"],
      says: (call) =>
        `Send every alarm of ${fromTo(call)}, ${until(call)}, instead of those of ${call.names("now").map(whole).join(" to ")}`,
    }),
    before: now("/forwarding-rules/{rule}", { rule: "id" }, [
      "endDate",
      "fromUserId",
      "startDate",
      "toUserId",
    ]),
    mark: "sends",
    why: "One person is no longer called, and another is.",
  },
  "ops::update-heartbeat": {
    asks: asks({
      also: heartbeat,
      names: { heartbeat: heartbeatThere, team: teamName() },
      said: ["name", "teamId"],
      says: (call) =>
        `Change the heartbeat ${whole(call.name("heartbeat"))} of ${theTeam(call)}, which raises an alarm when a system goes quiet`,
    }),
    before: keptOf(
      (at, given) =>
        at.send({
          method: "GET",
          params: { team: idOf(given, "teamId") },
          path: `${OPS}/teams/{team}/heartbeats`,
          query: { name: textAt(given, "name") },
        }),
      "values",
      ({ name }, given) => name === textAt(given, "name"),
      [
        "alertMessage",
        "alertPriority",
        "alertTags",
        "description",
        "enabled",
        "interval",
        "intervalUnit",
      ]
    ),
    mark: "sends",
    refusedFor: (given) =>
      changesNothing(heartbeat)(given) ??
      (textAt(given, "name") === textAt(given, "names", "heartbeat")
        ? undefined
        : "names.heartbeat has to be the heartbeat's name, as name has it"),
    why: "The team is called, or not, when the system goes quiet.",
  },
  "ops::update-override": {
    asks: asks({
      also: override,
      names: {
        now: overrideNow,
        rotations: rotationNames,
        schedule: scheduleName(),
        whom: theirNames("body.responder"),
      },
      said: [...DATES, "alias", "scheduleId"],
      says: (call) =>
        `Change who is on call for a while in ${theSchedule(call)}, now ${nobodyOr(call.name("now"))}, ${until(call)}`,
    }),
    before: now(
      "/schedules/{schedule}/overrides/{alias}",
      { alias: "alias", schedule: "scheduleId" },
      ["endDate", "responder", "rotationIds", "startDate"]
    ),
    mark: "sends",
    refusedFor: wrongResponder,
    why: "Somebody else, or nobody, is called.",
  },
  "ops::update-rotation": {
    asks: asks({
      also: rotation,
      names: {
        now: turnsNow,
        rotation: rotationName,
        schedule: scheduleName(),
        whom: theirNames("body.participants"),
      },
      said: ["id", "scheduleId"],
      says: (call) =>
        `Change the rotation ${whole(call.name("rotation"))} of ${theSchedule(call)}, now ${call.names("now").map(nobodyOr).join(", ") || "NOBODY"}`,
    }),
    before: now(
      "/schedules/{schedule}/rotations/{rotation}",
      { rotation: "id", schedule: "scheduleId" },
      [
        "endDate",
        "length",
        "name",
        "participants",
        "startDate",
        "timeRestriction",
        "type",
      ]
    ),
    mark: "sends",
    refusedFor: changesNothing(rotation),
    why: ONE_TEAM,
  },
  "ops::update-routing-rule": {
    asks: asks({
      also: routing,
      names: {
        rule: routingRuleName,
        team: teamName(),
        whom: theirNames("body.notify"),
      },
      said: ["id", "teamId"],
      says: (call) =>
        `Change the rule ${whole(call.name("rule"))} for whom the alarms of ${theTeam(call)} call`,
    }),
    before: now(
      "/teams/{team}/routing-rules/{rule}",
      { rule: "id", team: "teamId" },
      ["criteria", "name", "notify", "order", "timeRestriction", "timezone"]
    ),
    mark: "sends",
    refusedFor: changesNothing(routing),
    why: ONE_TEAM,
  },
  "ops::update-schedule": {
    asks: asks({
      also: schedule,
      names: { schedule: scheduleName("id"), team: teamName("body.teamId") },
      said: ["id"],
      says: (call) => `Change ${theSchedule(call)}, by which people are called`,
    }),
    before: now("/schedules/{schedule}", { schedule: "id" }, [
      "description",
      "enabled",
      "name",
      "teamId",
      "timezone",
    ]),
    mark: "sends",
    refusedFor: changesNothing(schedule),
    why: ONE_TEAM,
    without: { "body.rotations": ROTATIONS },
  },
  "ops::update-team-maintenance": {
    asks: asks({
      also: {
        ...maintenance,
        "body.endDate": exact("until"),
        "body.startDate": exact("from"),
      },
      names: {
        maintenance: maintenanceName,
        now: switchedNow,
        team: teamName(),
        whom: theirNames("body.rules.entity"),
      },
      said: ["id", "teamId"],
      says: (call) =>
        `${silencing(call.given)}Change ${theMaintenance(call)} of ${theTeam(call)}, which now switches ${wholeList(call.names("now")) || "nothing"}`,
    }),
    before: now(
      "/teams/{team}/maintenances/{maintenance}",
      { maintenance: "id", team: "teamId" },
      ["description", "endDate", "rules", "startDate"]
    ),
    mark: "sends",
    refusedFor: changesNothing({
      ...maintenance,
      "body.endDate": exact(""),
      "body.startDate": exact(""),
    }),
    why: ONE_TEAM,
  },
};
