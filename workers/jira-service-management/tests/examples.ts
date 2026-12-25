// One full call of every function that asks: each field it takes has a value, and each thing it
// names by id has its name. tests/lines.test.ts changes them field by field.
import type { Given } from "atlassian";
import type { Example } from "atlassian/testing";
import type { Schema } from "effect";

const KEY = "HELP-1";
const TITLE = "Screen broken";
const request = { request: TITLE };
const BENTLEY = ["Bentley Cook"];
const TWO = ["Bentley Cook", "Ada Lovelace"];
const ALERT = "#17 Disk full";
const alert = { alert: ALERT };
const team = { team: "Roofers" };
const schedule = { schedule: "Nights" };
const DATES = {
  endDate: "2027-01-02T09:00:00Z",
  startDate: "2027-01-01T09:00:00Z",
};
const LATER = {
  "body.endDate": "2027-01-03T09:00:00Z",
  "body.startDate": "2027-01-01T10:00:00Z",
};
const USER = { id: "u-2", type: "user" };
const TEAM = { id: "team-1", type: "team" };
const HOURS = { endHour: 17, endMin: 0, startHour: 9, startMin: 30 };
const DAILY = { restriction: HOURS, type: "time-of-day" };
const WEEKLY = {
  restrictions: [{ ...HOURS, endDay: "friday", startDay: "monday" }],
  type: "weekday-and-time-of-day",
};
const SOME = {
  conditions: [
    { field: "message", operation: "contains", expectedValue: "disk" },
    {
      expectedValue: "prod",
      field: "extra-properties",
      key: "env",
      not: true,
      operation: "equals",
      order: 1,
    },
  ],
  type: "match-all-conditions",
};

/** Several objects as one, a later one's fields over an earlier one's. */
export const joined = (...all: readonly Schema.JsonObject[]) =>
  Object.fromEntries(all.flatMap((each) => Object.entries(each)));

