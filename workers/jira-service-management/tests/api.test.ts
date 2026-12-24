// The generated functions, Assets and the routes not built yet, on a test worker with connect
// standing in and the fake Service Management behind it.
import assert from "node:assert/strict";

import { scopeRefusal } from "atlassian";
import type { OperationTable } from "atlassian";
import { tables } from "atlassian/tables";
import { SignInRequired } from "connect/service";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { functions } from "../src/api.ts";
import {
  addAttachments,
  apiGetAssetsWorkspaces,
  assetsAqlFindObjects,
  assetsGenerateBearerToken,
  assetsObjectFind,
  apiGetAttachmentContent,
  opsAddAttachment,
  opsCreateJecChannel,
  opsDeleteAlert,
  opsGet2,
  opsIntegrationsCreate,
  opsUpdate2,
  opsGetAttachment,
  opsGetJecChannel,
  opsGetOnCalls,
  opsListStakeholderCommsStakeholders,
  addCustomers,
  apiAddRequestParticipants,
  apiAttachTemporaryFile,
  apiCreateCommentWithAttachment,
  apiCreateOrganization,
  apiGetIssuesInQueue,
  apiGetQueues,
  apiGetSlaInformation,
  createCannedResponse,
  createCustomer,
  createQueue,
  downloadAttachment,
  getReport,
  listAutomationRules,
  listCannedResponses,
  listRequests,
  listSites,
  listSlaGoals,
  NotOffered,
  NotPossible,
  searchAssets,
  setPortalPassword,
  setAutomationRule,
  SiteNotFound,
  updatePortalSettings,
  updateRequestType,
  updateSlaGoals,
} from "../src/contracts.ts";
import { marks } from "../src/marks.ts";
import { MORE_SCOPES, service, TABLES, WITHHELD } from "../src/service.ts";
import { GRANTED, ok, worker } from "./worker.ts";

const PRINTER = { request: "Printer broken" };

test("every operation of the three documents is served, under its own segment", () => {
  assert.equal(
    functions.contracts.length,
    TABLES.reduce((sum, table) => sum + table.operations.length, 0)
  );
  assert.equal(functions.contracts.length, 71 + 64 + 248);
  const segments = new Set(
    functions.contracts.map(({ id }) => String(id.split("::")[1]))
  );
  assert.deepEqual(
    [...segments].toSorted((a, b) => a.localeCompare(b)),
    ["api", "assets", "ops"]
  );
});

test("every request carries the experimental opt-in and the upload token header", () => {
  assert.deepEqual(service.service.api.headers, {
    "X-Atlassian-Token": "no-check",
    "X-ExperimentalApi": "opt-in",
  });
});

test("no credential reaches a function: withheld wherever an answer carries one, creating a JEC channel, an Assets import token, or a body carrying a credential refused unsent", async () => {
  assert.deepEqual(service.service.api.withhold, WITHHELD);
  const { run, sent } = worker();
  const channel = ok(await run(call(opsGetJecChannel, { id: "ch-1" })));
  assert.doesNotMatch(JSON.stringify(channel), /jec-key-1/u);
  assert.match(JSON.stringify(channel), /"apiKey":"\[withheld\]"/u);
  // Withheld wherever an answer carries one, and the answer still reads: an integration's
  // properties (an object Atlassian documents) come back as [withheld] all the same.
  const answers = await Promise.all([
    run(call(assetsObjectFind, { id: "88", workspaceId: "ws-1" })),
    run(call(opsGet2, { id: "int-1" })),
    run(call(opsGetAttachment, { alertId: "al-1", id: "at-1" })),
  ]);
  const text = JSON.stringify(answers.map(ok));
  for (const secret of [
    /media-jwt-1/u,
    /hook-secret-1/u,
    /hooks\.example/u,
    /signed-1/u,
  ]) {
    assert.doesNotMatch(text, secret);
  }
  assert.match(text, /"mediaJwtToken":"\[withheld\]"/u);
  assert.match(text, /"typeSpecificProperties":"\[withheld\]"/u);
  assert.match(text, /"url":"\[withheld\]"/u);
  assert.match(text, /"objectKey":"ITSM-88"/u);
  const before = sent.length;
  const created = await run(
    call(opsCreateJecChannel, {
      body: {
        name: "Datacenter",
        ownerDomain: "public_ops",
        ownerId: "team-1",
      },
    })
  );
  assert.ok(
    created._tag === "Failure" && created.failure instanceof NotOffered
  );
  assert.match(created.failure.reason, /its key, a credential/u);
  assert.match(created.failure.route, /secret store/u);
  // An Assets import source's bearer token: refused whatever scopes the service asks for.
  const token = await run(
    call(assetsGenerateBearerToken, {
      importSourceId: "src-1",
      workspaceId: "ws-1",
    })
  );
  assert.ok(token._tag === "Failure" && token.failure instanceof NotOffered);
  assert.match(token.failure.reason, /bearer token/u);
  // A credential in a request body is not taken in clear: a webhook's headers, an API key.
  const hook = {
    name: "Deploys",
    type: "Webhook",
    typeSpecificProperties: { headers: { Authorization: "Bearer hook-1" } },
  };
  const bodies = await Promise.all([
    run(call(opsIntegrationsCreate, { body: hook })),
    run(
      call(opsUpdate2, {
        body: { typeSpecificProperties: hook.typeSpecificProperties },
        id: "int-1",
        names: { integration: "Deploys", owner: "the whole site" },
      })
    ),
  ]);
  for (const result of bodies) {
    assert.ok(result._tag === "Failure");
    assert.match(JSON.stringify(result), /not taken in clear/u);
  }
  assert.equal(sent.length, before);
});

