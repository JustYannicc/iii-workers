// google-drive::files::search across accounts, with connect's request and its account list standing in.
import assert from "node:assert/strict";

import { listAccounts, request } from "connect/contracts";
import type { Account } from "connect/contracts";
import { withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, implement, serve, testLayer, waitFor } from "iii-effect";
import { test } from "vitest";

import { searchFiles, ServiceRefused } from "../src/contracts.ts";
import { searchFilesLive, searchOf } from "../src/search.ts";
import { service } from "../src/service.ts";

const account = (name: string, services: string[]): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: `https://engine.example.com/connect/start?service=google-drive&account=${name}`,
  status: "connected",
});

// As connect answers: accounts are kept under their suite, and a filter matches that id.
const accounts = (list: Account[]) =>
  implement(listAccounts, (given) =>
    Effect.succeed({
      accounts: list.filter(
        (each) => given.service === undefined || each.service === given.service
      ),
    })
  );

const file = (id: string, modifiedTime: string) => ({
  id,
  kind: "drive#file",
  mimeType: "application/vnd.google-apps.document",
  modifiedTime,
  name: `Notes ${id}`,
});

const BOTH = [
  account("personal", ["gmail", "google-drive"]),
  account("work", ["google-drive"]),
  account("mail-only", ["gmail"]),
];

const byAccount =
  (answers: Record<string, Answer>) =>
  (sent: Sent): Answer =>
    answers[sent.account ?? ""] ?? { body: { files: [] }, status: 200 };

test("plain words find names and content; quotes and backslashes are escaped", () => {
  assert.equal(
    searchOf({ text: String.raw`Ada's C:\notes` }),
    String.raw`(name contains 'Ada\'s C:\\notes' or fullText contains 'Ada\'s C:\\notes') and trashed = false`
  );
  assert.equal(
    searchOf({ query: "name = 'a' or name = 'b'", type: "spreadsheet" }),
    "(name = 'a' or name = 'b') and mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false"
  );
  assert.equal(searchOf({}), "trashed = false");
});

test("searches every account with Drive on, newest first, each file with its account", async () => {
  const { run, sent } = withConnect(
    serve(searchFilesLive, accounts(BOTH)),
    byAccount({
      personal: {
        body: {
          files: [
            file("p1", "2026-11-01T00:00:00.000Z"),
            file("p2", "2026-12-03T00:00:00.000Z"),
          ],
        },
        status: 200,
      },
      work: {
        body: { files: [file("w1", "2026-12-05T00:00:00.000Z")] },
        status: 200,
      },
    }),
    { service: service.service }
  );
  const result = await run(call(searchFiles, { limit: 2, text: "budget" }));
  assert.deepEqual(
    sent
      .map((each) => String(each.account))
      .toSorted((a, b) => a.localeCompare(b)),
    ["personal", "work"]
  );
  const query = sent[0]?.query ?? {};
  assert.equal(
    query.q,
    "(name contains 'budget' or fullText contains 'budget') and trashed = false"
  );
  // Words make a fullText search, which Drive will not sort.
  assert.equal(query.orderBy, undefined);
  assert.equal(query.corpora, "allDrives");
  assert.equal(query.includeItemsFromAllDrives, "true");
  assert.equal(query.supportsAllDrives, "true");
  assert.equal(query.pageSize, "2");
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.files.map((each) => [each.account, each.id]),
    [
      ["work", "w1"],
      ["personal", "p2"],
    ]
  );
  assert.deepEqual(result.success.missed, []);
  assert.equal(result.success.incomplete, false);
});

test("an account that fails is listed in missed and the others still answer", async () => {
  const { run } = withConnect(
    serve(searchFilesLive, accounts(BOTH)),
    byAccount({
      work: {
        body: { error: { code: 403, message: "Drive API is not enabled." } },
        status: 403,
      },
    }),
    { service: service.service }
  );
  const result = await run(call(searchFiles, { query: "starred = true" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.missed.map((each) => each.account),
    ["work"]
  );
  assert.match(result.success.missed[0]?.reason ?? "", /HTTP 403/u);
  assert.ok(!(result.success.missed[0]?.reason ?? "").includes("not enabled"));
});

test("a named account is the only one searched, sorted by Drive when there are no words", async () => {
  const { run, sent } = withConnect(
    serve(searchFilesLive, accounts(BOTH)),
    {
      body: { files: [file("w1", "2026-12-05T00:00:00.000Z")] },
      status: 200,
    },
    { service: service.service }
  );
  const result = await run(
    call(searchFiles, { account: "work", type: "document" })
  );
  assert.deepEqual(
    sent.map((each) => each.account),
    ["work"]
  );
  assert.equal(sent[0]?.query?.orderBy, "modifiedTime desc");
  assert.ok(result._tag === "Success");
  assert.equal(result.success.files[0]?.account, "work");
});

test("a search Drive could not finish in some shared drive says so", async () => {
  const { run } = withConnect(
    serve(searchFilesLive, accounts(BOTH)),
    {
      body: { files: [], incompleteSearch: true },
      status: 200,
    },
    { service: service.service }
  );
  const result = await run(call(searchFiles, { text: "plan" }));
  assert.ok(result._tag === "Success");
  assert.equal(result.success.incomplete, true);
});

test("when every account fails, the caller gets the failure, not an empty answer", async () => {
  const { run } = withConnect(
    serve(searchFilesLive, accounts(BOTH)),
    {
      body: { error: { code: 500, message: "Backend Error" } },
      status: 500,
    },
    { service: service.service }
  );
  const result = await run(call(searchFiles, { text: "plan" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
});

test("the wide event says how the search was asked, never with what words", async () => {
  const events: WideEvent[] = [];
  const connect = serve(
    implement(request, (sent) =>
      Effect.succeed({
        account: sent.account ?? "personal",
        body: { files: [file("p1", "2026-11-01T00:00:00.000Z")] },
        status: 200,
      })
    )
  );
  const layer = Layer.mergeAll(
    serve(searchFilesLive, accounts(BOTH)),
    connect
  ).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  await Effect.runPromise(
    call(searchFiles, { query: "starred = true", text: "secret plans" }).pipe(
      Effect.provide(layer)
    )
  );
  await Effect.runPromise(
    waitFor("the search's wide event", () =>
      events.some((each) => "search" in each)
    )
  );
  const event = events.find((each) => "search" in each);
  assert.deepEqual(event?.search, {
    files: 2,
    incomplete: false,
    query: true,
    text: true,
    type: null,
  });
  assert.doesNotMatch(JSON.stringify(events), /secret plans|starred|Notes p1/u);
});