const ROUTE = {
  body: {
    criteria: SOME,
    notify: { id: "sch-1", type: "schedule" },
    timezone: "UTC",
  },
  names: { ...team, whom: ["Nights"] },
  teamId: "team-1",
};
const NAMED_ROUTE = {
  body: {
    name: "At night",
    notify: { type: "none" },
    order: 1,
    timezone: "Europe/Paris",
  },
  names: team,
  teamId: "team-1",
};
const RULE_ID = { id: "rr-1" };
const ruleNames = { dropped: [], rule: "At night" };
/** Everything `call` has, for the rule there is already. */
const ofTheRule = (call: typeof NAMED_ROUTE | typeof ROUTE) => ({
  ...call,
  ...RULE_ID,
  names: { ...call.names, ...ruleNames },
});
const CONDITION = "body.criteria.conditions.1";
const criteriaOthers = {
  [`${CONDITION}.field`]: "details",
  [`${CONDITION}.operation`]: "contains",
  "body.criteria.conditions.0.field": "alias",
  "body.criteria.conditions.0.operation": "equals",
  "body.criteria.type": "match-any-condition",
};
/** Its place in the list is its order: another is refused, which is a change of the line. */
const orderOf = (call: Given) => ({ [`${CONDITION}.order`]: call });
const hoursOthers = {
  "body.timeRestriction.restriction.endHour": 18,
  "body.timeRestriction.restriction.startMin": 0,
};
/** The two kinds of hours have different fields, so the kind changes only with them. */
const kindOfHours = (call: Given) => ({ "body.timeRestriction.type": call });
const BEAT = {
  alertMessage: "It is quiet",
  alertPriority: "P1",
  alertTags: ["roof"],
  description: "The backup",
  enabled: true,
  interval: 5,
  intervalUnit: "minutes",
};
const beatOthers = {
  "body.alertPriority": "P2",
  "body.intervalUnit": "hours",
};
const REPEAT = {
  closeAlertAfterAll: true,
  count: 2,
  resetRecipientStates: true,
  waitInterval: 10,
};
const STEPS = [
  {
    condition: "if-not-acked",
    delay: 5,
    notifyType: "default",
    recipient: { id: "sch-1", type: "schedule" },
  },
  {
    condition: "if-not-closed",
    delay: 15,
    notifyType: "all",
    recipient: { id: "team-2", type: "team" },
  },
];
const stepsOthers = {
  "body.rules.0.condition": "if-not-closed",
  "body.rules.0.notifyType": "next",
  "body.rules.0.recipient.type": "team",
  "body.rules.1.condition": "if-not-acked",
  "body.rules.1.notifyType": "random",
  "body.rules.1.recipient.type": "user",
};
const TURNS = {
  ...DATES,
  length: 2,
  name: "Late",
  participants: [USER, { type: "noone" }, TEAM],
  timeRestriction: DAILY,
  type: "daily",
};
const turnsNames = { ...schedule, whom: ["Bentley Cook", "Roofers"] };
const ONE_TURN = {
  body: { ...DATES, participants: [USER], type: "daily" },
  names: { ...schedule, whom: BENTLEY },
  scheduleId: "sch-1",
};
const turnsOthers = {
  ...LATER,
  ...hoursOthers,
  "body.participants.0.type": "escalation",
  "body.participants.2.type": "escalation",
  "body.type": "weekly",
};
const maintenance = {
  body: {
    ...DATES,
    description: "New disks",
    rules: [
      { entity: { id: "int-1", type: "integration" }, state: "disabled" },
      { entity: { id: "pol-1", type: "policy" }, state: "enabled" },
    ],
  },
  names: { ...team, whom: ["Pager", "Quiet hours"] },
  teamId: "team-1",
};
const thisMaintenance = {
  maintenance: "New disks",
  now: ["OFF integration Pager (id int-1)"],
};
const maintenanceOthers = {
  ...LATER,
  "body.rules.0.entity.type": "sync",
  "body.rules.0.state": "enabled",
  "body.rules.1.entity.type": "sync",
  "body.rules.1.state": "disabled",
};
const sitePolicy: Example = {
  call: { names: { policy: "Quiet hours" }, policyId: "pol-1" },
};
const firstRuleOthers = {
  "body.rules.0.entity.type": "sync",
  "body.rules.0.state": "enabled",
};
const lastRuleOthers = { ...firstRuleOthers, "body.rules.0.state": "disabled" };
const OWN_RULE = {
  actionType: "create-alert",
  enabled: true,
  name: "By day",
  order: 1,
  steps: [
    {
      contact: { method: "sms", to: "+1 555 010 0000" },
      enabled: true,
      sendAfter: 5,
    },
  ],
};
const EVERY = { criteria: { type: "match-all" } };
const OWN_SCHEDULES = {
  actionType: "schedule-start",
  enabled: true,
  name: "By day",
  notificationTime: ["just-before"],
  schedules: ["sch-1"],
};
const scheduleOthers = {
  "body.actionType": "schedule-end",
  "body.notificationTime.0": "1-day-ago",
};
const { order: _order, ...UNPLACED_RULE } = OWN_RULE;
const OWN_CRITERIA = {
  actionType: "create-alert",
  criteria: SOME,
  enabled: true,
  name: "By day",
};
const BY_CRITERIA = {
  body: OWN_CRITERIA,
  id: "nr-1",
  names: { dropped: [], rule: "By day" },
};
const MORE_OF_IT = {
  actionType: "create-alert",
  enabled: true,
  name: "By day",
  repeat: { enabled: true, loopAfter: 10 },
  timeRestriction: DAILY,
};
const ownCriteriaOthers = {
  ...criteriaOthers,
  "body.actionType": "closed-alert",
};
const ruleOthers = {
  "body.actionType": "closed-alert",
  "body.steps.0.contact.method": "voice",
};
const moreOthers = { ...hoursOthers, "body.actionType": "closed-alert" };
const STEP = {
  contact: { method: "email", to: "ada@example.com" },
  enabled: true,
  sendAfter: 5,
};
const stepOthers = { "body.contact.method": "voice" };
const CONNECTION = {
  enabled: true,
  name: "Pager 2",
  teamId: "team-1",
};
const beatNames = { ...team, heartbeat: "backup" };
const ping: Example = {
  call: { name: "backup", names: beatNames, teamId: "team-1" },
};
const ATTRIBUTES = [
  {
    objectAttributeValues: [{ value: "Ada's laptop" }],
    objectTypeAttributeId: "1",
  },
  {
    objectAttributeValues: [{ value: "ITSM-7" }],
    objectTypeAttributeId: "2",
  },
  { objectAttributeValues: [{ value: "u-2" }], objectTypeAttributeId: "3" },
  { objectAttributeValues: [{ value: "9" }], objectTypeAttributeId: "4" },
];
const attributeNames = {
  attributes: ["Name", "Desk", "Owner", "State"],
  values: ["Ada's laptop", "Desk 7", "Bentley Cook", "In use"],
};
const approval = {
  approval: "Manager approval",
  reporter: "Ada Lovelace",
  request: TITLE,
};
const FIELDS = {
  customfield_10010: [{ id: "101" }, { id: "102" }],
  description: "It blinks",
  priority: { id: "2" },
  summary: TITLE,
};
const ASKED = { requestTypeId: "11", serviceDeskId: "1" };
const askedNames = { desk: "Help desk", type: "Report a problem" };
const fieldNames = { choices: ["Left", "Right", "High"], fields: ["Side"] };
const place = { ...team, place: "0" };

