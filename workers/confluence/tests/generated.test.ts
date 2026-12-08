// The generated functions and the routes on a test worker against the fake Confluence: a read, a
// write, an upload and a download go where Atlassian documents them; what needs a scope this
// worker does not ask for, or a route not built yet, fails with NotOffered and sends nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { scopeRefusal } from "atlassian";
import { tables } from "atlassian/tables";
import type { Effect } from "effect";
import { Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { generatedContracts } from "../scripts/contracts.ts";
import { generated } from "../src/api.ts";
import {
  downloadAttachment,
  editWhiteboard,
  exportPage,
  exportSpace,
  getAdminKey,
  getUserEmails,
  listNotifications,
  listRecent,
  NotOffered,
  NotPossible,
  setAdminKey,
  setDatabaseEntry,
  setPersonalSettings,
  setPublicLink,
  setReaction,
  sharePage,
  spaceAnalytics,
  unarchivePage,
  updateAccountSecurity,
  updateFolder,
} from "../src/contracts.ts";
import * as exported from "../src/contracts/generated.ts";
import { apiV1GetAndConvertMacroBodyByMacroId } from "../src/contracts/generated.ts";
import { routes } from "../src/routes.ts";
import { SCOPES, service } from "../src/service.ts";
import { ok, worker } from "./harness.ts";

const spec = (id: string) => {
  const found = generated.find((each) => each.spec.id === id);
  assert.ok(found, id);
  return found.spec;
};

const isNotOffered = (
  result: { _tag: "Success" } | { _tag: "Failure"; failure: unknown }
) => result._tag === "Failure" && result.failure instanceof NotOffered;

await test("every operation of both documents is a function, and every one sent is covered by the scopes", () => {
  const operations = [
    ...tables.confluenceV2.operations,
    ...tables.confluenceV1.operations,
  ];
  assert.equal(generated.length, operations.length);
  assert.equal(new Set(generated.map((each) => each.spec.id)).size, 370);
  // 50 need a scope left out: app data, site administration and four lookups.
  const refused = operations.filter(
    (operation) => scopeRefusal(operation, SCOPES, "confluence") !== undefined
  );
  assert.equal(refused.length, 50);
  // What a person consents to, the suite's own two included, stays under Atlassian's 50.
  const { auth } = service.service;
  assert.ok(auth.type === "oauth2" && auth.scopes.length < 50);
  assert.deepEqual(service.service.api.headers, {
    "X-Atlassian-Token": "no-check",
  });
  // A page body's mediaToken reads its files without the sign-in: connect withholds it.
  assert.deepEqual(service.service.api.withhold, ["mediaToken"]);
});

await test("a body's media token never reaches a function, and the answer still reads", async () => {
  const { run } = worker();
  const body = ok(
    await run(
      call(apiV1GetAndConvertMacroBodyByMacroId, {
        id: "1001",
        macroId: "m-1",
        to: "view",
        version: 1,
      })
    )
  );
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /media-token-1/u);
  assert.match(text, /"mediaToken":"\[withheld\]"/u);
  assert.match(text, /"representation":"view"/u);
});

/** The exports a contracts file writes, name and id, in order. */
const exportsOf = (text: string) =>
  [
    ...text.matchAll(
      /export const (?<name>\w+) = contractOf\(\s*"(?<id>[^"]+)"/gu
    ),
  ].map((match) => `${match.groups?.name}=${match.groups?.id}`);

await test("confluence/contracts exports every generated contract by name, as scripts/contracts.ts writes them", () => {
  assert.deepEqual(
    Object.values(exported)
      .map((contract) => contract.id)
      .toSorted(),
    generated.map((each) => each.spec.id).toSorted()
  );
  assert.equal(exported.apiGetPageById.id, "confluence::api::get-page-by-id");
  assert.equal(exported.apiV1MovePage.id, "confluence::api-v1::move-page");
  // The file on disk is the script's, formatted: the same exports in the same order.
  assert.deepEqual(
    exportsOf(
      readFileSync(
        new URL("../src/contracts/generated.ts", import.meta.url),
        "utf-8"
      )
    ),
    exportsOf(generatedContracts())
  );
});

await test("a generated read goes to v2 under the site's prefix and answers Confluence's JSON", async () => {
  const { run, sent } = worker();
  const page = ok(
    await run(
      call(spec("confluence::api::get-page-by-id"), {
        "body-format": "storage",
        id: 1001,
      })
    )
  );
  assert.deepEqual(sent.at(-1), {
    account: "work",
    method: "GET",
    path: "/ex/confluence/cloud-1/wiki/api/v2/pages/1001",
    query: { "body-format": "storage" },
    service: "confluence",
  });
  assert.equal(
    Schema.decodeUnknownSync(Schema.Struct({ title: Schema.String }))(page)
      .title,
    "Release plan"
  );
});

await test("a generated write labels a page through v1, and v2 reads the label back", async () => {
  const { run, sent, confluence } = worker();
  ok(
    await run(
      call(spec("confluence::api-v1::add-labels-to-content"), {
        body: [{ name: "release", prefix: "global" }],
        id: "1001",
      })
    )
  );
  assert.equal(sent.at(-1)?.method, "POST");
  assert.equal(
    sent.at(-1)?.path,
    "/ex/confluence/cloud-1/wiki/rest/api/content/1001/label"
  );
  const labels = ok(
    await run(call(spec("confluence::api::get-page-labels"), { id: 1001 }))
  );
  assert.match(JSON.stringify(labels), /"name":"release"/u);
  ok(
    await run(
      call(spec("confluence::api-v1::archive-pages"), {
        body: { pages: [{ id: 1001 }] },
      })
    )
  );
  assert.equal(confluence.pages.get("1001")?.status, "archived");
});

