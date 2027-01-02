// Jira answering each look-up in the shape its reference documents, about the things
// tests/examples.ts names, and the worker on it with approval-gate standing in. What is sent is
// kept as `<method> <path>`, the site's prefix left out.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import type { Given } from "atlassian";
import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Option, Schema } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { GateStandIn } from "person-approval/testing";
import { onTestFinished } from "vitest";

import { functions } from "../src/api.ts";
import { served } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";

const SITE = {
  id: "c0ffee00-0000-4000-8000-000000000001",
  name: "example",
  url: "https://example.atlassian.net",
};
const PREFIX = `/ex/jira/${SITE.id}`;
const API = "/rest/api/3";
const AGILE = "/rest/agile/1.0";

const BENTLEY = { accountId: "u-2", displayName: "Bentley Cook" };
const titled = (
  key: string,
  summary: string,
  below: readonly string[] = []
) => ({
  fields: {
    customfield_10023: { id: "502", value: "Green" },
    customfield_10024: 3,
    assignee: BENTLEY,
    duedate: null,
    priority: { id: "3", name: "Medium" },
    labels: ["roof"],
    project: { id: "10000", key: "WEB" },
    subtasks: below.map((sub) => ({ id: "1", key: sub })),
    summary,
    updated: "2026-12-08",
  },
  id: "10001",
  key,
});
const planned = { fields: { epic: null, sprint: { id: 7, name: "Sprint 7" } } };
const ADA = {
  accountId: "5b10ac8d82e05b22cc7d4ef5",
  displayName: "Ada Lovelace",
};
const VERSION = { id: "10010", name: "2.0", projectId: 10_000 };
const PROJECT = {
  id: "10000",
  key: "WEB",
  name: "Website",
  projectTypeKey: "software",
};
const SHARED = {
  editPermissions: [{ group: { name: "editors" }, id: 1, type: "group" }],
  sharePermissions: [{ id: 2, project: PROJECT, type: "project" }],
};
const WEB_LINK = {
  id: 10_040,
  object: { title: "Roof", url: "https://example.com/roof" },
};

const RESTRICTED = {
  identifier: "Developers",
  type: "role",
  value: "Developers",
};

