// Atlassian answering each look-up in the shape its references document, about the things
// tests/examples.ts names, and the worker on it with approval-gate standing in. What is sent is
// kept as `<method> <path>`, the site's prefix left out.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import type { Given } from "atlassian";
import { withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import type { Schema } from "effect";
import { Effect, Layer, Option } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";

import { served } from "../src/functions.ts";
import { MORE_SCOPES, service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const SITE = {
  id: "c0ffee00-0000-4000-8000-000000000001",
  name: "example",
  url: "https://example.atlassian.net",
};
export const DESK = "/rest/servicedeskapi";
export const JIRA = "/rest/api/3";
export const ASSETS = "/jsm/assets/workspace/ws-1/v1";
export const OPS = "/ops";

const REQUEST = {
  currentStatus: { status: "Waiting for support" },
  issueId: "10001",
  issueKey: "HELP-1",
  reporter: { accountId: "u-1", displayName: "Ada Lovelace" },
  requestFieldValues: [
    { fieldId: "summary", label: "Summary", value: "Screen broken" },
  ],
  requestTypeId: "11",
  serviceDeskId: "1",
};
const ALERT = {
  description: "Since noon",
  id: "al-1",
  message: "Disk full",
  owner: "u-1",
  priority: "P3",
  responders: [{ id: "team-1", type: "team" }],
  snoozed: false,
  tinyId: "17",
};
const STEPS = [
  {
    condition: "if-not-acked",
    delay: 5,
    notifyType: "default",
    recipient: { id: "sch-1", type: "schedule" },
  },
];
const LAPTOP = {
  attributes: [
    {
      objectAttributeValues: [{ value: "Ada's laptop" }],
      objectTypeAttributeId: "1",
    },
    {
      objectAttributeValues: [
        {
          displayValue: "Desk 9",
          referencedObject: { objectKey: "ITSM-9" },
          value: null,
        },
      ],
      objectTypeAttributeId: "2",
    },
    {
      objectAttributeValues: [{ user: { displayName: "Ada", key: "u-1" } }],
      objectTypeAttributeId: "3",
    },
    {
      objectAttributeValues: [{ status: { id: "8", name: "Spare" } }],
      objectTypeAttributeId: "4",
    },
  ],
  id: "88",
  label: "Ada's laptop",
  objectKey: "ITSM-88",
  objectType: { id: "23", name: "Laptop" },
};
const TEAM = `${OPS}/teams/team-1`;
const MAINTENANCE = {
  description: "New disks",
  endDate: "2026-12-02T09:00:00Z",
  id: "m-1",
  rules: [{ entity: { id: "int-1", type: "integration" }, state: "disabled" }],
  startDate: "2026-12-01T09:00:00Z",
};

/** What Atlassian answers a read of each path with; a person by their account id. */
export const THERE = {
  [`${ASSETS}/config/statustype/9`]: {
    category: 1,
    id: "9",
    name: "In use",
    objectSchemaId: "3",
  },
  [`${ASSETS}/icon/7`]: { id: "7", name: "Monitor" },
  [`${ASSETS}/importsource/imp-1`]: { id: "imp-1", name: "Laptops" },
  [`${ASSETS}/importsource/imp-1/executions/run-1/status`]: {
    status: "PROCESSING",
  },
  [`${ASSETS}/importsource/imp-1/importschedule/is-1`]: {
    id: "is-1",
    importSourceId: "imp-1",
    runInterval: "P1D",
    startTime: "2027-01-04T08:00:00Z",
  },
  [`${ASSETS}/object/88`]: LAPTOP,
  [`${ASSETS}/object/88/referenceinfo`]: [
    { numberOfReferencedObjects: 2, objectType: { id: "23", name: "Laptop" } },
    { numberOfReferencedObjects: 1, objectType: { id: "20", name: "Desk" } },
  ],
  [`${ASSETS}/object/aql`]: {
    values: [{ id: "7", label: "Desk 7", objectKey: "ITSM-7" }],
  },
  [`${ASSETS}/objectconnectedtickets/88/tickets`]: {
    tickets: [{ key: "HELP-1" }, { key: "HELP-2" }],
  },
  [`${ASSETS}/objectschema/3`]: {
    id: "3",
    name: "Assets",
    objectSchemaKey: "ITSM",
  },
  [`${ASSETS}/objecttype/20`]: { id: "20", name: "Hardware", position: 0 },
  [`${ASSETS}/objecttype/23`]: {
    abstractObjectType: false,
    id: "23",
    inherited: false,
    name: "Laptop",
    parentObjectTypeId: 20,
    position: 2,
  },
  [`${ASSETS}/objecttype/23/attributes`]: [
    { id: "1", name: "Name", type: 0 },
    { id: "2", name: "Desk", type: 1 },
    { id: "3", name: "Owner", type: 2 },
    { id: "4", name: "State", type: 7 },
    { id: "5", name: "Project", type: 6 },
  ],
  [`${DESK}/organization/5`]: { id: "5", name: "Acme" },
  [`${DESK}/request/HELP-1`]: REQUEST,
  [`${DESK}/request/HELP-1/approval/3`]: { id: "3", name: "Manager approval" },
  [`${DESK}/request/HELP-1/feedback`]: {
    comment: { body: "Quick help" },
    rating: 4,
    type: "csat",
  },
  [`${DESK}/request/HELP-1/transition`]: {
    values: [{ id: "761", name: "Resolve this issue" }],
  },
  [`${DESK}/servicedesk/1`]: {
    id: "1",
    projectKey: "HELP",
    projectName: "Help desk",
  },
  [`${DESK}/servicedesk/1/requesttype/11`]: {
    id: "11",
    name: "Report a problem",
  },
  [`${DESK}/servicedesk/1/requesttype/11/field`]: {
    requestTypeFields: [
      {
        fieldId: "customfield_10010",
        name: "Side",
        validValues: [
          {
            children: [{ children: [], label: "Right", value: "102" }],
            label: "Left",
            value: "101",
          },
        ],
      },
      {
        fieldId: "priority",
        name: "Priority",
        validValues: [{ children: [], label: "High", value: "2" }],
      },
    ],
  },
  [`${JIRA}/issuetype/10001`]: { id: "10001", name: "Task" },
  [`${JIRA}/user?accountId=u-1`]: { displayName: "Ada Lovelace" },
  [`${JIRA}/user?accountId=u-2`]: { displayName: "Bentley Cook" },
  [`${OPS}/alerts/al-1`]: ALERT,
  [`${OPS}/alerts/policies/pol-1`]: {
    enabled: true,
    id: "pol-1",
    name: "Quiet hours",
    order: 0,
    type: "alert",
  },
  [`${OPS}/alerts/al-1/notes`]: {
    links: { next: "https://example.com/notes?size=100&after=n-1" },
    values: [{ id: "n-1", note: "First" }],
  },
  [`${OPS}/alerts/al-1/notes?after=n-1`]: {
    links: {},
    values: [{ id: "n-2", note: "On it" }],
  },
  [`${OPS}/forwarding-rules/fw-1`]: {
    endDate: "2026-12-02T09:00:00Z",
    fromUserId: "u-2",
    id: "fw-1",
    startDate: "2026-12-01T09:00:00Z",
    toUserId: "u-1",
  },
  [`${OPS}/integrations/int-1`]: {
    enabled: false,
    id: "int-1",
    name: "Pager",
    teamId: null,
  },
  [`${OPS}/integrations/int-1/actions/act-1`]: { id: "act-1", name: "Create" },
  [`${OPS}/integrations/int-1/actions/act-2`]: { id: "act-2", name: "Close" },
  [`${OPS}/integrations/int-1/outgoing/alert-filter/main`]: {
    conditionMatchType: "match-all",
    conditions: [],
  },
  [`${OPS}/maintenances/m-1`]: MAINTENANCE,
  [`${OPS}/notification-rules/nr-1`]: {
    actionType: "create-alert",
    enabled: true,
    id: "nr-1",
    name: "By day",
  },
  [`${OPS}/notification-rules/nr-1/steps/st-1`]: {
    contact: { method: "sms", to: "+1 555 010 0000" },
    enabled: true,
    id: "st-1",
    sendAfter: 0,
  },
  [`${OPS}/roles/role-1`]: {
    disallowedRights: ["logs-page"],
    extendedRole: "user",
    grantedRights: ["alert-delete"],
    id: "role-1",
    name: "Night watch",
  },
  [`${OPS}/schedules/sch-1`]: {
    enabled: true,
    id: "sch-1",
    name: "Nights",
    teamId: "team-1",
    timezone: "Europe/Paris",
  },
  [`${OPS}/schedules/sch-1/overrides/ov-1`]: {
    alias: "ov-1",
    endDate: "2026-12-02T09:00:00Z",
    responder: { type: "noone" },
    startDate: "2026-12-01T09:00:00Z",
  },
  [`${OPS}/schedules/sch-1/rotations/rot-1`]: {
    id: "rot-1",
    length: 1,
    name: "Weekends",
    participants: [{ id: "u-2", type: "user" }, { type: "noone" }],
    startDate: "2026-12-01T09:00:00Z",
    type: "weekly",
  },
  [`${OPS}/syncs/syn-1`]: {
    enabled: true,
    id: "syn-1",
    name: "Tickets",
    teamId: "team-1",
  },
  [`${OPS}/syncs/syn-1/action-groups/grp-1`]: { id: "grp-1", name: "Forward" },
  [`${OPS}/syncs/syn-1/action-groups/grp-2`]: { id: "grp-2", name: "Update" },
  [`${OPS}/syncs/syn-1/actions/act-1`]: { id: "act-1", name: "Open" },
  [`${OPS}/syncs/syn-1/actions/act-2`]: { id: "act-2", name: "Shut" },
  [`${OPS}/teams`]: [
    { teamId: "team-1", teamName: "Roofers" },
    { teamId: "team-2", teamName: "Painters" },
  ],
  [`${TEAM}/escalations/esc-1`]: {
    enabled: true,
    id: "esc-1",
    name: "Wake them",
    rules: STEPS,
  },
  [`${TEAM}/heartbeats`]: {
    links: {},
    values: [{ enabled: true, interval: 10, name: "backup" }],
  },
  [`${TEAM}/maintenances/m-1`]: { ...MAINTENANCE, teamId: "team-1" },
  [`${TEAM}/policies/pol-1`]: {
    enabled: true,
    id: "pol-1",
    name: "Quiet hours",
    order: 0,
    type: "alert",
  },
  [`${TEAM}/routing-rules/rr-1`]: {
    id: "rr-1",
    name: "At night",
    notify: { type: "none" },
    order: 0,
  },
  [`${OPS}/users/contacts/c-1`]: {
    id: "c-1",
    method: "email",
    status: { enabled: true },
    to: "ada@example.com",
  },
} satisfies Readonly<Record<string, Schema.Json>>;

export type There = Readonly<Record<string, Schema.Json>>;

/** One call as an agent makes it: whether the person allowed it, and what Atlassian holds meanwhile. */
export interface Asked {
  readonly contract: FunctionSpec<Given, unknown, unknown>;
  readonly input: Given;
  readonly allowed: boolean;
  readonly there: There;
  /** What Atlassian answers the change with, when not `MADE`. */
  readonly made?: Schema.Json;
}

const FROM_AGENT = { metadata: { __harness_session: "s_1" } };

const sites = Layer.mergeAll(
  settings.of({ default_site: "", page_size: 25 }),
  Layer.succeed(
    SiteLookup,
    SiteLookup.of({
      list: () => Effect.succeed([SITE]),
      resolve: () => Effect.succeed({ account: "work", site: SITE }),
    })
  ),
  Layer.succeed(
    TenantLookup,
    TenantLookup.of({ cloudId: () => Effect.succeed(Option.some(SITE.id)) })
  )
);

/** A path as the tests write it: without the site, Operations' own prefix short. */
const shortly = (path: string) =>
  path
    .replace(`/ex/jira/${SITE.id}`, "")
    .replace(`/jsm/ops/api/${SITE.id}/v1`, OPS);

/** The one POST that only reads: Assets' search. */
const isRead = ({ method, path }: Sent) =>
  method === "GET" || path.endsWith("/object/aql");

const PING = "/heartbeats/ping";

/** What Atlassian answers a change, enough for the functions written by hand. */
const MADE = {
  ...REQUEST,
  accountId: "u-9",
  attachments: { values: [{ filename: "a.txt" }] },
  body: "Done",
  id: "10200",
  name: "Manager approval",
  temporaryAttachments: [{ temporaryAttachmentId: "temp-1" }],
};

const { auth } = service.service;
export const GRANTED = {
  before: auth.type === "oauth2" ? auth.scopes : [],
  since: auth.type === "oauth2" ? [...auth.scopes, ...MORE_SCOPES] : [],
};

/**
 * Makes each call in turn on one worker, and gives what came of it, what was sent and the bodies of
 * the changes. A path Atlassian does not hold is its 404.
 */
export const make = async (
  calls: readonly Asked[],
  granted: keyof typeof GRANTED = "since"
) => {
  const gate = new GateStandIn();
  let there: There = {};
  let sent: string[] = [];
  let bodies: unknown[] = [];
  let made: Asked["made"];
  const answer = (one: Sent) => {
    const path = shortly(one.path);
    const reads = isRead(one);
    sent.push(`${reads ? "GET" : one.method} ${path}`);
    if (!reads || path.endsWith(PING)) {
      bodies.push(one.body);
      return { body: made ?? MADE, status: 200 };
    }
    const asked = Object.entries(one.query ?? {}).map(
      ([name, value]) => `${path}?${name}=${value}`
    );
    const held = [...asked, path]
      .map((each) => there[each])
      .find((each) => each !== undefined);
    return held === undefined
      ? { body: { errorMessage: "Not found" }, status: 404 }
      : { body: held, status: 200 };
  };
  const { run } = withConnect(
    Layer.mergeAll(served.pipe(Layer.provide(sites)), serve(gate.consume)),
    answer,
    {
      account: { scopes: [...GRANTED[granted]] },
      caller: { worker: "harness" },
      service: service.service,
    }
  );
  const all = await run(
    Effect.all(
      calls.map((each) =>
        Effect.gen(function* makes() {
          ({ made, there } = each);
          sent = [];
          bodies = [];
          gate.clear();
          if (each.allowed) {
            gate.allow(each.contract, each.input, "s_1");
          }
          const result = yield* Effect.result(
            call(each.contract, each.input, FROM_AGENT)
          );
          return { bodies, result, sent };
        })
      )
    )
  );
  assert.ok(all._tag === "Success", JSON.stringify(all));
  return all.success;
};

/** What was sent that changes something: everything but the reads; a ping reads nothing. */
export const changesIn = (sent: readonly string[]) =>
  sent.filter((one) => !one.startsWith("GET ") || one.endsWith(PING));
