// drive::files::search across accounts, with connect's request and its account list standing in.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect } from "effect";
import { call, implement, serve } from "iii-effect";
import { listAccounts } from "signalbox-connect/contracts";
import type { Account } from "signalbox-connect/contracts";
import { withConnect } from "signalbox-connect/testing";
import type { Answer, Sent } from "signalbox-connect/testing";

import { searchFiles } from "../src/contracts.ts";
import { searchFilesLive, searchOf } from "../src/search.ts";

const account = (name: string, services: string[]): Account => ({
  account: name,
  connected_at: "2026-12-01T00:00:00.000Z",
  default: name === "personal",
  identity: { id: name, name },
  labels: [],
  scopes: [],
  service: "google",
  services,
  sign_in_url: `https://engine.example.com/connect/start?account=${name}`,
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
  account("personal", ["gmail", "drive"]),
  account("work", ["drive"]),
  account("mail-only", ["gmail"]),
];

const byAccount =
  (answers: Record<string, Answer>) =>
  (sent: Sent): Answer =>
    answers[sent.account ?? ""] ?? { body: { files: [] }, status: 200 };

await test("plain words find names and content; quotes and backslashes are escaped", () => {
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

await test("searches every account with Drive on, newest first, each file with its account", async () => {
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
    })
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
});

await test("an account that fails is listed in missed and the others still answer", async () => {
  const { run } = withConnect(
    serve(searchFilesLive, accounts(BOTH)),
    byAccount({
      work: {
        body: { error: { code: 403, message: "Drive API is not enabled." } },
        status: 403,
      },
    })
  );
  const result = await run(call(searchFiles, { query: "starred = true" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.missed.map((each) => each.account),
    ["work"]
  );
  assert.match(result.success.missed[0]?.reason ?? "", /not enabled/u);
});

await test("a named account is the only one searched, sorted by Drive when there are no words", async () => {
  const { run, sent } = withConnect(serve(searchFilesLive, accounts(BOTH)), {
    body: { files: [file("w1", "2026-12-05T00:00:00.000Z")] },
    status: 200,
  });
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