await test("a file is uploaded as multipart bytes, and downloaded through connect, generated and hand-written", async () => {
  const { run, sent } = worker();
  const uploaded = ok(
    await run(
      call(spec("confluence::api-v1::create-attachment"), {
        files: [
          {
            base64: Buffer.from("hello").toString("base64"),
            content_type: "text/plain",
            name: "notes.txt",
          },
        ],
        form: { minorEdit: "true" },
        id: "1001",
      })
    )
  );
  const upload = sent.at(-1);
  assert.equal(
    upload?.path,
    "/ex/confluence/cloud-1/wiki/rest/api/content/1001/child/attachment"
  );
  assert.match(upload?.content_type ?? "", /^multipart\/form-data; boundary=/u);
  const id =
    /"id":"(?<id>att\d+)"/u.exec(JSON.stringify(uploaded))?.groups?.id ?? "";
  const file = ok(await run(call(downloadAttachment, { id, version: 1 })));
  assert.deepEqual(file, {
    base64: Buffer.from("hello").toString("base64"),
    content_type: "text/plain",
    name: "notes.txt",
    size: 5,
  });
  assert.equal(sent.at(-1)?.answer, "base64");
  assert.equal(
    sent.at(-1)?.path,
    `/ex/confluence/cloud-1/wiki/rest/api/content/1001/child/attachment/${id}/download`
  );
  assert.deepEqual(sent.at(-1)?.query, { version: "1" });
  const generatedFile = ok(
    await run(
      call(spec("confluence::api-v1::download-attatchment"), {
        attachmentId: id,
        id: "1001",
      })
    )
  );
  assert.deepEqual(generatedFile, {
    base64: Buffer.from("hello").toString("base64"),
    content_type: "text/plain",
  });
});

await test("a generated function that needs a scope left out fails NotOffered unsent, naming the scope", async () => {
  const { run, sent } = worker();
  const audit = await run(
    call(spec("confluence::api-v1::get-audit-records"), {})
  );
  assert.ok(
    audit._tag === "Failure" &&
      audit.failure instanceof NotOffered &&
      audit.failure.route.includes("read:audit-log:confluence")
  );
  const customContent = await run(
    call(spec("confluence::api::get-custom-content-by-id"), { id: 1 })
  );
  assert.ok(isNotOffered(customContent));
  assert.deepEqual(sent, []);
});

// Each route function called as a caller would, with a valid input.
const ROUTE_CALLS: Readonly<
  Record<string, () => Effect.Effect<unknown, unknown, IIIWorker>>
> = {
  "confluence::admin-key::get": () => call(getAdminKey, {}),
  "confluence::admin-key::set": () => call(setAdminKey, { on: true }),
  "confluence::analytics::space": () =>
    call(spaceAnalytics, { period: "month", space: "ENG" }),
  "confluence::content::recent": () => call(listRecent, { kind: "viewed" }),
  "confluence::database-entries::set": () =>
    call(setDatabaseEntry, { database_id: "1", fields: {} }),
  "confluence::folders::update": () =>
    call(updateFolder, { id: "1", title: "New" }),
  "confluence::notifications::list": () => call(listNotifications, {}),
  "confluence::pages::export": () =>
    call(exportPage, { format: "pdf", id: "1001" }),
  "confluence::pages::share": () =>
    call(sharePage, { id: "1001", people: ["u-2"] }),
  "confluence::pages::unarchive": () => call(unarchivePage, { id: "1001" }),
  "confluence::public-links::set": () =>
    call(setPublicLink, { id: "1001", on: true }),
  "confluence::reactions::set": () =>
    call(setReaction, { id: "1001", on: true, reaction: "like" }),
  "confluence::settings::set": () =>
    call(setPersonalSettings, { setting: "language", value: "en" }),
  "confluence::spaces::export": () =>
    call(exportSpace, { format: "pdf", space: "ENG" }),
  "confluence::users::emails": () =>
    call(getUserEmails, { account_ids: ["u-2"] }),
  "confluence::whiteboards::edit": () =>
    call(editWhiteboard, { change: "A sticky note", id: "1" }),
};

await test("what no route can do still has its function, which fails with NotPossible and sends nothing", async () => {
  const { run, sent } = worker();
  const before = sent.length;
  const result = await run(
    call(updateAccountSecurity, { change: "api-token" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotPossible);
  assert.match(result.failure.reason, /second factor/u);
  assert.equal(sent.length, before);
});

await test("every route function fails NotOffered with its reason and route, and sends nothing", async () => {
  const { run, sent } = worker();
  assert.deepEqual(
    routes.map((each) => each.spec.id).toSorted(),
    Object.keys(ROUTE_CALLS).toSorted()
  );
  const results = await Promise.all(
    Object.entries(ROUTE_CALLS).map(
      async ([id, made]) => [id, await run(made())] as const
    )
  );
  for (const [id, result] of results) {
    assert.ok(
      result._tag === "Failure" &&
        result.failure instanceof NotOffered &&
        result.failure.reason !== "" &&
        result.failure.route !== "",
      id
    );
  }
  assert.deepEqual(sent, []);
});
