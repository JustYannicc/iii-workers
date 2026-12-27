// Who is on call and who is called next: asked about, since a wrong change shows only when an alarm
// reaches nobody. The line says NOBODY, SILENCES and SWITCHED OFF in capitals, and WHOLE SITE where
// a schedule is no team's. What reaches every team is in every-team.ts.
import {
  either,
  exact,
  exactList,
  listAt,
  quoted,
  shownId,
  textAt,
  textsAt,
  valueAt,
  whole,
  words,
} from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { quotedText } from "person-approval/line";

import { idOf, kept, keptOf } from "../before.ts";
import { sameEscalation, sameRotation } from "../filled.ts";
import { changesNothing, lacks, notNumbers } from "../lacks.ts";
import {
  rotationsDropped,
  stepsDropped,
  tagsDropped,
  unsaid,
} from "../names/dropped.ts";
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
  scheduleSaid,
  switchedNow,
  teamName,
  theirNames,
  turnsNow,
} from "../names/ops.ts";
import { asks, idsAt } from "../names/reads.ts";
import { routingDropped } from "../names/rules-dropped.ts";
import {
  becomes,
  dropsAll,
  nowUnclear,
  onceOver,
  policiesDo,
  silencing,
  switched,
  switches,
} from "../shows/maintenance.ts";
import {
  calledWithId,
  eachNamed,
  insteadOf,
  named,
  besideQuery,
  noLonger,
  withId,
} from "../shows/named.ts";
import { criteria, startingOver, steps, whom } from "../shows/ops.ts";
import { moment, onDate, onlyIn, isOnTheHalfHour } from "../shows/when.ts";
import { OPS } from "../site.ts";
import type { DeskMarks } from "./refusing.ts";

const ON = either("switched on", "SWITCHED OFF");
/** The same of something new, which is on unless the line says otherwise. */
const NEW_ON = either("", "SWITCHED OFF");

type Named<K extends string> = Pick<LineOf<K>, "most" | "name" | "text">;
export const theTeam = (call: Named<"team">) =>
  `the team ${withId(call, "team", "teamId")}`;
/** A schedule, and that every team can use it when it is no team's. */
const theSchedule = (
  { most, name, text }: Named<"schedule">,
  field = "scheduleId"
) => {
  const { isOfNoTeam, schedule: called } = scheduleSaid(name("schedule"));
  const which = `schedule ${named(called, text(field), most)}`;
  return isOfNoTeam ? `the WHOLE SITE's ${which}` : `the ${which}`;
};
export const until = ({ text }: Pick<LineOf<string>, "text">) =>
  `from ${moment(text("body.startDate"))} until ${moment(text("body.endDate"))}`;
const nobodyOr = (name: string) => (name === "nobody" ? "NOBODY" : whole(name));