/** What Jira answers a GET of each path with. */
export const THERE = {
  [`${AGILE}/board/7`]: { id: 7, name: "Roof", type: "scrum" },
  [`${AGILE}/board/7/features`]: {
    features: [
      {
        boardFeature: "SPRINTS",
        featureId: "jsw.agility.sprints",
        state: "ENABLED",
      },
      {
        boardFeature: "BACKLOG",
        featureId: "jsw.agility.backlog",
        state: "DISABLED",
      },
    ],
  },
  [`${AGILE}/epic/PROJ-5`]: {
    done: false,
    id: 5,
    name: "Roof",
    summary: "The roof",
  },
  [`${AGILE}/issue/PROJ-1`]: planned,
  [`${AGILE}/issue/PROJ-1/estimation`]: {
    fieldId: "customfield_1",
    value: "5.0",
  },
  [`${AGILE}/issue/PROJ-2`]: planned,
  [`${AGILE}/sprint/8`]: {
    goal: "Dry",
    id: 8,
    name: "Sprint 8",
    state: "future",
  },
  [`${AGILE}/sprint/9`]: { id: 9, name: "Sprint 9", state: "future" },
  [`${API}/announcementBanner`]: {
    isEnabled: false,
    message: "",
    visibility: "private",
  },
  [`${API}/attachment/10050`]: { filename: "a.txt", id: 10_050 },
  [`${API}/component/10020`]: { id: "10020", name: "Tiles", projectId: 10_000 },
  [`${API}/component/10021`]: {
    id: "10021",
    name: "Gutters",
    projectId: 10_000,
  },
  [`${API}/dashboard/10000`]: {
    ...SHARED,
    id: "10000",
    name: "Roof",
    owner: BENTLEY,
  },
  [`${API}/dashboard/10000/gadget`]: {
    gadgets: [{ id: 6, title: "Open ones" }],
  },
  [`${API}/customFieldOption/501`]: { value: "Red" },
  [`${API}/priority/2`]: { id: "2", name: "High" },
  [`${API}/field`]: [
    { id: "summary", name: "Summary" },
    { id: "customfield_10023", name: "Colour" },
    { id: "customfield_10024", name: "Points" },
  ],
  [`${API}/field/customfield_10023/context`]: {
    isLast: true,
    values: [{ id: "700", isGlobalContext: false, name: "Two of them" }],
  },
  [`${API}/field/customfield_10023/context/700/option`]: {
    isLast: true,
    values: [
      { disabled: false, id: "501", value: "Red" },
      { disabled: false, id: "502", value: "Green" },
    ],
  },
  [`${API}/field/customfield_10023/context/projectmapping`]: {
    isLast: true,
    values: [
      { contextId: "700", projectId: "10000" },
      { contextId: "700", projectId: "10001" },
    ],
  },
  [`${API}/filter/10001`]: {
    jql: "project = WEB",
    ...SHARED,
    id: "10001",
    name: "All of it",
    owner: BENTLEY,
  },
  [`${API}/filter/10001/columns`]: [{ label: "Key", value: "issuekey" }],
  [`${API}/filter/10001/permission/5`]: {
    group: { name: "roofers" },
    id: 5,
    type: "group",
  },
  [`${API}/filter/defaultShareScope`]: { scope: "PRIVATE" },
  [`${API}/filter/search`]: {
    isLast: true,
    values: [{ ...SHARED, id: "10001", name: "All of it", owner: BENTLEY }],
  },
  [`${API}/issue/PROJ-1`]: titled("PROJ-1", "Fix the roof"),
  [`${API}/issue/PROJ-1/comment/100`]: {
    author: BENTLEY,
    body: {
      content: [
        { content: [{ text: "Looks fine", type: "text" }], type: "paragraph" },
      ],
      type: "doc",
      version: 1,
    },
    created: "2026-12-08",
    id: "100",
    jsdPublic: true,
    updated: "2026-12-08",
    visibility: RESTRICTED,
  },
  [`${API}/issue/PROJ-1/remotelink`]: WEB_LINK,
  [`${API}/issue/PROJ-1/remotelink/10040`]: WEB_LINK,
  [`${API}/issue/PROJ-1/transitions`]: {
    transitions: [
      { id: "11", name: "Start", to: { name: "In Progress" } },
      { id: "21", name: "Finish", to: { name: "Done" } },
    ],
  },
  [`${API}/issue/PROJ-1/worklog/1`]: { author: ADA, id: "1", timeSpent: "1h" },
  [`${API}/issue/PROJ-1/worklog/2`]: {
    author: BENTLEY,
    id: "2",
    timeSpent: "2h",
  },
  [`${API}/issue/PROJ-1/worklog/100`]: {
    author: ADA,
    id: "100",
    timeSpent: "1h",
    visibility: RESTRICTED,
  },
  [`${API}/issue/PROJ-2`]: titled("PROJ-2", "Paint the door"),
  [`${API}/issue/PROJ-2/transitions`]: {
    transitions: [{ id: "11", name: "Start", to: { name: "In Progress" } }],
  },
  [`${API}/issue/PROJ-4`]: titled("PROJ-4", "Big one", ["PROJ-3"]),
  [`${API}/issue/PROJ-5`]: titled("PROJ-5", "The roof"),
  [`${API}/issueLink/10030`]: {
    id: "10030",
    inwardIssue: { key: "PROJ-1" },
    outwardIssue: { key: "PROJ-2" },
    type: { inward: "is blocked by", name: "Blocks", outward: "blocks" },
  },
  [`${API}/issuetype/10001`]: { id: "10001", name: "Task" },
  [`${API}/plans/plan/3`]: { id: 3, name: "2027" },
  [`${API}/plans/plan/3/team/planonly/4`]: { id: 4, name: "Roofers" },
  [`${API}/project/10000`]: PROJECT,
  [`${API}/project/10001`]: { id: "10001", key: "APP", name: "App" },
  [`${API}/project-template/live-template`]: {
    liveTemplateProjectIdReference: 10_000,
    name: "Roofs",
    projectTemplateKey: { key: "t-1" },
  },
  [`${API}/project/10000/email`]: { emailAddress: "jira@example.com" },
  [`${API}/project/APP`]: { id: "10001", key: "APP", name: "App" },
  [`${API}/project/WEB`]: PROJECT,
  [`${API}/project/WEB/role/10002`]: {
    actors: [
      {
        actorUser: { accountId: BENTLEY.accountId },
        displayName: "Bentley Cook",
        type: "atlassian-user-role-actor",
      },
      {
        actorGroup: { displayName: "editors", name: "editors" },
        displayName: "editors",
        type: "atlassian-group-role-actor",
      },
    ],
    id: 10_002,
    name: "Developers",
  },
  // Only the search says how many issues a project has.
  [`${API}/project/search?status=live&status=archived`]: {
    values: [
      { id: "10009", insight: { totalIssueCount: 7 } },
      { id: "10000", insight: { totalIssueCount: 42 } },
    ],
  },
  [`${API}/project/search?status=archived&status=deleted`]: {
    values: [PROJECT],
  },
  [`${API}/project/WEB/features`]: {
    features: [
      { feature: "jsw.classic.backlog", state: "ENABLED" },
      { feature: "jsw.classic.roadmap", state: "DISABLED" },
    ],
  },
  [`${API}/projectCategory/10000`]: { id: "10000", name: "Internal" },
  [`${API}/role/10002`]: { id: 10_002, name: "Developers" },
  [`${API}/task/10641`]: { description: "Bulk edit", id: "10641" },
  [`${API}/user`]: ADA,
  [`${API}/version/10010`]: VERSION,
  [`${API}/version/10010/relatedwork`]: [
    { category: "Design", relatedWorkId: "w-1", title: "Sketch" },
  ],
  [`${API}/version/10011`]: { ...VERSION, id: "10011", name: "2.1" },
  [`${API}/version/10012`]: { ...VERSION, id: "10012", name: "2.2" },
  [`${API}/webhook`]: {
    values: [
      { events: ["comment_created"], id: 1, url: "https://example.com/h" },
    ],
  },
} satisfies Readonly<Record<string, Schema.Json>>;