test("what no route can do still has its function, which fails with NotPossible and sends nothing", async () => {
  const { run, sent } = worker();
  const before = sent.length;
  const result = await run(
    call(setPortalPassword, { customer: "customer@example.com" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotPossible);
  assert.match(result.failure.reason, /invite-customer/u);
  assert.equal(sent.length, before);
});

/** The operations of a table an account cannot call with what it was granted. */
const beyond = (table: OperationTable, granted: readonly string[]) =>
  table.operations.filter(
    (each) =>
      scopeRefusal(each, granted, "jira-service-management") !== undefined
  );

test("what a person does needs only what every account was granted; the later rights open the rest", () => {
  assert.deepEqual(beyond(tables.jiraServiceManagement, GRANTED.before), []);
  // Assets: imports, icons, and changing schemas, object types, attributes and statuses are an
  // administrator's. Operations: deleting, and stakeholder communications (status pages).
  const assets = beyond(tables.assets, GRANTED.before);
  const ops = beyond(tables.jiraServiceManagementOps, GRANTED.before);
  assert.deepEqual([assets.length, ops.length], [42, 102]);
  const names = new Set([...assets, ...ops].map((each) => each.name));
  for (const used of [
    "object-find",
    "object-create",
    "object-update",
    "object-delete",
    "objects-by-aql",
    "object-find-attributes",
    "object-connected-tickets",
    "schema-list",
    "list-schedules",
    "get-on-calls",
    "list-alerts",
    "ack-alert",
    "close-alert",
    "add-alert-note",
  ]) {
    assert.ok(!names.has(used), used);
  }
  // With them only what Atlassian offers no sign-in at all is left.
  assert.deepEqual(
    TABLES.flatMap((table) => beyond(table, GRANTED.since)).map(
      (each) => [each.name, each.oauth] as const
    ),
    [
      ["aql-find-objects", false],
      ["iql-find-objects", false],
      ["object-navigator-list-deprecated", false],
    ]
  );
});

test("an account from before the later rights stays on, and is asked to sign in again only for what needs them", async () => {
  // Connect turns a service on, and leaves it on, by these; the later ones never decide it.
  const { auth } = service.service;
  assert.ok(auth.type === "oauth2");
  assert.deepEqual(auth.more_scopes, MORE_SCOPES);
  assert.equal(auth.scopes.length, 24);
  assert.ok(MORE_SCOPES.every((scope) => !auth.scopes.includes(scope)));
  const { run, sent } = worker();
  ok(await run(call(opsGetOnCalls, { scheduleId: "sch-1" })));
  const before = sent.length;
  const result = await run(call(opsListStakeholderCommsStakeholders, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof SignInRequired,
    JSON.stringify(result)
  );
  assert.match(
    result.failure.reason,
    /did not grant read:stakeholder-comms\.stakeholder:jira-service-management/u
  );
  assert.match(result.failure.sign_in_url, /account=work/u);
  // Never sent: Atlassian's 401 would count against the sign-in.
  assert.equal(sent.length, before);
});

test("an account signed in since reads what the later rights open", async () => {
  const { run, sent } = worker({ granted: "since" });
  await run(call(opsListStakeholderCommsStakeholders, {}));
  assert.equal(sent.at(-1)?.method, "GET");
  assert.match(sent.at(-1)?.path ?? "", /stakeholder-comms/u);
});

test("a write only the later rights open refuses, or asks and then tells an older account to sign in again", async () => {
  const writes = TABLES.flatMap((table) =>
    beyond(table, GRANTED.before)
      .filter((each) => each.oauth && each.effect === "write")
      .map((each) => `${table.segment}::${each.name}`)
  );
  assert.equal(writes.length, 87);
  assert.deepEqual(
    writes.filter((key) => !("refuses" in (marks[key] ?? {}))).toSorted(),
    [
      "assets::cancel-import",
      "assets::delete-import-schedule",
      "assets::object-type-change-position",
      "assets::object-type-create",
      "assets::object-type-update",
      "assets::reference-type-create",
      "assets::schema-create",
      "assets::schema-update",
      "assets::status-create",
      "assets::status-update",
      "ops::delete-global-maintenance",
      "ops::delete-global-policies",
    ]
  );
  for (const granted of ["before", "since"] as const) {
    const { run, sent } = worker({ granted });
    // oxlint-disable-next-line no-await-in-loop -- one after the other keeps the failure readable
    const result = await run(call(opsDeleteAlert, { id: "al-1" }));
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered
    );
    assert.match(result.failure.reason, /does not say yet/u);
    assert.deepEqual(sent, []);
  }
});

test("a generated read: a desk's queues and the requests in one, and a request's SLAs", async () => {
  const { run, sent } = worker();
  const queues = ok(await run(call(apiGetQueues, { serviceDeskId: "1" })));
  assert.equal(
    sent.at(-1)?.path,
    "/ex/jira/cloud-1/rest/servicedeskapi/servicedesk/1/queue"
  );
  assert.match(JSON.stringify(queues), /"name":"All open"/u);
  const inQueue = ok(
    await run(
      call(apiGetIssuesInQueue, { limit: 10, queueId: 5, serviceDeskId: "1" })
    )
  );
  assert.deepEqual(sent.at(-1)?.query, { limit: "10" });
  assert.match(JSON.stringify(inQueue), /"key":"HELP-1"/u);
  const slas = ok(
    await run(call(apiGetSlaInformation, { issueIdOrKey: "HELP-1" }))
  );
  assert.match(JSON.stringify(slas), /Time to first response/u);
});

test("a generated write: sharing a request with participants, and an organisation created", async () => {
  const { approved, sent, fake } = worker({ granted: "since" });
  ok(
    await approved(apiAddRequestParticipants, {
      body: { accountIds: ["557058:customer-2"] },
      issueIdOrKey: "HELP-1",
      names: { people: ["Customer Two"], ...PRINTER },
    })
  );
  assert.deepEqual(sent.at(-1)?.body, { accountIds: ["557058:customer-2"] });
  assert.equal(sent.at(-1)?.method, "POST");
  assert.deepEqual(fake.requests.get("HELP-1")?.participants, [
    "557058:customer-2",
  ]);
  ok(await approved(apiCreateOrganization, { body: { name: "Acme" } }));
  assert.deepEqual([...fake.organizations.values()], ["Acme"]);
});

test("an upload: multipart bytes to a temporary file in the desk, on no request yet", async () => {
  const { run, sent } = worker();
  const uploaded = ok(
    await run(
      call(apiAttachTemporaryFile, {
        files: [
          {
            base64: Buffer.from("hello").toString("base64"),
            content_type: "text/plain",
            name: "a.txt",
          },
        ],
        serviceDeskId: "1",
      })
    )
  );
  const upload = sent.at(-1);
  assert.equal(upload?.method, "POST");
  assert.equal(
    upload?.path,
    "/ex/jira/cloud-1/rest/servicedeskapi/servicedesk/1/attachTemporaryFile"
  );
  assert.match(upload?.content_type ?? "", /^multipart\/form-data; boundary=/u);
  assert.match(
    Buffer.from(upload?.body_base64 ?? "", "base64").toString(),
    /filename="a.txt"\r\nContent-Type: text\/plain\r\n\r\nhello\r\n/u
  );
  assert.match(JSON.stringify(uploaded), /"temporaryAttachmentId":"temp-1"/u);
  // Putting it on a request by that id says nothing to the person asked.
  const before = sent.length;
  const attached = await run(
    call(apiCreateCommentWithAttachment, {
      body: { public: true, temporaryAttachmentIds: ["temp-1"] },
      issueIdOrKey: "HELP-1",
    })
  );
  assert.ok(
    attached._tag === "Failure" && attached.failure instanceof NotOffered
  );
  assert.match(attached.failure.route, /attachments::add/u);
  assert.equal(sent.length, before);
});

test("files are attached by the request's key in one call, with a comment, and downloaded back", async () => {
  const { approved, run, sent, fake } = worker();
  const report = Buffer.from("%PDF-1.7 report").toString("base64");
  const added = ok(
    await approved(addAttachments, {
      comment: "The log you asked for.",
      files: [
        { base64: report, content_type: "application/pdf", name: "log.pdf" },
      ],
      key: "HELP-1",
      names: PRINTER,
      public: false,
    })
  );
  assert.deepEqual(added, { attachments: [{ name: "log.pdf" }] });
  // The request's desk is read, the files uploaded there, then attached.
  assert.deepEqual(
    sent.slice(-3).map((each) => `${each.method} ${each.path}`),
    [
      "GET /ex/jira/cloud-1/rest/servicedeskapi/request/HELP-1",
      "POST /ex/jira/cloud-1/rest/servicedeskapi/servicedesk/1/attachTemporaryFile",
      "POST /ex/jira/cloud-1/rest/servicedeskapi/request/HELP-1/attachment",
    ]
  );
  assert.deepEqual(sent.at(-1)?.body, {
    additionalComment: { body: "The log you asked for." },
    public: false,
    temporaryAttachmentIds: ["temp-1"],
  });
  assert.equal(fake.requests.get("HELP-1")?.attachments[0]?.base64, report);
  const file = ok(
    await run(call(downloadAttachment, { attachment_id: "1", key: "HELP-1" }))
  );
  assert.deepEqual(file, { base64: report, content_type: "application/pdf" });
  assert.equal(sent.at(-1)?.answer, "base64");
  const thumbnail = ok(
    await run(
      call(downloadAttachment, {
        attachment_id: "1",
        key: "HELP-1",
        thumbnail: true,
      })
    )
  );
  assert.equal(thumbnail.content_type, "image/png");
  assert.match(sent.at(-1)?.path ?? "", /\/attachment\/1\/thumbnail$/u);
});

test("a site the account reaches with Jira alone is not a Service Management site", async () => {
  const { run } = worker();
  const { sites } = ok(await run(call(listSites, {})));
  assert.deepEqual(
    sites.map((each) => each.id),
    ["cloud-1"]
  );
  const elsewhere = await run(
    call(listRequests, { site: "jira-only.atlassian.net" })
  );
  assert.ok(
    elsewhere._tag === "Failure" && elsewhere.failure instanceof SiteNotFound
  );
});

test("Assets are searched with AQL in the site's workspace, found by itself", async () => {
  const { run, sent } = worker();
  const found = ok(
    await run(call(searchAssets, { aql: "objectType = Laptop", limit: 5 }))
  );
  assert.deepEqual(found, {
    next_start: null,
    objects: [
      { id: "88", key: "ITSM-88", label: "Ada's laptop", type: "Laptop" },
    ],
    total: 1,
  });
  assert.deepEqual(sent.at(-1), {
    account: "work",
    body: { qlQuery: "objectType = Laptop" },
    method: "POST",
    path: "/ex/jira/cloud-1/jsm/assets/workspace/ws-1/v1/object/aql",
    query: { includeAttributes: "false", maxResults: "5", startAt: "0" },
    service: "jira-service-management",
  });
});

test("what needs another route fails with NotOffered, naming the route", async () => {
  const { run, sent } = worker();
  const site = { site: "example" };
  const refusals: Effect.Effect<unknown, unknown, IIIWorker>[] = [
    call(listCannedResponses, { service_desk_id: "1", ...site }),
    call(createCannedResponse, {
      service_desk_id: "1",
      text: "Have you tried turning it off and on?",
      title: "Restart",
      ...site,
    }),
    call(getReport, { report: "Workload", service_desk_id: "1", ...site }),
    call(listSlaGoals, { service_desk_id: "1", ...site }),
    call(updateSlaGoals, {
      goals: [],
      metric: "Time to resolution",
      service_desk_id: "1",
      ...site,
    }),
    call(updatePortalSettings, { name: "Help", service_desk_id: "1", ...site }),
    call(updateRequestType, {
      name: "Broken",
      request_type_id: "11",
      service_desk_id: "1",
      ...site,
    }),
    call(createQueue, {
      jql: "priority = High",
      name: "Urgent",
      service_desk_id: "1",
      ...site,
    }),
    call(listAutomationRules, site),
    call(setAutomationRule, { enabled: false, rule_id: "r-1", ...site }),
    call(createCustomer, {
      display_name: "Grace",
      email: "grace@example.com",
      ...site,
    }),
    call(addCustomers, {
      account_ids: ["557058:customer-2"],
      service_desk_id: "1",
      ...site,
    }),
  ];
  const before = sent.length;
  const results = await Promise.all(refusals.map(run));
  for (const result of results) {
    assert.ok(
      result._tag === "Failure" && result.failure instanceof NotOffered,
      String(result._tag === "Failure" ? result.failure : "succeeded")
    );
    assert.ok(result.failure.route.length > 0);
    assert.ok(result.failure.reason.length > 0);
  }
  // Refusing asks Atlassian nothing.
  assert.equal(sent.length, before);
});

test("an Assets object is read by its workspace and id, under the site's prefix", async () => {
  const { run, sent } = worker();
  const workspaces = ok(await run(call(apiGetAssetsWorkspaces, {})));
  assert.match(JSON.stringify(workspaces), /"workspaceId":"ws-1"/u);
  const found = ok(
    await run(call(assetsObjectFind, { id: "88", workspaceId: "ws-1" }))
  );
  assert.equal(
    sent.at(-1)?.path,
    "/ex/jira/cloud-1/jsm/assets/workspace/ws-1/v1/object/88"
  );
  assert.match(JSON.stringify(found), /"objectKey":"ITSM-88"/u);
});

test("an Operations call is sent under api.atlassian.com with the chosen site's cloud id", async () => {
  const { run, sent } = worker();
  const onCall = ok(await run(call(opsGetOnCalls, { scheduleId: "sch-1" })));
  assert.equal(
    sent.at(-1)?.path,
    "/jsm/ops/api/cloud-1/v1/schedules/sch-1/on-calls"
  );
  assert.match(JSON.stringify(onCall), /Ada Example/u);
});

test("an Assets operation no sign-in may call is refused, unsent", async () => {
  const { run, sent } = worker();
  const before = sent.length;
  const result = await run(
    call(assetsAqlFindObjects, {
      qlQuery: "objectType = Laptop",
      workspaceId: "ws-1",
    })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.reason, /basic authentication/u);
  assert.equal(sent.length, before);
});

test("a generated operation that answers a file downloads it", async () => {
  const { approved, run, sent } = worker();
  const bytes = Buffer.from("log line").toString("base64");
  ok(
    await approved(addAttachments, {
      files: [{ base64: bytes, content_type: "text/plain", name: "a.log" }],
      key: "HELP-1",
      names: PRINTER,
      public: true,
    })
  );
  const file = ok(
    await run(
      call(apiGetAttachmentContent, { attachmentId: 1, issueIdOrKey: "HELP-1" })
    )
  );
  assert.equal(sent.at(-1)?.answer, "base64");
  assert.equal(
    sent.at(-1)?.path,
    "/ex/jira/cloud-1/rest/servicedeskapi/request/HELP-1/attachment/1"
  );
  assert.deepEqual(file, { base64: bytes, content_type: "text/plain" });
});

test("a file is attached to an Operations alert as multipart", async () => {
  const { approved, sent } = worker();
  ok(
    await approved(opsAddAttachment, {
      alertId: "al-1",
      names: { alert: "#17 Disk full" },
      files: [
        {
          base64: Buffer.from("trace").toString("base64"),
          content_type: "text/plain",
          name: "trace.txt",
        },
      ],
    })
  );
  const upload = sent.at(-1);
  assert.equal(upload?.path, "/jsm/ops/api/cloud-1/v1/alerts/al-1/attachments");
  assert.match(upload?.content_type ?? "", /^multipart\/form-data/u);
  assert.match(
    Buffer.from(upload?.body_base64 ?? "", "base64").toString(),
    /filename="trace.txt"\r\nContent-Type: text\/plain\r\n\r\ntrace\r\n/u
  );
});
