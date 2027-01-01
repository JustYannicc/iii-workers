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

import { list as listFiles } from "../live/fake-files.ts";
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
      ["personal", "p1"],
    ]
  );
  assert.deepEqual(result.success.missed, []);
  assert.deepEqual(result.success.next_pages, []);
  assert.equal(result.success.incomplete, false);
});

test("a page token without an account is refused before asking connect", async () => {
  const { run, sent } = withConnect(serve(searchFilesLive), byAccount({}));
  const result = await run(call(searchFiles, { page_token: "second" }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.match(result.failure.message, /account/u);
  assert.deepEqual(sent, []);
});

test("even an empty page can lead to another page in just that account", async () => {
  const { run, sent } = withConnect(
    serve(searchFilesLive, accounts(BOTH)),
    (asked) => ({
      body:
        asked.query?.pageToken === "work2"
          ? { files: [file("w2", "2026-12-04")] }
          : { files: [], nextPageToken: `${asked.account}2` },
      status: 200,
    }),
    { service: service.service }
  );
  const first = await run(call(searchFiles, { text: "budget" }));
  assert.ok(first._tag === "Success");
  assert.equal(first.success.incomplete, false);
  assert.deepEqual(first.success.next_pages, [
    { account: "personal", page_token: "personal2" },
    { account: "work", page_token: "work2" },
  ]);
  const next = await run(
    call(searchFiles, { text: "budget", ...first.success.next_pages[1] })
  );
  assert.ok(next._tag === "Success");
  assert.deepEqual(next.success.next_pages, []);
  assert.equal(next.success.files[0]?.id, "w2");
  assert.equal(sent.length, 3);
  assert.equal(sent[2]?.account, "work");
  assert.deepEqual(sent[2]?.query, { ...sent[0]?.query, pageToken: "work2" });
});

test("three accounts with long names fit in parts, including every file on later Drive pages", async () => {
  const names = ["personal", "work", "team"];
  const rows = names.map((name) => account(name, ["google-drive"]));
  const files = Array.from({ length: 43 }, (_, i) => ({
    ...file(`f${i}`, `2026-11-${String((i % 27) + 1).padStart(2, "0")}`),
    content: "",
    name: `Notes ${"日".repeat(1500)}`,
  }));
  const { run } = withConnect(
    serve(searchFilesLive, accounts(rows)),
    (asked) => listFiles(files, asked.query ?? {}),
    { service: service.service }
  );
  const first = await run(call(searchFiles, { text: "Notes" }));
  assert.ok(first._tag === "Success");
  const { success } = first;
  assert.ok(Buffer.byteLength(JSON.stringify(success)) < 80_000);
  assert.equal(success.incomplete, false);
  assert.deepEqual(
    success.next_pages.map((page) => page.account),
    names
  );
  for (const page of success.next_pages) {
    const shown = success.files.filter((each) => each.account === page.account);
    assert.equal(page.left_out, 20 - shown.length);
  }
  const seen = [...success.files];
  const pending = [...success.next_pages];
  const rest = await run(
    Effect.gen(function* readOn() {
      while (pending.length > 0) {
        const page = pending.shift();
        assert.ok(page);
        const { account: name, page_token } = page;
        const result = yield* call(searchFiles, {
          account: name,
          page_token,
          text: "Notes",
        });
        assert.ok(Buffer.byteLength(JSON.stringify(result)) < 80_000);
        assert.ok(result.files.length > 0);
        seen.push(...result.files);
        assert.ok(seen.length <= files.length * names.length);
        pending.push(...result.next_pages);
      }
    })
  );
  assert.ok(rest._tag === "Success");
  assert.deepEqual(
    seen.map((each) => `${each.account}/${each.id}`).toSorted(),
    names
      .flatMap((name) => files.map((each) => `${name}/${each.id}`))
      .toSorted()
  );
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