/** Those of `fields` a thing of Operations has now, by where it stands and the ids that say which. */
export const now = (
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
export const DATES = ["body.endDate", "body.startDate"];
const fromTo = ({ holder, text }: Pick<LineOf<string>, "holder" | "text">) =>
  `${holder(text("body.fromUserId"))} to ${holder(text("body.toUserId"))}`;

/** An override that puts nobody on call takes no id, and one that puts somebody there needs it. */
const wrongResponder = (given: Given) =>
  (textAt(given, "body", "responder", "type") === "user") ===
  (textAt(given, "body", "responder", "id") !== undefined)
    ? undefined
    : "body.responder needs an id for a user, and none for noone";
const inNoRotation = (given: Given) => {
  const rotations = valueAt(given, "body", "rotationIds");
  return Array.isArray(rotations) && rotations.length === 0
    ? "body.rotationIds has to name a rotation, or be null for every one: Atlassian does not say what an empty list is"
    : undefined;
};
const wrongOverride = (given: Given) =>
  wrongResponder(given) ?? inNoRotation(given);
/** Atlassian takes a new override that names no rotation for every one. */
const inEvery = (given: Given) =>
  (valueAt(given, "body", "rotationIds") ?? null) === null
    ? ", in every rotation"
    : "";
/** What a change without them does to those there are, Atlassian does not say. */
const sameRotations = (given: Given) =>
  valueAt(given, "body", "rotationIds") === undefined
    ? "body.rotationIds has to be given, as they are or others, or null for every one: Atlassian does not say what a change without them does"
    : undefined;
const onRotations: Show = (value, { given, most, names }) => {
  if (value === null) {
    return "";
  }
  return Array.isArray(value) && value.length === names("rotations").length
    ? `only in rotations ${eachNamed(textsAt(given, "body", "rotationIds"), names("rotations"), most)}`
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
  "body.teamId": calledWithId("for the team", "team"),
  "body.timezone": exact("time zone"),
} satisfies Readonly<Record<string, Show>>;
const { "body.name": _named, ...others } = schedule;
const newSchedule = { ...others, "body.enabled": NEW_ON };
const ROTATIONS =
  "a list replaces them all, and no line holds it; jira-service-management::ops::create-rotation and ::update-rotation take one each";

const TURN = new Map([
  ["daily", "day"],
  ["hourly", "hour"],
  ["weekly", "week"],
]);
/** `weekly turns`, `2-week turns`; one unit when the call leaves it out, as Atlassian takes it. */
const turns: Show = (value, { given }) => {
  const type = textAt({ value }, "value") ?? "";
  const unit = TURN.get(type);
  const length = textAt(given, "body", "length") ?? "1";
  if (unit === undefined) {
    return;
  }
  return length === "1" ? `${type} turns` : `${length}-${unit} turns`;
};
/** The length alone; beside a type it stands in `turns`. */
const turnLength: Show = (value, { given }) =>
  valueAt(given, "body", "type") === undefined
    ? `turns of ${textAt({ value }, "value") ?? ""} days, weeks or hours, whichever it has`
    : "";

const rotation = {
  "body.type": turns,
  "body.length": turnLength,
  "body.participants": whom("by"),
  "body.startDate": onDate("from"),
  "body.endDate": onDate("until"),
  "body.timeRestriction": onlyIn,
  "body.name": exact("called"),
} satisfies Readonly<Record<string, Show>>;
const { "body.name": _called, ...turning } = rotation;

/** Atlassian moves another time to the nearest half hour, and the person read the one given. */
const notOnTheHalfHour = (given: Given) => {
  const field = ["startDate", "endDate"].find((each) => {
    const date = textAt(given, "body", each);
    return date !== undefined && !isOnTheHalfHour(date);
  });
  return field === undefined
    ? undefined
    : `body.${field} has to be on the hour or the half hour, or Atlassian moves it there`;
};

const escalation = {
  "body.description": words("about"),
  "body.enabled": ON,
  "body.repeat": startingOver,
  "body.rules": steps,
} satisfies Readonly<Record<string, Show>>;

export const newEscalation = { ...escalation, "body.enabled": NEW_ON };

const routing = {
  "body.criteria": criteria,
  "body.name": exact("called"),
  "body.notify": whom("CALLS"),
  "body.order": exact("at the place"),
  "body.timeRestriction": onlyIn,
  "body.timezone": exact("time zone"),
} satisfies Readonly<Record<string, Show>>;
/** Its hours are of a time zone, which Atlassian chooses for whoever leaves it out. */
const ZONE = lacks(
  "body.timezone",
  "has to be given, as it is or another: Atlassian takes the account's own otherwise"
);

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
  "body.alertPriority": _priority,
  "body.interval": _every,
  "body.intervalUnit": _unit,
  ...beat
} = heartbeat;
/** Atlassian's own, for an alarm whose priority the call leaves out. */
const PRIORITY = "P3";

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

/** Why, cut without its length: a maintenance says a lot in one line. */
const because: Show = (value, { most }) => {
  const why = textAt({ value }, "value");
  return why === undefined
    ? undefined
    : `because ${quoted(why, most, quotedText)}`;
};
export const maintenance = {
  "body.description": because,
  "body.rules": switched,
} satisfies Readonly<Record<string, Show>>;
export const theMaintenance = (call: Named<"maintenance">) =>
  call.name("maintenance") === ""
    ? `the maintenance without a description (id ${shownId(call.text("id"))})`
    : `the maintenance ${withId(call, "maintenance", "id")}`;

const policy = { policy: policyName, team: teamName() };
const POLICY = { policy: "policyId", team: "teamId" };
const thePolicy = (call: LineOf<"policy" | "team">) =>
  `the policy ${withId(call, "policy", "policyId")} of ${theTeam(call)}`;
const POLICY_DOES = "It can change, delay or SILENCE the team's alarms";
const policyNow = now("/teams/{team}/policies/{policy}", POLICY, [
  "enabled",
  "order",
]);
const theRule = (call: Named<"rule">) => withId(call, "rule", "id");

const ONE_TEAM = "Who hears a team's alarms, and when, follows from it.";

