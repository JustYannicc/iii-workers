// The generated functions as this worker serves them: every operation of both documents, under
// the site the call means and as its account, through connect, against the fake Jira.
import assert from "node:assert/strict";
import { test } from "node:test";

import { scopeRefusal } from "atlassian";
import { tables } from "atlassian/tables";
import { call } from "iii-effect";

import { generated, PROVIDER_ONLY } from "../src/api.ts";
import { downloadAttachment, NotOffered } from "../src/contracts.ts";
import * as exported from "../src/contracts/generated.ts";
import { SCOPES, service } from "../src/service.ts";
import { ok, worker } from "./worker.ts";

const spec = (id: string) => {
  const found = generated.find((each) => each.spec.id === id);
  assert.ok(found, id);
  return found.spec;
};

await test("every operation of the Jira platform and Jira Software documents is served, under its own segment", () => {
  const ids = generated.map((each) => each.spec.id);
  assert.equal(
    ids.length,
    tables.jira.operations.length + tables.jiraSoftware.operations.length
  );
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(
    ids.filter((id) => id.startsWith("jira::api::")).length,
    tables.jira.operations.length
  );
  assert.equal(
    ids.filter((id) => id.startsWith("jira::agile::")).length,
    tables.jiraSoftware.operations.length
  );
  // The groups a person works with are all there: attachments, worklogs, links, watchers,
  // votes, filters and their sharing, versions, components, sprints and the backlog.
  for (const id of [
    "jira::api::add-attachment",
    "jira::api::remove-attachment",
    "jira::api::add-worklog",
    "jira::api::link-issues",
    "jira::api::add-watcher",
    "jira::api::add-vote",
    "jira::api::create-filter",
    "jira::api::add-share-permission",
    "jira::api::create-version",
    "jira::api::create-component",
    "jira::agile::create-sprint",
    "jira::agile::move-issues-to-sprint-and-rank",
    "jira::agile::get-issues-for-backlog",
  ]) {
    spec(id);
  }
});

await test("jira/contracts exports every generated contract by name, as scripts/contracts.ts writes them", () => {
  assert.deepEqual(
    Object.values(exported)
      .map((contract) => contract.id)
      .toSorted(),
    generated.map((each) => each.spec.id).toSorted()
  );
  assert.equal(exported.apiGetIssue.id, "jira::api::get-issue");
  assert.equal(exported.agileGetAllSprints.id, "jira::agile::get-all-sprints");
});

await test("the scopes asked for cover every operation a person can call; the provider APIs are refused", () => {
  // The DevOps provider APIs (builds, deployments and the like) are for a provider app's own
  // credential, not a person's; everything else is covered by a scope set the service asks for.
  const devops =
    /^\/rest\/(?:devinfo|featureflags|deployments|builds|remotelinks|security|operations|devopscomponents)\//u;
  const asked = [...SCOPES, "read:me", "offline_access"];
  const refused: string[] = [];
  for (const table of [tables.jira, tables.jiraSoftware]) {
    for (const operation of table.operations) {
      const refusal = scopeRefusal(operation, asked, "jira");
      if (refusal !== undefined) {
        refused.push(operation.name);
      }
      assert.equal(
        refusal !== undefined ||
          (operation.scopes.length === 0 && PROVIDER_ONLY.test(operation.path)),
        devops.test(operation.path),
        operation.name
      );
    }
  }
  // 31 refused for a DevOps scope and 13 that offer no OAuth at all: all 44 provider operations.
  assert.equal(refused.length, 44);
  assert.ok(asked.length < 50);
  assert.deepEqual(service.service.api.headers, {
    "X-Atlassian-Token": "no-check",
  });
});