/** One call for each function that asks, by its key in src/marks.ts. */
export const examples = {
  "api::add-organization": {
    call: {
      body: { organizationId: 5 },
      names: { desk: "Help desk", organization: "Acme" },
      serviceDeskId: "1",
    },
  },
  "api::add-request-participants": {
    call: {
      body: { accountIds: ["u-2"] },
      issueIdOrKey: KEY,
      names: { ...request, people: BENTLEY },
    },
  },
  "api::add-users-to-organization": {
    call: {
      body: { accountIds: ["u-2"] },
      names: { organization: "Acme", people: BENTLEY },
      organizationId: 5,
    },
  },
  "api::answer-approval": {
    call: {
      approvalId: 3,
      body: { decision: "approve" },
      issueIdOrKey: KEY,
      names: approval,
    },
    others: { "body.decision": "decline" },
  },
  "api::create-customer-request": [
    {
      call: {
        body: { requestFieldValues: FIELDS, ...ASKED },
        names: { ...askedNames, ...fieldNames },
      },
    },
    {
      call: {
        body: {
          ...ASKED,
          isAdfRequest: false,
          raiseOnBehalfOf: "u-2",
          requestParticipants: ["u-1"],
        },
        names: { ...askedNames, people: TWO },
      },
    },
  ],
  "api::create-organization": { call: { body: { name: "Acme" } } },
  "api::create-request-comment": {
    call: {
      body: { body: "Done", public: true },
      issueIdOrKey: KEY,
      names: request,
    },
  },
  "api::create-request-type": {
    call: {
      body: {
        description: "For broken things",
        helpText: "Say which",
        issueTypeId: "10001",
        name: "Broken",
      },
      names: { desk: "Help desk", issueType: "Task" },
      serviceDeskId: "1",
    },
  },
  "api::delete-feedback": {
    call: {
      names: { ...request, rating: "4 of 5, Quick help" },
      requestIdOrKey: KEY,
    },
  },
  "api::delete-organization": {
    call: { names: { organization: "Acme" }, organizationId: 5 },
  },
  "api::delete-request-type": {
    call: {
      names: { desk: "Help desk", type: "Report a problem" },
      requestTypeId: 11,
      serviceDeskId: "1",
    },
  },
  "api::add-customers": {
    call: {
      body: { accountIds: ["u-2"] },
      names: { desk: "Help desk", people: BENTLEY },
      serviceDeskId: "1",
    },
  },
  "api::create-customer": {
    call: { body: { displayName: "Grace", email: "grace@example.com" } },
  },
  "api::invite-customer": {
    call: {
      body: { displayName: "Grace", email: "grace@example.com" },
      names: { desk: "Help desk" },
      serviceDeskId: "1",
    },
  },
  "api::perform-customer-transition": {
    call: {
      body: { additionalComment: { body: "Fixed" }, id: "761" },
      issueIdOrKey: KEY,
      names: { ...request, transition: "Resolve this issue" },
    },
  },
  "api::post-feedback": {
    call: {
      body: { comment: { body: "Quick" }, rating: 4, type: "csat" },
      names: request,
      requestIdOrKey: KEY,
    },
  },
  "api::remove-customers": {
    call: {
      body: { accountIds: ["u-2"] },
      names: { desk: "Help desk", people: BENTLEY },
      serviceDeskId: "1",
    },
  },
  "api::remove-organization": {
    call: {
      body: { organizationId: 5 },
      names: { desk: "Help desk", organization: "Acme" },
      serviceDeskId: "1",
    },
  },
  "api::remove-request-participants": {
    call: {
      body: { accountIds: ["u-2"] },
      issueIdOrKey: KEY,
      names: { ...request, people: BENTLEY },
    },
  },
  "api::remove-users-from-organization": {
    call: {
      body: { accountIds: ["u-2"] },
      names: { organization: "Acme", people: BENTLEY },
      organizationId: 5,
    },
  },
  "api::revoke-portal-only-access-for-user": {
    call: { accountId: "u-2", names: { people: BENTLEY } },
  },
  "assets::cancel-import": {
    call: {
      importExecutionId: "run-1",
      importSourceId: "imp-1",
      names: { now: "not ended", source: "Laptops" },
      workspaceId: "ws-1",
    },
  },
  "assets::delete-import-schedule": {
    call: {
      importScheduleId: "is-1",
      importSourceId: "imp-1",
      names: { runs: "P1D from 2027-01-04T08:00:00Z", source: "Laptops" },
      workspaceId: "ws-1",
    },
  },
  "assets::object-create": {
    call: {
      body: { attributes: ATTRIBUTES, objectTypeId: "23" },
      names: { ...attributeNames, type: "Laptop" },
      workspaceId: "ws-1",
    },
  },
  "assets::object-delete": {
    call: {
      id: "88",
      names: {
        object: "ITSM-88 Ada's laptop",
        objects: "3",
        requests: "2",
        type: "Laptop",
      },
      workspaceId: "ws-1",
    },
  },
  "assets::object-type-change-position": {
    call: {
      body: { position: 1, toObjectTypeId: "20" },
      id: "23",
      names: { now: "2 under Hardware", parent: "Hardware", type: "Laptop" },
      workspaceId: "ws-1",
    },
  },
  "assets::object-type-create": {
    call: {
      body: {
        description: "For the desk",
        displayName: "Screens",
        iconId: "7",
        name: "Screen",
        objectSchemaId: "3",
        parentObjectTypeId: "20",
      },
      names: { icon: "Monitor", parent: "Hardware", schema: "Assets" },
      workspaceId: "ws-1",
    },
  },
  "assets::object-type-update": {
    call: {
      body: {
        description: "For the desk",
        displayName: "Screens",
        iconId: "7",
        name: "Screen",
      },
      id: "23",
      names: { icon: "Monitor", type: "Laptop" },
      workspaceId: "ws-1",
    },
  },
  "assets::object-update": {
    call: {
      body: { attributes: ATTRIBUTES, objectTypeId: "23" },
      id: "88",
      names: {
        ...attributeNames,
        dropped: [],
        object: "ITSM-88 Ada's laptop",
        type: "Laptop",
      },
      workspaceId: "ws-1",
    },
  },
  "assets::reference-type-create": {
    call: {
      body: {
        color: "#36B37E",
        description: "What hangs on it",
        displayName: "Hangs on",
        name: "Hangs",
        objectSchemaId: "3",
      },
      names: { schema: "Assets" },
      workspaceId: "ws-1",
    },
  },
  "assets::schema-create": {
    call: {
      body: {
        description: "What we have",
        displayName: "Things",
        name: "Hardware",
        objectSchemaKey: "HW",
      },
      workspaceId: "ws-1",
    },
  },
  "assets::schema-update": {
    call: {
      body: {
        description: "What we have",
        displayName: "Things",
        name: "Hardware",
        objectSchemaKey: "HW",
      },
      id: "3",
      names: { schema: "Assets" },
      workspaceId: "ws-1",
    },
  },
  "assets::status-create": {
    call: {
      body: {
        category: 1,
        description: "On a desk",
        displayName: "In use",
        name: "Used",
        objectSchemaId: "3",
      },
      names: { schema: "Assets" },
      workspaceId: "ws-1",
    },
    others: { "body.category": 2 },
  },
  "assets::status-update": {
    call: {
      body: {
        category: 1,
        description: "On a desk",
        displayName: "In use",
        name: "Used",
        objectSchemaId: "3",
      },
      id: "9",
      names: { now: "Assets", schema: "Assets", status: "In use" },
      workspaceId: "ws-1",
    },
    others: { "body.category": 2 },
  },
  "ops::ack-alert": { call: { id: "al-1", names: alert } },
  "ops::activate": {
    call: { id: "c-1", names: { contact: "email ada@example.com" } },
  },
  "ops::add-alert-note": {
    call: { body: { note: "On it" }, id: "al-1", names: alert },
  },
  "ops::add-attachment": {
    call: {
      alertId: "al-1",
      files: [
        { base64: "aGVsbG8=", content_type: "text/plain", name: "a.txt" },
      ],
      names: alert,
    },
    others: { "files.0.base64": "aGVsbG9v" },
  },
  "ops::add-extra-property-to-alert": {
    call: {
      body: { extraProperties: { env: "prod" } },
      id: "al-1",
      names: alert,
    },
  },
  "ops::add-responder": {
    call: { body: TEAM, id: "al-1", names: { ...alert, whom: ["Roofers"] } },
    others: { "body.type": "schedule" },
  },
  "ops::add-tags": {
    call: { body: { tags: ["roof"] }, id: "al-1", names: alert },
  },
  "ops::assign-alert": {
    call: {
      body: { accountId: "u-2" },
      id: "al-1",
      names: { ...alert, people: BENTLEY },
    },
  },
  "ops::assign-custom-role": {
    call: {
      body: { accountId: "u-2", roleId: "role-1" },
      names: {
        people: BENTLEY,
        rights: ["like user", "may alert-delete", "may not logs-page"],
        role: "Night watch",
      },
    },
  },
  "ops::cancel-global-maintenance": {
    call: { id: "m-1", names: thisMaintenance },
  },
  "ops::cancel-team-maintenance": {
    call: {
      id: "m-1",
      names: { ...team, ...thisMaintenance },
      teamId: "team-1",
    },
  },
  "ops::change-routing-rule-order": {
    call: {
      body: { order: 1 },
      id: "rr-1",
      names: { ...place, rule: "At night" },
      teamId: "team-1",
    },
  },
  "ops::close-alert": { call: { id: "al-1", names: alert } },
  "ops::contacts-create": {
    call: { body: { method: "sms", to: "+1 555 010 0000" } },
    others: { "body.method": "voice" },
  },
  "ops::create-alert": [
    {
      call: {
        body: {
          actions: ["restart"],
          alias: "disk-1",
          description: "Since noon",
          entity: "db-1",
          message: "Disk full",
          priority: "P1",
          responders: [TEAM, USER],
          source: "cron",
        },
        names: { whom: ["Roofers", "Bentley Cook"] },
      },
      others: {
        "body.priority": "P2",
        "body.responders.0.type": "schedule",
        "body.responders.1.type": "team",
      },
    },
    {
      call: {
        body: {
          extraProperties: { env: "prod" },
          message: "Disk full",
          note: "Look soon",
          tags: ["disk"],
          visibleTo: [TEAM],
        },
        names: { whom: ["Roofers"] },
      },
      others: { "body.visibleTo.0.type": "user" },
    },
  ],
  "ops::create-escalation": {
    call: {
      body: {
        description: "All",
        enabled: true,
        name: "Wake them",
        repeat: REPEAT,
        rules: STEPS.slice(0, 1),
      },
      names: { ...team, whom: ["Nights"] },
      teamId: "team-1",
    },
    others: stepsOthers,
  },
  "ops::create-forwarding": {
    call: {
      body: { ...DATES, fromUserId: "u-1", toUserId: "u-2" },
      names: { people: ["Ada Lovelace", "Bentley Cook"] },
    },
    others: LATER,
  },
  "ops::create-global-escalation": {
    call: {
      body: {
        description: "All",
        enabled: true,
        name: "Wake them",
        repeat: REPEAT,
        rules: STEPS.slice(0, 1),
      },
      names: { whom: ["Nights"] },
    },
    others: stepsOthers,
  },
  "ops::create-global-maintenance": {
    call: { body: maintenance.body, names: { whom: maintenance.names.whom } },
    others: maintenanceOthers,
  },
  "ops::create-heartbeat": {
    call: {
      body: { ...BEAT, name: "backup" },
      names: team,
      teamId: "team-1",
    },
    others: beatOthers,
  },
  "ops::create-notification-rule": [
    {
      call: { body: OWN_SCHEDULES, names: { schedules: ["Nights"] } },
      others: scheduleOthers,
    },
    { call: { body: OWN_RULE }, others: ruleOthers },
    {
      call: { body: OWN_CRITERIA },
      instead: orderOf({ body: MORE_OF_IT }),
      others: ownCriteriaOthers,
    },
    {
      call: { body: MORE_OF_IT },
      instead: kindOfHours({ body: OWN_RULE }),
      others: moreOthers,
    },
  ],
  "ops::create-notification-rule-step": {
    call: { body: STEP, names: { rule: "By day" }, ruleId: "nr-1" },
    others: stepOthers,
  },
  "ops::create-override": [
    {
      call: {
        body: { ...DATES, responder: USER, rotationIds: ["rot-1"] },
        names: { ...schedule, rotations: ["Weekends"], whom: BENTLEY },
        scheduleId: "sch-1",
      },
      instead: {
        "body.responder.type": {
          body: { ...DATES, responder: { type: "noone" } },
          names: schedule,
          scheduleId: "sch-1",
        },
      },
      others: LATER,
    },
  ],
  "ops::create-rotation": {
    call: { body: TURNS, names: turnsNames, scheduleId: "sch-1" },
    instead: {
      "body.participants.1.type": ONE_TURN,
      "body.timeRestriction.type": ONE_TURN,
    },
    others: turnsOthers,
  },
  "ops::create-routing-rule": [
    {
      call: ROUTE,
      instead: { ...orderOf(NAMED_ROUTE), "body.notify.type": NAMED_ROUTE },
      others: criteriaOthers,
    },
    { call: NAMED_ROUTE, instead: { "body.notify.type": ROUTE } },
    {
      call: {
        ...ROUTE,
        body: {
          criteria: { query: "priority: P1", type: "advanced-query" },
          notify: { type: "none" },
          timeRestriction: WEEKLY,
          timezone: "Europe/Paris",
        },
        names: team,
      },
      instead: {
        "body.criteria.type": NAMED_ROUTE,
        "body.notify.type": ROUTE,
        "body.timeRestriction.type": NAMED_ROUTE,
      },
      others: {
        "body.timeRestriction.restrictions.0.endDay": "sunday",
        "body.timeRestriction.restrictions.0.startDay": "tuesday",
      },
    },
  ],
  "ops::create-schedule": {
    call: {
      body: {
        description: "For the night",
        enabled: true,
        name: "Nights",
        teamId: "team-1",
        timezone: "Europe/Paris",
      },
      names: team,
    },
  },
  "ops::create-team-maintenance": {
    call: maintenance,
    others: maintenanceOthers,
  },
  "ops::deactivate": {
    call: { id: "c-1", names: { contact: "email ada@example.com" } },
  },
  "ops::delete-global-maintenance": {
    call: { id: "m-1", names: thisMaintenance },
  },
  "ops::delete-global-policies": sitePolicy,
  "ops::disable-global-policy": sitePolicy,
  "ops::enable-global-policy": sitePolicy,
  "ops::enable-operations": {
    call: {
      body: { adminAccountIds: ["u-2"] },
      names: { ...team, people: BENTLEY },
      teamId: "team-1",
    },
  },
  "ops::escalate-alert": {
    call: {
      body: { escalationId: "esc-1" },
      id: "al-1",
      names: { ...alert, escalation: "Wake them" },
    },
  },
  "ops::execute-alert-action": {
    call: { body: { actionName: "restart" }, id: "al-1", names: alert },
  },
  "ops::integration-outgoing-filters-update": {
    call: {
      body: {
        conditionMatchType: "match-all-conditions",
        conditions: [
          {
            expectedValue: "P1",
            field: "priority",
            key: "level",
            not: false,
            operation: "equals",
          },
        ],
      },
      integrationId: "int-1",
      names: { integration: "Pager" },
    },
    others: { "body.conditionMatchType": "match-any-condition" },
  },
  "ops::ping-heartbeat": ping,
  "ops::ping-heartbeat-with-patch": ping,
  "ops::ping-heartbeat-with-post": ping,
  "ops::ping-heartbeat-with-put": ping,
  "ops::policies-create-global-policy": {
    call: {
      body: { order: 1 },
      names: { place: "0", policy: "Quiet hours" },
      policyId: "pol-1",
    },
  },
  "ops::reorder": {
    call: {
      body: { successorId: "act-2" },
      id: "act-1",
      integrationId: "int-1",
      names: { action: "Create", integration: "Pager", successor: "Close" },
    },
  },
  "ops::reorder-1": {
    call: {
      body: { successorId: "grp-2" },
      id: "grp-1",
      names: { action: "Forward", successor: "Update", sync: "Tickets" },
      syncId: "syn-1",
    },
  },
  "ops::snooze-alert": {
    call: {
      body: { endTime: "2027-01-02T09:00:00Z" },
      id: "al-1",
      names: alert,
    },
    others: { "body.endTime": "2027-01-03T09:00:00Z" },
  },
  "ops::sync-actions-reorder": {
    call: {
      body: { successorId: "act-2" },
      id: "act-1",
      names: { action: "Open", successor: "Shut", sync: "Tickets" },
      syncId: "syn-1",
    },
  },
  "ops::team-policies-create-global-policy": {
    call: {
      body: { order: 1 },
      names: { ...place, policy: "Quiet hours" },
      policyId: "pol-1",
      teamId: "team-1",
    },
  },
  "ops::team-policies-disable-global-policy": {
    call: {
      names: { ...team, policy: "Quiet hours" },
      policyId: "pol-1",
      teamId: "team-1",
    },
  },
  "ops::team-policies-enable-global-policy": {
    call: {
      names: { ...team, policy: "Quiet hours" },
      policyId: "pol-1",
      teamId: "team-1",
    },
  },
  "ops::unack-alert": { call: { id: "al-1", names: alert } },
  "ops::update-1": {
    call: {
      body: { to: "ada2@example.com" },
      id: "c-1",
      names: { contact: "email ada@example.com" },
    },
  },
  "ops::update-2": {
    call: {
      body: CONNECTION,
      id: "int-1",
      names: { ...team, integration: "Pager", owner: "the whole site" },
    },
  },
  "ops::update-alert-description": {
    call: { body: { description: "Since one" }, id: "al-1", names: alert },
  },
  "ops::update-alert-message": {
    call: { body: { message: "Disk nearly full" }, id: "al-1", names: alert },
  },
  "ops::update-alert-note": {
    call: {
      alertId: "al-1",
      body: { note: "On it now" },
      id: "n-2",
      names: { ...alert, note: "On it" },
    },
  },
  "ops::update-alert-priority": {
    call: {
      body: { priority: "P1" },
      id: "al-1",
      names: { ...alert, now: "P3" },
    },
    others: { "body.priority": "P2" },
  },
  "ops::update-escalation": [
    {
      call: {
        body: {
          description: "All of us",
          enabled: false,
          name: "Wake us",
          repeat: REPEAT,
        },
        id: "esc-1",
        names: { ...team, escalation: "Wake them" },
        teamId: "team-1",
      },
    },
    {
      call: {
        body: { enabled: true, rules: STEPS },
        id: "esc-1",
        names: {
          ...team,
          dropped: [],
          escalation: "Wake them",
          whom: ["Nights", "Painters"],
        },
        teamId: "team-1",
      },
      others: stepsOthers,
    },
  ],
  "ops::update-forwarding": {
    call: {
      body: { ...DATES, fromUserId: "u-1", toUserId: "u-2" },
      id: "fw-1",
      names: { now: TWO, people: ["Ada Lovelace", "Bentley Cook"] },
    },
    others: LATER,
  },
  "ops::update-global-maintenance": [
    {
      call: {
        body: { rules: maintenance.body.rules.slice(0, 1) },
        id: "m-1",
        names: { ...thisMaintenance, whom: ["Pager"] },
      },
      others: firstRuleOthers,
    },
    {
      call: {
        body: { rules: maintenance.body.rules.slice(1) },
        id: "m-1",
        names: { ...thisMaintenance, whom: ["Quiet hours"] },
      },
      others: lastRuleOthers,
    },
    {
      call: {
        body: { ...DATES, description: "More disks" },
        id: "m-1",
        names: thisMaintenance,
      },
      others: LATER,
    },
  ],
  "ops::update-heartbeat": {
    call: {
      body: BEAT,
      name: "backup",
      names: { ...beatNames, dropped: [] },
      teamId: "team-1",
    },
    others: beatOthers,
  },
  "ops::update-notification-rule": [
    {
      call: {
        body: { actionType: "create-alert", enabled: true, name: "By day" },
        id: "nr-1",
        names: { rule: "By day", tellsOf: "create-alert" },
      },
      others: { "body.actionType": "closed-alert" },
    },
    {
      call: {
        body: OWN_SCHEDULES,
        id: "nr-1",
        names: { dropped: [], rule: "By day", schedules: ["Nights"] },
      },
      others: scheduleOthers,
    },
    {
      call: {
        body: { ...UNPLACED_RULE, ...EVERY },
        id: "nr-1",
        names: { dropped: [], rule: "By day" },
      },
      instead: { "body.criteria.type": BY_CRITERIA },
      others: ruleOthers,
    },
    {
      call: BY_CRITERIA,
      instead: orderOf({
        body: { ...MORE_OF_IT, ...EVERY, order: 1 },
        id: "nr-1",
        names: { dropped: [], rule: "By day" },
      }),
      others: ownCriteriaOthers,
    },
    {
      call: {
        body: { ...MORE_OF_IT, ...EVERY, order: 1 },
        id: "nr-1",
        names: { dropped: [], rule: "By day" },
      },
      instead: {
        "body.criteria.type": BY_CRITERIA,
        ...kindOfHours({
          body: { ...UNPLACED_RULE, ...EVERY },
          id: "nr-1",
          names: { dropped: [], rule: "By day" },
        }),
      },
      others: moreOthers,
    },
  ],
  "ops::update-notification-rule-step": {
    call: {
      body: STEP,
      id: "st-1",
      names: { rule: "By day" },
      ruleId: "nr-1",
    },
    others: stepOthers,
  },
  "ops::update-override": {
    call: {
      alias: "ov-1",
      body: { ...DATES, responder: USER, rotationIds: ["rot-1"] },
      names: {
        ...schedule,
        dropped: ["every other rotation"],
        now: "nobody",
        rotations: ["Weekends"],
        whom: BENTLEY,
      },
      scheduleId: "sch-1",
    },
    instead: {
      "body.responder.type": {
        alias: "ov-1",
        body: { ...DATES, responder: { type: "noone" }, rotationIds: null },
        names: { ...schedule, now: "nobody" },
        scheduleId: "sch-1",
      },
    },
    others: LATER,
  },
  "ops::update-rotation": [
    {
      call: {
        body: {
          ...DATES,
          length: 2,
          name: "Weekends",
          participants: [USER],
          type: "daily",
        },
        id: "rot-1",
        names: {
          ...schedule,
          now: ["Bentley Cook", "nobody"],
          rotation: "Weekends",
          whom: BENTLEY,
        },
        scheduleId: "sch-1",
      },
      others: turnsOthers,
    },
    {
      call: {
        body: { length: 2, timeRestriction: DAILY },
        id: "rot-1",
        names: {
          ...schedule,
          now: ["Bentley Cook", "nobody"],
          rotation: "Weekends",
        },
        scheduleId: "sch-1",
      },
      instead: kindOfHours({
        body: { length: 3 },
        id: "rot-1",
        names: {
          ...schedule,
          now: ["Bentley Cook", "nobody"],
          rotation: "Weekends",
        },
        scheduleId: "sch-1",
      }),
      others: hoursOthers,
    },
  ],
  "ops::update-routing-rule": [
    {
      call: ofTheRule(ROUTE),
      instead: {
        ...orderOf(ofTheRule(NAMED_ROUTE)),
        "body.notify.type": ofTheRule(NAMED_ROUTE),
      },
      others: criteriaOthers,
    },
    {
      call: ofTheRule(NAMED_ROUTE),
      instead: { "body.notify.type": ofTheRule(ROUTE) },
    },
    {
      call: {
        ...RULE_ID,
        body: { timeRestriction: DAILY, timezone: "Europe/Paris" },
        names: { ...team, ...ruleNames },
        teamId: "team-1",
      },
      instead: { "body.timeRestriction.type": ofTheRule(ROUTE) },
      others: hoursOthers,
    },
  ],
  "ops::update-schedule": {
    call: {
      body: {
        description: "For the night",
        enabled: false,
        name: "Late",
        teamId: "team-1",
        timezone: "Europe/Paris",
      },
      id: "sch-1",
      names: { ...schedule, ...team },
    },
  },
  "ops::update-sync": {
    call: {
      body: CONNECTION,
      id: "syn-1",
      names: { ...team, owner: "the team Roofers", sync: "Tickets" },
    },
  },
  "ops::update-team-maintenance": [
    {
      call: {
        body: { rules: maintenance.body.rules.slice(0, 1) },
        id: "m-1",
        names: { ...team, ...thisMaintenance, whom: ["Pager"] },
        teamId: "team-1",
      },
      others: firstRuleOthers,
    },
    {
      call: {
        body: { rules: maintenance.body.rules.slice(1) },
        id: "m-1",
        names: { ...team, ...thisMaintenance, whom: ["Quiet hours"] },
        teamId: "team-1",
      },
      others: lastRuleOthers,
    },
    {
      call: {
        body: { ...DATES, description: "More disks" },
        id: "m-1",
        names: { ...team, ...thisMaintenance },
        teamId: "team-1",
      },
      others: LATER,
    },
  ],
} satisfies Readonly<Record<string, Example | readonly Example[]>>;

