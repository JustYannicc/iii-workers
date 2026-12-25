// The generated functions and the routes on a test worker against the fake Confluence: a read, a
// write, an upload and a download go where Atlassian documents them; what needs a scope this
// worker does not ask for, or a route not built yet, fails with NotOffered and sends nothing.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { scopeRefusal } from "atlassian";
import { tables } from "atlassian/tables";
import type { Effect } from "effect";
import { Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import { generatedContracts } from "../scripts/contracts.ts";
import { generatedHandlers } from "../scripts/handlers.ts";
import { functions } from "../src/api.ts";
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
import { marks } from "../src/marks.ts";
import { routes } from "../src/routes.ts";
import { MORE_SCOPES, SCOPES, service } from "../src/service.ts";
import { ok, worker } from "./harness.ts";

const spec = (id: string) => {
  const found = functions.contracts.find((contract) => contract.id === id);
  assert.ok(found, id);
  return found;
};

const isNotOffered = (
  result: { _tag: "Success" } | { _tag: "Failure"; failure: unknown }
) => result._tag === "Failure" && result.failure instanceof NotOffered;

test("every operation of both documents is a function, and every one sent is covered by the scopes", () => {
  const operations = [
    ...tables.confluenceV2.operations,
    ...tables.confluenceV1.operations,
  ];
  assert.equal(functions.contracts.length, operations.length);
  assert.equal(new Set(functions.contracts.map(({ id }) => id)).size, 378);
  // 50 need a scope left out: app data, site administration and four lookups.
  const refused = operations.filter(
    (operation) =>
      scopeRefusal(operation, [...SCOPES, ...MORE_SCOPES], "confluence") !==
      undefined
  );
  assert.equal(refused.length, 50);
  // What a person consents to, the suite's own two included, stays under the 50 Atlassian recommends, for Confluence alone.
  const { auth } = service.service;
  assert.ok(
    auth.type === "oauth2" &&
      [...auth.scopes, ...(auth.more_scopes ?? [])].length < 50
  );
  assert.deepEqual(service.service.api.headers, {
    "X-Atlassian-Token": "no-check",
  });
  // A page body's mediaToken reads its files without the sign-in: connect withholds it.
  assert.deepEqual(service.service.api.withhold, ["mediaToken"]);
});

test("a body's media token never reaches a function, and the answer still reads", async () => {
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

const written = (file: string) =>
  readFileSync(new URL(`../src/${file}`, import.meta.url), "utf-8");

test("the generated files are exactly what their scripts write today", async () => {
  assert.equal(written("contracts/generated.ts"), await generatedContracts());
  assert.equal(written("generated-handlers.ts"), await generatedHandlers());
  const ids = new Set(Object.values(exported).map((contract) => contract.id));
  for (const { id } of [...functions.contracts, ...functions.lines]) {
    assert.ok(ids.has(id), id);
  }
  assert.equal(exported.apiGetPageById.id, "confluence::api::get-page-by-id");
  assert.equal(exported.apiV1MovePage.id, "confluence::api-v1::move-page");
});

test("every write is marked: it runs, asks or always refuses, and only a read has no mark", () => {
  const marked = functions.contracts.filter(
    ({ readOnly }) => readOnly !== true
  );
  assert.equal(marked.length, Object.keys(marks).length);
  for (const { approvalDescribe, id, onBehalf, refuses } of marked) {
    assert.ok(onBehalf, id);
    assert.equal(
      approvalDescribe === undefined,
      onBehalf === "nobody_else",
      id
    );
    assert.equal(
      onBehalf === "administers" && refuses === undefined,
      false,
      id
    );
  }
});

test("a generated read goes to v2 under the site's prefix and answers Confluence's JSON", async () => {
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

test("a generated write labels a page through v1, and v2 reads the label back", async () => {
  const { approved, confluence, run, sent } = worker();
  ok(
    await approved(spec("confluence::api-v1::add-labels-to-content"), {
      names: { space: "Engineering", title: "Release plan" },
      body: [{ name: "release", prefix: "global" }],
      id: "1001",
    })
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
    await approved(spec("confluence::api-v1::archive-pages"), {
      names: {
        spaces: ["Engineering"],
        titles: ["Release plan"],
        under: ["0"],
      },
      body: { pages: [{ id: 1001 }] },
    })
  );
  assert.equal(confluence.pages.get("1001")?.status, "archived");
});

test("a file is uploaded as multipart bytes, and downloaded through connect, generated and hand-written", async () => {
  const { approved, run, sent } = worker();
  const uploaded = ok(
    await approved(spec("confluence::api-v1::create-attachment"), {
      names: { space: "Engineering", title: "Release plan" },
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

test("a generated function that needs a scope left out fails NotOffered unsent, naming the scope", async () => {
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

test("what no route can do still has its function, which fails with NotPossible and sends nothing", async () => {
  const { run, sent } = worker();
  const before = sent.length;
  const result = await run(
    call(updateAccountSecurity, { change: "api-token" })
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotPossible);
  assert.match(result.failure.reason, /second factor/u);
  assert.equal(sent.length, before);
});

test("every route function fails NotOffered with its reason and route, and sends nothing", async () => {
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