await test("a provider operation is refused unsent with NotOffered naming what it needs", async () => {
  const { run, sent } = worker();
  for (const [id, input, needs] of [
    [
      "jira::agile::get-build-by-key",
      { buildNumber: 1, pipelineId: "p" },
      /read:build-info:jira/u,
    ],
    ["jira::agile::get-incident-by-id", { incidentId: "i" }, /provider app/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other keeps the failure readable
    const result = await run(call(spec(id), input));
    assert.equal(result._tag, "Failure", id);
    const failure = result._tag === "Failure" ? result.failure : undefined;
    assert.ok(failure instanceof NotOffered, `${id}: ${String(failure)}`);
    assert.match(`${failure.reason} ${failure.route}`, needs);
  }
  assert.deepEqual(sent, []);
});

await test("a generated read goes to the site's prefix as the account", async () => {
  const { run, sent } = worker();
  const issue = ok(
    await run(
      call(spec("jira::api::get-issue"), {
        fields: ["summary"],
        issueIdOrKey: "PROJ-1",
      })
    )
  );
  assert.deepEqual(issue, {
    fields: { summary: "Fix the roof" },
    id: "10001",
    key: "PROJ-1",
    self: "https://api.atlassian.com/rest/api/3/issue/10001",
  });
  assert.deepEqual(sent.at(-1), {
    account: "work",
    method: "GET",
    path: "/ex/jira/cloud-1/rest/api/3/issue/PROJ-1",
    query: { fields: "summary" },
    service: "jira",
  });
  // Atlassian documents get-all-sprints' state as an object, so the generated input cannot take
  // "active" (see the README); without it every sprint comes back.
  const sprints = ok(
    await run(call(spec("jira::agile::get-all-sprints"), { boardId: 1 }))
  );
  assert.equal(
    sent.at(-1)?.path,
    "/ex/jira/cloud-1/rest/agile/1.0/board/1/sprint"
  );
  assert.match(JSON.stringify(sprints), /Sprint 7.*Sprint 8/u);
});

await test("a generated write sends its body, and the change is there to read", async () => {
  const { run, sent } = worker();
  ok(
    await run(
      call(spec("jira::api::add-watcher"), {
        body: "u-2",
        issueIdOrKey: "PROJ-1",
      })
    )
  );
  assert.deepEqual(sent.at(-1), {
    account: "work",
    body: "u-2",
    method: "POST",
    path: "/ex/jira/cloud-1/rest/api/3/issue/PROJ-1/watchers",
    service: "jira",
  });
  const watching = ok(
    await run(
      call(spec("jira::api::get-issue-watchers"), { issueIdOrKey: "PROJ-1" })
    )
  );
  assert.match(JSON.stringify(watching), /"watchCount":1/u);
  assert.equal(spec("jira::api::add-watcher").readOnly, undefined);
  assert.equal(spec("jira::api::get-issue-watchers").readOnly, true);
});

await test("a refused generated call reaches the caller as ServiceRefused", async () => {
  const { run } = worker();
  const result = await run(
    call(spec("jira::api::get-issue-watchers"), { issueIdOrKey: "NOPE-9" })
  );
  assert.equal(result._tag, "Failure");
  assert.match(JSON.stringify(result), /ServiceRefused/u);
});

await test("an upload reaches Jira as multipart bytes, and the file downloads back", async () => {
  const { jira, run, sent } = worker();
  const added = ok(
    await run(
      call(spec("jira::api::add-attachment"), {
        files: [
          {
            base64: Buffer.from("hello\r\nworld").toString("base64"),
            content_type: "text/plain",
            name: "notes.txt",
          },
        ],
        issueIdOrKey: "PROJ-1",
      })
    )
  );
  const upload = sent.at(-1);
  assert.equal(upload?.method, "POST");
  assert.equal(
    upload?.path,
    "/ex/jira/cloud-1/rest/api/3/issue/PROJ-1/attachments"
  );
  assert.match(upload?.content_type ?? "", /^multipart\/form-data; boundary=/u);
  assert.equal(spec("jira::api::add-attachment").readOnly, undefined);
  const [stored] = jira.more.attachments;
  assert.ok(stored !== undefined);
  assert.match(JSON.stringify(added), new RegExp(`"id":"${stored.id}"`, "u"));

  const file = ok(await run(call(downloadAttachment, { id: stored.id })));
  assert.deepEqual(file, {
    base64: Buffer.from("hello\r\nworld").toString("base64"),
    content_type: "text/plain",
    name: "notes.txt",
    size: 12,
  });
  assert.deepEqual(sent.at(-1), {
    account: "work",
    answer: "base64",
    method: "GET",
    path: `/ex/jira/cloud-1/rest/api/3/attachment/content/${stored.id}`,
    query: { redirect: "false" },
    service: "jira",
  });
  assert.equal(downloadAttachment.readOnly, true);
});

await test("an attachment that is not there fails as Jira refuses it", async () => {
  const { run } = worker();
  const result = await run(call(downloadAttachment, { id: "999" }));
  assert.equal(result._tag, "Failure");
  assert.match(JSON.stringify(result), /ServiceRefused/u);
});