/** The same for the functions written by hand, by their ids without the worker's name. */
export const byHand = {
  "approvals::answer": {
    call: {
      approval_id: "3",
      decision: "approve",
      key: KEY,
      names: approval,
    },
    others: { decision: "decline" },
  },
  "attachments::add": {
    call: {
      comment: "The log",
      files: [
        { base64: "aGVsbG8=", content_type: "text/plain", name: "a.txt" },
      ],
      key: KEY,
      names: request,
      public: true,
    },
    others: { "files.0.base64": "aGVsbG9v" },
  },
  "comments::create": {
    call: { key: KEY, names: request, public: true, text: "Done" },
  },
  "customers::add": {
    call: {
      account_ids: ["u-2"],
      names: { desk: "Help desk", people: BENTLEY },
      service_desk_id: "1",
    },
  },
  "customers::create": {
    call: { display_name: "Grace", email: "grace@example.com" },
    others: { email: "ada@example.com" },
  },
  "requests::create": {
    call: {
      description: "It blinks",
      fields: { customfield_10010: { id: "101" }, priority: { id: "2" } },
      names: {
        choices: ["Left", "High"],
        desk: "Help desk",
        fields: ["Side"],
        people: BENTLEY,
        type: "Report a problem",
      },
      on_behalf_of: "u-2",
      request_type_id: "11",
      service_desk_id: "1",
      summary: TITLE,
    },
  },
  "requests::transition": {
    call: {
      comment: "Fixed",
      key: KEY,
      names: { ...request, transition: "Resolve this issue" },
      transition_id: "761",
    },
  },
} satisfies Readonly<Record<string, Example | readonly Example[]>>;