export const onCall: DeskMarks = {
  "ops::cancel-team-maintenance": {
    asks: asks({
      names: {
        maintenance: maintenanceName,
        now: switchedNow,
        team: teamName(),
      },
      said: ["id", "teamId"],
      says: (call) =>
        `End now, for good, ${theMaintenance(call)} of ${theTeam(call)}, which switches ${switches(call)}: ${onceOver(call)}`,
    }),
    mark: "sends",
    refusedFor: nowUnclear,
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
        `Move the routing rule ${theRule(call)} of ${theTeam(call)} from place ${call.name("place")} to ${call.text("body.order")}: the first that fits an alarm decides whom it CALLS`,
    }),
    before: now(
      "/teams/{team}/routing-rules/{rule}",
      { rule: "id", team: "teamId" },
      ["order"]
    ),
    mark: "sends",
    refusedFor: notNumbers("place"),
    why: ONE_TEAM,
  },
  "ops::create-escalation": {
    asks: asks({
      also: newEscalation,
      names: { team: teamName(), whom: theirNames("body.rules.recipient") },
      said: ["body.name", "teamId"],
      says: (call) =>
        `Add escalation ${whole(call.text("body.name"))} to team ${withId(call, "team", "teamId")}`,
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
      said: [
        "body.alertPriority",
        "body.interval",
        "body.intervalUnit",
        "body.name",
        "teamId",
      ],
      says: (call) => {
        const priority = call.text("body.alertPriority") || PRIORITY;
        const quiet = `when a system is quiet for ${call.text("body.interval")} ${call.text("body.intervalUnit")}`;
        return `Add the heartbeat ${whole(call.text("body.name"))} to ${theTeam(call)}: ${valueAt(call.given, "body", "enabled") === true ? "it raises" : "SWITCHED OFF, it would raise"} an alarm of priority ${whole(priority)} ${quiet}`;
      },
    }),
    mark: "sends",
    refusedFor: lacks(
      "body.enabled",
      "has to say whether it is on: Atlassian makes it switched off otherwise"
    ),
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
        `Change for a while who is on call in ${theSchedule(call)}, ${until(call)}${inEvery(call.given)}`,
    }),
    mark: "sends",
    refusedFor: wrongOverride,
    why: "Somebody else, or nobody, is called.",
  },
  "ops::create-rotation": {
    asks: asks({
      also: turning,
      names: {
        schedule: scheduleName(),
        whom: theirNames("body.participants"),
      },
      said: ["body.name", "scheduleId"],
      says: (call) => {
        const called = call.text("body.name");
        return `Add rotation ${called === "" ? "" : `${whole(called)} `}to ${theSchedule(call).replace(/^the schedule/u, "schedule")}`;
      },
    }),
    mark: "sends",
    refusedFor: (given) =>
      lacks("body.participants", "has to say who takes turns")(given) ??
      notOnTheHalfHour(given),
    why: ONE_TEAM,
  },
  "ops::create-routing-rule": {
    asks: asks({
      also: routing,
      names: { team: teamName(), whom: theirNames("body.notify") },
      said: ["teamId"],
      says: (call) => `Add a routing rule for the alarms of ${theTeam(call)}`,
    }),
    mark: "sends",
    refusedFor: (given) =>
      (valueAt(given, "body", "timeRestriction") ?? null) === null
        ? undefined
        : ZONE(given),
    why: ONE_TEAM,
  },
  "ops::create-schedule": {
    asks: asks({
      also: newSchedule,
      names: { team: teamName("body.teamId") },
      said: ["body.name"],
      says: ({ given, text }) =>
        `Make the on-call schedule ${whole(text("body.name"))}${(valueAt(given, "body", "teamId") ?? null) === null ? " for the WHOLE SITE, no team's" : ""}, with nobody on call yet`,
    }),
    mark: "sends",
    refusedFor: lacks(
      "body.timezone",
      "has to be given: Atlassian takes America/New_York otherwise"
    ),
    why: ONE_TEAM,
    without: { "body.rotations": ROTATIONS },
  },
  "ops::create-team-maintenance": {
    asks: asks({
      also: maintenance,
      names: { team: teamName(), whom: theirNames("body.rules.entity") },
      said: [...DATES, "teamId"],
      says: (call) =>
        `${silencing(call)}Add a maintenance to team ${withId(call, "team", "teamId")}, ${until(call)}${policiesDo(call)}`,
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
        `Give ${theTeam(call)} alarms and on-call, with ${textsAt(call.given, "body", "adminAccountIds").map(call.holder).join(", ")} as its admins there`,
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
    refusedFor: (given) =>
      notNumbers("place")(given) ??
      lacks("body.order", "has to be the new place")(given),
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
        // Last, so that what the call is about is held first.
        dropped: stepsDropped,
      },
      said: ["id", "teamId"],
      says: (call) =>
        `Change the escalation ${withId(call, "escalation", "id")} of team ${withId(call, "team", "teamId")}${valueAt(call.given, "body", "rules") === undefined ? "" : ", ALL its steps"}${noLonger(call, "CALLING", "team", "whom")}`,
    }),
    before: now(
      "/teams/{team}/escalations/{escalation}",
      { escalation: "id", team: "teamId" },
      ["description", "enabled", "name", "repeat", "rules"]
    ),
    filled: sameEscalation,
    mark: "sends",
    note: "Atlassian's defaults take the place of what a `repeat` given in part leaves out; it stays only when the call gives none.",
    refusedFor: (given) =>
      valueAt(given, "body", "rules") !== undefined &&
      listAt(given, "body", "rules").length === 0
        ? "body.rules has to hold a step: without one nobody is called"
        : (changesNothing({ ...escalation, "body.name": exact("") })(given) ??
          lacks(
            "body.enabled",
            "has to say whether it is on: Atlassian documents that it switches it on otherwise"
          )(given) ??
          unsaid(stepsDropped)(given)),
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
      names: {
        heartbeat: heartbeatThere,
        team: teamName(),
        // Last, so that what the call is about is held first.
        dropped: tagsDropped,
      },
      said: ["name", "teamId"],
      says: (call) =>
        `Change the alarm for a quiet system, the heartbeat ${whole(call.name("heartbeat"))} of ${theTeam(call)}${noLonger(call, "tagged")}`,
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
      lacks(
        "body.alertPriority",
        "has to be given, as it is or another: Atlassian documents P3 otherwise"
      )(given) ??
      (textAt(given, "name") === textAt(given, "names", "heartbeat")
        ? undefined
        : "names.heartbeat has to be the heartbeat's name, as name has it") ??
      unsaid(tagsDropped)(given),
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
        // Last, so that what the call is about is held first.
        dropped: rotationsDropped,
      },
      said: [...DATES, "alias", "scheduleId"],
      says: (call) =>
        `Change who stands in on ${theSchedule(call).replace(/^the schedule/u, "schedule")}, now ${nobodyOr(call.name("now"))}, ${until(call)}${inEvery(call.given)}${noLonger(call, "in", "rotations")}`,
    }),
    before: now(
      "/schedules/{schedule}/overrides/{alias}",
      { alias: "alias", schedule: "scheduleId" },
      ["endDate", "responder", "rotationIds", "startDate"]
    ),
    mark: "sends",
    refusedFor: (given) =>
      wrongOverride(given) ??
      sameRotations(given) ??
      unsaid(rotationsDropped)(given),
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
        `Change the rotation ${withId(call, "rotation", "id")} of ${theSchedule(call)}, now ${call.names("now").map(nobodyOr).join(", ") || "NOBODY"}${insteadOf(call, { "body.timeRestriction": "hours" }, "at other times it may put nobody on call")}`,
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
    filled: sameRotation,
    mark: "sends",
    refusedFor: (given) =>
      changesNothing(rotation)(given) ??
      lacks(
        "body.length",
        "has to be given, as it is or another: Atlassian documents 1 otherwise"
      )(given) ??
      notOnTheHalfHour(given),
    why: ONE_TEAM,
  },
  "ops::update-routing-rule": {
    asks: asks({
      also: routing,
      names: {
        rule: routingRuleName,
        team: teamName(),
        whom: theirNames("body.notify"),
        // Last, so that what the call is about is held first.
        dropped: routingDropped,
      },
      said: ["id", "teamId"],
      says: (call) =>
        `Change routing rule ${theRule(call)} of team ${withId(call, "team", "teamId")}${insteadOf(call, { "body.criteria": "conditions", "body.timeRestriction": "hours" }, "other alerts may CALL nobody")}${noLonger(besideQuery(call), "CALLING", "team", "whom")}`,
    }),
    before: now(
      "/teams/{team}/routing-rules/{rule}",
      { rule: "id", team: "teamId" },
      ["criteria", "name", "notify", "order", "timeRestriction", "timezone"]
    ),
    mark: "sends",
    refusedFor: (given) =>
      changesNothing(routing)(given) ??
      ZONE(given) ??
      unsaid(routingDropped)(given),
    why: ONE_TEAM,
  },
  "ops::update-schedule": {
    asks: asks({
      also: schedule,
      names: { schedule: scheduleName("id"), team: teamName("body.teamId") },
      said: ["id"],
      says: (call) =>
        `Change ${theSchedule(call, "id")}, by which people are called`,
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
        "body.endDate": onDate("until"),
        "body.startDate": onDate("from"),
      },
      names: {
        maintenance: maintenanceName,
        now: switchedNow,
        team: teamName(),
        whom: theirNames("body.rules.entity"),
      },
      said: ["id", "teamId"],
      says: (call) =>
        `${silencing(call)}Change ${theMaintenance(call)} of ${theTeam(call)}, ${becomes(call)}`,
    }),
    before: now(
      "/teams/{team}/maintenances/{maintenance}",
      { maintenance: "id", team: "teamId" },
      ["description", "endDate", "rules", "startDate"]
    ),
    mark: "sends",
    refusedFor: (given) =>
      nowUnclear(given) ??
      dropsAll(given) ??
      changesNothing({
        ...maintenance,
        "body.endDate": exact(""),
        "body.startDate": exact(""),
      })(given),
    why: ONE_TEAM,
  },
};