/** What Jira answers a change made by a function written by hand. */
const MADE = {
  created: "2026-12-08",
  id: "10200",
  key: "PROJ-9",
  started: "2026-12-08",
  updated: "2026-12-08",
};

/** Where an issue, a comment or a logged time is made or changed. */
const ENTRY = /\/issue(?:\/[^/]+\/(?:comment|worklog)(?:\/\d+)?)?$/u;

/** Where Jira answers only the id of what it made. */
const PLAN = /\/plans\/plan(?:\/\d+\/(?:duplicate|team\/planonly))?$/u;

/** Where Jira answers a list of what it made. */
const LIST = /\/(?:attachments|permission)$/u;

const madeBy = (path: string): Schema.Json => {
  if (LIST.test(path)) {
    return [];
  }
  if (PLAN.test(path)) {
    return 11;
  }
  return ENTRY.test(path) ? MADE : {};
};

/** What a read asks with, in one order. */
const said = (query: NonNullable<Sent["query"]>) =>
  Object.entries(query)
    .toSorted(([one], [other]) => one.localeCompare(other))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");

/** One call as an agent makes it: whether the person allowed it, and what Jira holds meanwhile. */
export interface Asked {
  readonly contract: FunctionSpec<Given, unknown, unknown>;
  readonly input: Given;
  readonly allowed: boolean;
  readonly there: Readonly<Record<string, Schema.Json>>;
  /** What Jira answers the change with, when not what `madeBy` says. */
  readonly made?: Schema.Json | undefined;
  /** The person said yes without being shown the whole call. */
  readonly isGlanced?: true;
  /** All of what Jira answers the change with, a redirect among it. */
  readonly answers?: Answer | undefined;
}

