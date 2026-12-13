// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. Every path starts with the site's
// cloud id, which the site's send fills in; the ids after it come from the call or, for a service
// desk or an Assets workspace, from Atlassian's own answer.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import { wentTo, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer, Option } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  addAttachments,
  answerApproval,
  apiGetCustomerRequests,
  apiGetProperty,
  assetsObjectFind,
  createComment,
  createRequest,
  downloadAttachment,
  getRequest,
  listApprovals,
  listComments,
  listRequestFields,
  listRequests,
  listRequestTypes,
  listServiceDesks,
  listTransitions,
  opsExportOnCalls,
  opsExportTimeline,
  opsGetOverride,
  opsListSchedules,
  searchAssets,
  transitionRequest,
} from "../src/contracts.ts";
import { served } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

const SITE = {
  id: "c0ffee00-0000-4000-8000-000000000001",
  name: "example",
  url: "https://example.atlassian.net",
};

// The site lookup answers the one site at once, so the requests sent are the function's own.
const sites = Layer.mergeAll(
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

const functions = served.pipe(
  Layer.provide(
    Layer.mergeAll(settings.of({ default_site: "", page_size: 25 }), sites)
  )
);

const ROOT = `/ex/jira/${SITE.id}`;
const API = `${ROOT}/rest/servicedeskapi`;

// Ids Atlassian answers with, a space and a slash in each, so how the next path encodes them shows.
const DESK = "7 /x";
const WORKSPACE = "ws 1/a";

/** What the fake Service Management answers: a file for a download, else what the path reads. */
const answer = ({ path }: Sent): Answer => {
  if (/\/attachment\/\d+(?:\/thumbnail)?$/u.test(path)) {
    return { body: "AAAA", content_type: "image/png", status: 200 };
  }
  if (path.endsWith("/assets/workspace")) {
    return { body: { values: [{ workspaceId: WORKSPACE }] }, status: 200 };
  }
  if (path.startsWith("/jsm/ops/") && path.endsWith(".ics")) {
    return { body: "QkVHSU4=", content_type: "text/calendar", status: 200 };
  }
  return {
    body: {
      id: "1",
      issueId: "10001",
      issueKey: "HELP-12",
      requestTypeFields: [],
      requestTypeId: "3",
      serviceDeskId: DESK,
      temporaryAttachments: [{ temporaryAttachmentId: "tmp-1" }],
      values: [],
    },
    status: 200,
  };
};

const FILE = { base64: "AAAA", content_type: "text/plain", name: "a.txt" };

const cases = [
  [
    "listing service desks",
    call(listServiceDesks, { start: 5 }),
    [`GET ${API}/servicedesk?limit=25&start=5`],
  ],
  [
    "listing a desk's request types",
    call(listRequestTypes, {
      query: "Q3 plan/draft",
      service_desk_id: "7",
    }),
    [
      `GET ${API}/servicedesk/7/requesttype?limit=25&searchQuery=Q3+plan%2Fdraft`,
    ],
  ],
  [
    "listing a request type's fields",
    call(listRequestFields, { request_type_id: "3", service_desk_id: "7" }),
    [`GET ${API}/servicedesk/7/requesttype/3/field`],
  ],
  [
    "listing requests",
    call(listRequests, { query: "a.b+c@example.com", service_desk_id: "7" }),
    [
      `GET ${API}/request?limit=25&searchTerm=a.b%2Bc%40example.com&serviceDeskId=7`,
    ],
  ],
  [
    "getting a request",
    call(getRequest, { key: "HELP-12" }),
    [`GET ${API}/request/HELP-12`],
  ],
  [
    "raising a request",
    call(createRequest, {
      request_type_id: "3",
      service_desk_id: "7",
      summary: "Q3 plan/draft",
    }),
    [`POST ${API}/request`],
  ],
  [
    "listing a request's comments",
    call(listComments, { key: "10001", public_only: true }),
    [`GET ${API}/request/10001/comment?internal=false&limit=25`],
  ],
  [
    "commenting on a request",
    call(createComment, { key: "HELP-12", text: "Q3 plan/draft" }),
    [`POST ${API}/request/HELP-12/comment`],
  ],
  [
    "listing a request's transitions",
    call(listTransitions, { key: "HELP-12" }),
    [`GET ${API}/request/HELP-12/transition`],
  ],
  [
    "moving a request",
    call(transitionRequest, { key: "HELP-12", transition_id: "21" }),
    [`POST ${API}/request/HELP-12/transition`],
  ],
  [
    "listing a request's approvals",
    call(listApprovals, { key: "HELP-12" }),
    [`GET ${API}/request/HELP-12/approval`],
  ],
  [
    "answering an approval",
    call(answerApproval, {
      approval_id: "4",
      decision: "approve",
      key: "HELP-12",
    }),
    [`POST ${API}/request/HELP-12/approval/4`],
  ],
  [
    "searching Assets in the site's workspace",
    call(searchAssets, { aql: 'Owner = "Ada"', start: 10 }),
    [
      `GET ${API}/assets/workspace`,
      `POST ${ROOT}/jsm/assets/workspace/ws%201%2Fa/v1/object/aql?includeAttributes=false&maxResults=25&startAt=10`,
    ],
  ],
  [
    "attaching files to a request, through its service desk",
    call(addAttachments, { files: [FILE], key: "HELP-12" }),
    [
      `GET ${API}/request/HELP-12`,
      `POST ${API}/servicedesk/7%20%2Fx/attachTemporaryFile`,
      `POST ${API}/request/HELP-12/attachment`,
    ],
  ],
  [
    "downloading an attachment",
    call(downloadAttachment, { attachment_id: "55", key: "HELP-12" }),
    [`GET ${API}/request/HELP-12/attachment/55`],
  ],
  [
    "downloading an attachment's thumbnail",
    call(downloadAttachment, {
      attachment_id: "55",
      key: "HELP-12",
      thumbnail: true,
    }),
    [`GET ${API}/request/HELP-12/attachment/55/thumbnail`],
  ],
  [
    "a generated operation with path parameters",
    call(apiGetProperty, {
      organizationId: "1",
      propertyKey: "Q3 plan/draft a.b+c@example.com",
    }),
    [
      `GET ${API}/organization/1/property/Q3%20plan%2Fdraft%20a.b%2Bc%40example.com`,
    ],
  ],
  [
    "a generated operation with a list sent as the name repeated",
    call(apiGetCustomerRequests, {
      expand: ["serviceDesk"],
      requestOwnership: ["OWNED_REQUESTS", "a b/c+d"],
    }),
    [
      `GET ${API}/request?requestOwnership=OWNED_REQUESTS&requestOwnership=a%20b%2Fc%2Bd&expand=serviceDesk`,
    ],
  ],
  [
    "a repeated list with an empty item",
    call(apiGetCustomerRequests, { requestOwnership: ["OWNED_REQUESTS", ""] }),
    [`GET ${API}/request?requestOwnership=OWNED_REQUESTS&requestOwnership=`],
  ],
  [
    "a generated Assets operation under its workspace",
    call(assetsObjectFind, { id: "9", workspaceId: WORKSPACE }),
    [`GET ${ROOT}/jsm/assets/workspace/ws%201%2Fa/v1/object/9`],
  ],
  [
    "a generated Operations call, the site's cloud id in its own path",
    call(opsListSchedules, { expand: ["rotation", "a b"], query: "Q3" }),
    [
      `GET /jsm/ops/api/${SITE.id}/v1/schedules?expand=rotation&expand=a%20b&query=Q3`,
    ],
  ],
  [
    "a generated Operations call with free-text path parameters",
    call(opsGetOverride, { alias: "Q3 plan/draft", scheduleId: "s 1" }),
    [
      `GET /jsm/ops/api/${SITE.id}/v1/schedules/s%201/overrides/Q3%20plan%2Fdraft`,
    ],
  ],
  [
    "a generated Operations download whose segment ends after its parameter",
    call(opsExportTimeline, { scheduleId: "s 1" }),
    [`GET /jsm/ops/api/${SITE.id}/v1/schedules/s%201.ics`],
  ],
  [
    "a generated Operations download named by a user, its parameter right before .ics",
    call(opsExportOnCalls, { userIdentifier: "a b+c" }),
    [`GET /jsm/ops/api/${SITE.id}/v1/schedules/on-calls/a%20b%2Bc.ics`],
  ],
] as const;

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(functions, answer);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}