const COUNTING = new Set(
  Object.entries(functions.marks).flatMap(([key, mark]) =>
    "asks" in mark && mark.asks.counts ? [`jira::${key}`] : []
  )
);
const MANY_ISSUES = `${API}/issue/bulkfetch`;
const Wanted = Schema.Struct({
  fields: Schema.Array(Schema.String),
  issueIdsOrKeys: Schema.Array(Schema.String),
});
const Held = Schema.Struct({
  fields: Schema.Record(Schema.String, Schema.Json),
  id: Schema.String,
  key: Schema.String,
});
/** Those of the wanted issues Jira holds, in no order it promises, each with the wanted fields it has. */
const manyIssues = (
  there: Asked["there"],
  { fields, issueIdsOrKeys }: typeof Wanted.Type
) =>
  issueIdsOrKeys
    .flatMap((key) =>
      Option.toArray(
        Schema.decodeUnknownOption(Held)(there[`${API}/issue/${key}`])
      )
    )
    .map((issue) => ({
      ...issue,
      fields: Object.fromEntries(
        Object.entries(issue.fields).filter(([field]) => fields.includes(field))
      ),
    }))
    .toReversed();

const FROM_AGENT = { metadata: { __harness_session: "s_1" } };

const sites = Layer.mergeAll(
  settings.of({
    default_site: "",
    due_limit: 1000,
    event_accounts: [],
    event_attempts: 5,
    page_size: 25,
    console_changes: "off" as const,
    poll_seconds: 60,
    watch_seconds: 60,
  }),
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

/**
 * Makes each call in turn on one worker, and gives what came of it, what was sent and the bodies of the changes. A path Jira
 * does not hold is its 404.
 */
export const make = async (calls: readonly Asked[]) => {
  const gate = new GateStandIn();
  // Only a signed answer says that the person was shown the whole call.
  onTestFinished(gate.holdKey());
  const { signing } = gate;
  let there: Asked["there"] = {};
  let sent: string[] = [];
  let bodies: unknown[] = [];
  let queries: string[] = [];
  let made: Asked["made"];
  let answers: Asked["answers"];
  const answer = ({ body, method, path, query }: Sent) => {
    const asked = path.replace(PREFIX, "");
    if (asked === MANY_ISSUES) {
      // A read, though Jira takes it as a POST.
      sent.push(`GET ${asked}`);
      return {
        body: {
          issues: manyIssues(there, Schema.decodeUnknownSync(Wanted)(body)),
        },
        status: 200,
      };
    }
    sent.push(`${method} ${asked}`);
    if (query !== undefined) {
      queries.push(`${asked}?${said(query)}`);
    }
    if (method !== "GET") {
      bodies.push(body);
      return answers ?? { body: made ?? madeBy(asked), status: 200 };
    }
    // A later page of a list is held under its own start.
    const held =
      there[`${asked}?startAt=${String(query?.startAt)}`] ?? there[asked];
    return held === undefined
      ? { body: { errorMessages: ["Not found"] }, status: 404 }
      : { body: held, status: 200 };
  };
  const { run } = withConnect(
    Layer.mergeAll(served.pipe(Layer.provide(sites)), serve(gate.consume)),
    answer,
    { caller: { worker: "harness" }, service: service.service }
  );
  const all = await run(
    Effect.all(
      calls.map((each) =>
        Effect.gen(function* makes() {
          ({ answers, made, there } = each);
          sent = [];
          bodies = [];
          queries = [];
          gate.clear();
          gate.signing = signing;
          if (each.allowed) {
            // One whose line can count instead of naming runs on nothing less, as at the gate.
            if (COUNTING.has(each.contract.id) && each.isGlanced !== true) {
              gate.allowShownWhole(each.contract, each.input, "s_1");
            } else {
              gate.allow(each.contract, each.input, "s_1");
            }
          }
          const result = yield* Effect.result(
            call(each.contract, each.input, FROM_AGENT)
          );
          return { bodies, queries, result, sent };
        })
      )
    )
  );
  assert.ok(all._tag === "Success", JSON.stringify(all));
  return all.success;
};
