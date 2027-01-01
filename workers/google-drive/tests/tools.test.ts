import "iii-effect/private";
import assert from "node:assert/strict";

import { askedAtEveryStep, toolReply, withConnect } from "connect/testing";
import type { Schema } from "effect";
import { Effect, Result } from "effect";
import { googleBlocked, googleDeclined } from "google-suite/testing/tools";
import type { CallFailed, IIIWorker } from "iii-effect";
import { call, waitFor } from "iii-effect";
import { test } from "vitest";

import {
  fileReaders,
  getComment,
  getDrive,
  getFile,
  getPermission,
  getReply,
  getRevision,
  listComments,
  listDrives,
  listFiles,
  listPermissions,
  listReplies,
  listRevisions,
  readFile,
  searchFiles,
  ServiceRefused,
} from "../src/contracts.ts";
import type { ReadFailure, NotText } from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { served } from "./harness.ts";
import {
  answer,
  byTools,
  file,
  metadata,
  permission,
  revision,
  steps,
} from "./tool-world.ts";

type Read = Effect.Effect<
  unknown,
  typeof ReadFailure.Type | NotText | CallFailed,
  IIIWorker
>;
const forgetAnswer = (read: Read) => Effect.asVoid(read);

const onFile = { account: "work", id: file.id };
const onList = { account: "work", file_id: file.id };
const onPermission = { ...onList, id: permission.id };
const onRevision = { ...onList, id: revision.id };
const search = {
  account: "work",
  text: "Ada's plans",
  type: "document",
} as const;

const apiFile = {
  id: file.id,
  mimeType: file.mimeType,
  modifiedTime: file.modifiedTime,
  name: file.title,
  webViewLink: file.viewUrl,
};
const api = (body: Schema.Json) =>
  withConnect(served, { body, status: 200 }, { service: service.service });

test("each account is asked its way once, with only its own requests", async () => {
  const stand = byTools(answer, true);
  const result = await stand.run(call(searchFiles, { text: "plans" }));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(
    result.success.files.map((each) => each.account),
    ["work"]
  );
  assert.deepEqual(stand.asked.toSorted(), ["home", "work"]);
  assert.deepEqual(
    stand.toApi.map((each) => each.account),
    ["home"]
  );
  assert.deepEqual(
    stand.sent.map((each) => each.account),
    ["work"]
  );
  assert.deepEqual(stand.faults, []);
});

test("search keeps words quoted, types separate and fullText results in relevance order", async () => {
  const stand = byTools();
  const result = await stand.run(call(searchFiles, search));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(
    result,
    await api({ files: [apiFile] }).run(call(searchFiles, search))
  );
  assert.deepEqual(stand.sent, [
    {
      account: "work",
      tool: "search_files",
      arguments: {
        excludeContentSnippets: true,
        pageSize: 20,
        query: String.raw`(title contains 'Ada\'s plans' or fullText contains 'Ada\'s plans') and mimeType = 'application/vnd.google-apps.document' and trashed = false`,
      },
    },
  ]);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("a page keeps its token, folder and sort, including a word inside quotes", async () => {
  const stand = byTools(() =>
    toolReply.answers({ files: [file], nextPageToken: "more" })
  );
  const input = {
    limit: 2,
    order: "opened",
    page_token: "start",
    query: "'root' in parents and (name = 'fullText name' or sharedWithMe)",
  } as const;
  const result = await stand.run(call(listFiles, input));
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(
    result,
    await api({ files: [apiFile], nextPageToken: "more" }).run(
      call(listFiles, input)
    )
  );
  assert.deepEqual(stand.sent, [
    {
      account: undefined,
      tool: "search_files",
      arguments: {
        excludeContentSnippets: true,
        orderBy: "viewedByMeTime desc",
        pageSize: 2,
        pageToken: "start",
        query:
          "(parentId = 'root' and (title = 'fullText name' or sharedWithMe = true)) and (trashed = true or trashed = false)",
      },
    },
  ]);
  const more = await stand.run(call(searchFiles, search));
  assert.ok(Result.isSuccess(more), String(more));
  assert.equal(more.success.incomplete, false);
  assert.deepEqual(more.success.next_pages, [
    { account: "work", page_token: "more" },
  ]);
  const [next] = more.success.next_pages;
  assert.ok(next);
  await stand.run(call(searchFiles, { ...search, ...next }));
  assert.deepEqual(
    stand.sent.slice(1).map((sent) => sent.arguments.pageToken),
    [undefined, "more"]
  );
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("file details and readers use the same account for metadata and permissions", async () => {
  const stand = byTools();
  const details = await stand.run(call(getFile, onFile));
  assert.ok(Result.isSuccess(details), String(details));
  assert.deepEqual(
    details,
    await api({
      ...apiFile,
      ownedByMe: true,
      shared: true,
      parents: ["p1"],
      starred: true,
      writersCanShare: false,
      copyRequiresWriterPermission: true,
    }).run(call(getFile, onFile))
  );
  const readers = await stand.run(call(fileReaders, onFile));
  assert.ok(Result.isSuccess(readers), String(readers));
  assert.deepEqual(readers.success, {
    anyone: null,
    drive_member: false,
    edited_by_me: true,
    name: file.title,
    owned_by_me: true,
  });
  const pair = [
    {
      account: "work",
      tool: "get_file_metadata",
      arguments: {
        fileId: file.id,
        includeRichMetadata: true,
        excludeContentSnippets: true,
      },
    },
    {
      account: "work",
      tool: "get_file_permissions",
      arguments: { fileId: file.id },
    },
  ];
  assert.deepEqual(stand.sent, [...pair, ...pair]);
  assert.deepEqual(stand.asked, ["work", "work"]);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test.each([
  { visibility: "UNLISTED" },
  { publishMetadata: { publishedRevisionId: "v1" } },
])(
  "public visibility or publication counts even without an anyone permission",
  async (facts) => {
    const stand = byTools((sent) =>
      sent.tool === "get_file_metadata"
        ? toolReply.answers({ ...metadata, ...facts })
        : answer(sent)
    );
    const result = await stand.run(call(fileReaders, onFile));
    assert.ok(Result.isSuccess(result) && result.success.anyone === true);
    assert.deepEqual([...stand.faults, ...stand.toApi], []);
  }
);

test("a shortcut is followed once and the text is cut at whole characters", async () => {
  const stand = byTools();
  const result = await stand.run(
    call(readFile, { id: "shortcut", max_chars: 1, from_char: 1 })
  );
  assert.ok(Result.isSuccess(result), String(result));
  assert.deepEqual(result.success, {
    id: file.id,
    name: file.title,
    mime_type: file.mimeType,
    format: "text",
    text: "😀",
    truncated: true,
    next_char: 3,
    left_out: "Google may leave out text from large files.",
  });
  assert.deepEqual(stand.asked, ["work"]);
  assert.deepEqual(stand.sent, [
    {
      account: undefined,
      tool: "get_file_metadata",
      arguments: { fileId: "shortcut", excludeContentSnippets: true },
    },
    {
      account: undefined,
      tool: "get_file_metadata",
      arguments: { fileId: file.id, excludeContentSnippets: true },
    },
    {
      account: undefined,
      tool: "read_file_content",
      arguments: { fileId: file.id, includeComments: false },
    },
  ]);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
  await Effect.runPromise(
    waitFor("read event", () => stand.events.some((event) => "file" in event))
  );
  assert.doesNotMatch(
    JSON.stringify(stand.events),
    /Plan|😀|work@example.com/u
  );
});

test("both ways fit escaped text in the answer, and the next part completes it", async () => {
  const content = '😀"\n'.repeat(12_000);
  const stand = byTools((sent) =>
    sent.tool === "get_file_metadata"
      ? toolReply.answers({
          ...file,
          mimeType: "application/vnd.google-apps.spreadsheet",
        })
      : toolReply.answers({ fileContent: content })
  );
  const rest = withConnect(
    served,
    (sent) => ({
      body:
        sent.answer === "base64"
          ? Buffer.from(content).toString("base64")
          : { ...apiFile, mimeType: "application/vnd.google-apps.spreadsheet" },
      status: 200,
    }),
    { service: service.service }
  );
  const [left, right] = await Promise.all(
    [stand, rest].map(async ({ run }) => {
      const first = await run(call(readFile, onFile));
      assert.ok(
        Result.isSuccess(first) && first.success.next_char !== null,
        String(first)
      );
      assert.ok(Buffer.byteLength(JSON.stringify(first.success)) < 80_000);
      if (run === stand.run) {
        assert.equal(first.success.format, "text");
        assert.match(first.success.left_out ?? "", /tabs may be missing/u);
      }
      const next = await run(
        call(readFile, { ...onFile, from_char: first.success.next_char })
      );
      assert.ok(Result.isSuccess(next));
      assert.equal(next.success.next_char, null);
      assert.equal(first.success.text + next.success.text, content);
      return first.success.next_char;
    })
  );
  assert.equal(left, right);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("permissions and versions match the API where Google supplies the same fields", async () => {
  const stand = byTools();
  const permissions = await stand.run(call(listPermissions, onList));
  const one = await stand.run(call(getPermission, onPermission));
  const versions = await stand.run(call(listRevisions, onList));
  const version = await stand.run(call(getRevision, onRevision));
  const old = {
    id: revision.id,
    mimeType: revision.mimeType,
    modifiedTime: revision.modifiedTime,
    keepForever: false,
  };
  assert.ok(Result.isSuccess(permissions) && Result.isSuccess(one));
  assert.ok(Result.isSuccess(versions) && Result.isSuccess(version));
  assert.deepEqual(
    permissions,
    await api({ permissions: [permission] }).run(call(listPermissions, onList))
  );
  assert.deepEqual(
    one,
    await api(permission).run(call(getPermission, onPermission))
  );
  assert.deepEqual(
    versions,
    await api({ revisions: [old] }).run(call(listRevisions, onList))
  );
  assert.deepEqual(version, await api(old).run(call(getRevision, onRevision)));
  const request = { account: "work", arguments: { fileId: file.id } };
  const access = { ...request, tool: "get_file_permissions" };
  const history = { ...request, tool: "list_file_revisions" };
  assert.deepEqual(stand.sent, [access, access, history, history]);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("permissions omit the published view and page locally without losing the next one", async () => {
  const stand = byTools(() =>
    toolReply.answers({
      permissions: [
        { ...permission, id: "published", view: "published" },
        permission,
        {
          id: "p2",
          role: "reader",
          type: "domain",
          displayName: "example.com",
          view: "metadata",
        },
      ],
    })
  );
  const first = await stand.run(call(listPermissions, { ...onList, limit: 1 }));
  assert.ok(Result.isSuccess(first) && first.success.next_page_token !== null);
  assert.deepEqual(
    first.success.permissions.map((each) => each.id),
    ["p1"]
  );
  const second = await stand.run(
    call(listPermissions, {
      ...onList,
      page_token: first.success.next_page_token,
    })
  );
  assert.ok(Result.isSuccess(second));
  assert.deepEqual(
    second.success.permissions.map((each) => [
      each.id,
      each.view,
      each.domain,
      each.allow_discovery,
    ]),
    [["p2", "metadata", null, null]]
  );
  assert.equal(second.success.next_page_token, null);
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("versions page oldest first, detecting a change of order between pages", async () => {
  const older = {
    ...revision,
    id: "v0",
    modifiedTime: "2026-12-02T10:00:00Z",
    lastModifyingUserName: "Alex",
    publishMetadata: { publishedRevisionId: "v0" },
  };
  const stand = byTools(() =>
    toolReply.answers({ revisions: [revision, older] })
  );
  const first = await stand.run(call(listRevisions, { ...onList, limit: 1 }));
  assert.ok(Result.isSuccess(first) && first.success.next_page_token !== null);
  assert.deepEqual(
    first.success.revisions.map((each) => [
      each.id,
      each.published,
      each.modified_by,
    ]),
    [["v0", true, null]]
  );
  const input = { ...onList, page_token: first.success.next_page_token };
  const second = await stand.run(call(listRevisions, input));
  assert.ok(Result.isSuccess(second));
  assert.deepEqual(
    second.success.revisions.map((each) => each.id),
    ["v1"]
  );
  assert.equal(second.success.next_page_token, null);
  const changed = byTools();
  const result = await changed.run(call(listRevisions, input));
  assert.ok(
    Result.isFailure(result) && result.failure instanceof ServiceRefused
  );
  assert.deepEqual([...stand.faults, ...stand.toApi, ...changed.toApi], []);
});

test("unsupported inputs stop before either request", async () => {
  const stand = byTools();
  const cases = [
    ...(["name", "largest", "created", "shared"] as const).map((order) =>
      call(listFiles, { order })
    ),
    ...[
      "'root' in ancestors",
      "name > 'x'",
      "properties has { key = 'a' }",
      "name = 'bad",
      "starred = true or",
      "appProperties = 'hidden'",
      "name contains 'slides'",
      "name contains 'bad\\\\path'",
    ].map((query) => call(listFiles, { query })),
    call(searchFiles, { ...search, query: "visibility = 'limited'" }),
    call(searchFiles, { ...search, text: "pdf" }),
    call(searchFiles, {
      ...search,
      query: "starred = true) or (trashed = true",
    }),
    call(listPermissions, { ...onList, published_view: true }),
    call(listPermissions, { ...onList, page_token: "from-api" }),
    call(listRevisions, { ...onList, page_token: "from-api" }),
    call(listDrives, { as_admin: true }),
    call(getDrive, { id: "d1", as_admin: true }),
    call(listDrives, { query: "hidden = false" }),
    call(listDrives, { query: "name = 'a' or starred = true" }),
    call(listComments, { ...onList, since: file.modifiedTime }),
    call(listComments, { ...onList, include_deleted: true }),
    call(getComment, { ...onList, id: "c1", include_deleted: true }),
    call(listReplies, { ...onList, comment_id: "c1", include_deleted: true }),
    call(getReply, {
      ...onList,
      comment_id: "c1",
      id: "r1",
      include_deleted: true,
    }),
  ];
  await Promise.all(
    cases.map(async (action) => {
      const result = await stand.run(forgetAnswer(action));
      assert.ok(
        Result.isFailure(result) && result.failure instanceof ServiceRefused,
        String(result)
      );
      assert.equal(result.failure.status, 400);
    })
  );
  assert.deepEqual([...stand.sent, ...stand.toApi], []);
});

test.each([
  ["person", googleDeclined],
  ["administrator", googleBlocked],
  ["limit", toolReply.http(429)],
  ["unavailable", toolReply.breaks],
] as const)(
  "Google's refusal (%s) reaches every caller and never sends a request to the API",
  async (why, reply) => {
    const stand = byTools(() => reply);
    const cases = [
      call(searchFiles, search),
      call(listFiles, {}),
      call(readFile, onFile),
      call(getFile, onFile),
      call(fileReaders, onFile),
      call(listPermissions, onList),
      call(getPermission, onPermission),
      call(listRevisions, onList),
      call(getRevision, onRevision),
      call(listDrives, {}),
      call(getDrive, { id: "d1" }),
      call(listComments, onList),
      call(getComment, { ...onList, id: "c1" }),
      call(listReplies, { ...onList, comment_id: "c1" }),
      call(getReply, { ...onList, comment_id: "c1", id: "r1" }),
    ];
    await Promise.all(
      cases.map(async (action) => {
        const result = await stand.run(forgetAnswer(action));
        assert.ok(Result.isFailure(result));
        if (why === "unavailable") {
          assert.equal(result.failure._tag, "ServiceUnavailable");
        } else {
          assert.ok(
            result.failure._tag === "ToolRefused" && result.failure.by === why,
            String(result.failure)
          );
        }
      })
    );
    assert.equal(stand.sent.length, cases.length);
    assert.deepEqual([...stand.faults, ...stand.toApi], []);
  }
);

test("missing required facts never become empty lists, false flags or empty text", async () => {
  const stand = byTools((sent) =>
    sent.tool === "get_file_metadata"
      ? toolReply.answers({ ...file, owner: metadata.owner })
      : toolReply.answers({})
  );
  await Promise.all(
    [
      call(readFile, onFile),
      call(getFile, onFile),
      call(listPermissions, onList),
      call(listRevisions, onList),
    ].map(async (action) => {
      const result = await stand.run(forgetAnswer(action));
      assert.ok(
        Result.isFailure(result) && result.failure._tag === "UnexpectedAnswer",
        String(result)
      );
      assert.doesNotMatch(result.failure.message, /Plan|work@example.com/u);
    })
  );
  const never = await stand.run(call(fileReaders, onFile));
  assert.ok(Result.isFailure(never) && never.failure instanceof ServiceRefused);
  const malformed = byTools(() =>
    toolReply.answers({ files: [{ title: "Plan" }] })
  );
  const result = await malformed.run(call(listFiles, {}));
  assert.ok(
    Result.isFailure(result) && result.failure._tag === "UnexpectedAnswer"
  );
  assert.deepEqual(
    [...stand.faults, ...stand.toApi, ...malformed.faults, ...malformed.toApi],
    []
  );
});

test("a missing item is a refusal and a later failed tool never falls back", async () => {
  const stand = byTools();
  await Promise.all(
    [
      call(getPermission, { ...onList, id: "gone" }),
      call(getRevision, { ...onList, id: "gone" }),
    ].map(async (action) => {
      const result = await stand.run(forgetAnswer(action));
      assert.ok(
        Result.isFailure(result) &&
          result.failure instanceof ServiceRefused &&
          result.failure.status === 404
      );
    })
  );
  const denied = byTools((sent) =>
    sent.tool === "get_file_metadata" ? answer(sent) : googleDeclined
  );
  const result = await denied.run(call(readFile, onFile));
  assert.ok(Result.isFailure(result) && result.failure._tag === "ToolRefused");
  assert.equal(denied.sent.length, 2);
  assert.deepEqual(
    [...stand.faults, ...stand.toApi, ...denied.faults, ...denied.toApi],
    []
  );
});

test("a question at any tool call reaches the caller and resumes on the same way", async () => {
  assert.equal(
    await askedAtEveryStep(searchFiles, { text: "plans" }, steps),
    2
  );
  assert.equal(await askedAtEveryStep(listFiles, {}, steps), 1);
  assert.equal(await askedAtEveryStep(getFile, onFile, steps), 2);
  assert.equal(await askedAtEveryStep(fileReaders, onFile, steps), 2);
  assert.equal(await askedAtEveryStep(readFile, { id: "shortcut" }, steps), 3);
  assert.equal(await askedAtEveryStep(listPermissions, onList, steps), 1);
  assert.equal(await askedAtEveryStep(getPermission, onPermission, steps), 1);
  assert.equal(await askedAtEveryStep(listRevisions, onList, steps), 1);
  assert.equal(await askedAtEveryStep(getRevision, onRevision, steps), 1);
});

test("a long list leaves room for the next page token", async () => {
  const revisions = Array.from({ length: 500 }, (_, i) => ({
    ...revision,
    id: `v${i}`,
  }));
  const stand = byTools(() => toolReply.answers({ revisions }));
  const first = await stand.run(
    call(listRevisions, { ...onList, limit: 1000 })
  );
  assert.ok(
    Result.isSuccess(first) && first.success.next_page_token !== null,
    String(first)
  );
  assert.ok(Buffer.byteLength(JSON.stringify(first.success)) < 80_000);
  const next = await stand.run(
    call(listRevisions, {
      ...onList,
      limit: 1000,
      page_token: first.success.next_page_token,
    })
  );
  assert.ok(Result.isSuccess(next));
  assert.equal(next.success.next_page_token, null);
  assert.deepEqual(
    [...first.success.revisions, ...next.success.revisions].map(
      (each) => each.id
    ),
    revisions.map((each) => each.id)
  );
  assert.deepEqual([...stand.faults, ...stand.toApi], []);
});

test("a documented empty search succeeds and an unreadable tool response fails", async () => {
  const empty = byTools(() => toolReply.answers({}));
  const result = await empty.run(call(listFiles, {}));
  assert.ok(Result.isSuccess(result));
  assert.deepEqual(result.success, {
    files: [],
    incomplete: false,
    next_page_token: null,
  });
  const missing = byTools(() => toolReply.result({ content: [] }));
  const failed = await missing.run(call(listFiles, {}));
  assert.ok(Result.isFailure(failed));
  assert.deepEqual([...empty.faults, ...empty.toApi, ...missing.toApi], []);
});

test("a different last editor and a shared drive leave required reader facts unknown", async () => {
  const other = byTools(() =>
    toolReply.answers({
      ...metadata,
      lastModifyingUserEmail: "other@example.com",
    })
  );
  const shared = byTools(() =>
    toolReply.answers({ ...metadata, sharedDriveId: "d1" })
  );
  const before = await other.run(call(fileReaders, onFile));
  const member = await shared.run(call(fileReaders, onFile));
  assert.ok(
    Result.isFailure(before) && before.failure instanceof ServiceRefused
  );
  assert.ok(
    Result.isFailure(member) && member.failure instanceof ServiceRefused
  );
  assert.deepEqual(
    [...other.faults, ...other.toApi, ...shared.faults, ...shared.toApi],
    []
  );
});

test("a link is read by id, with an empty string distinct from unsupported formatting", async () => {
  const id = "abcdefghijk";
  const input = { id: `https://docs.google.com/document/d/${id}/edit` };
  const reading = (supported: boolean) =>
    byTools((sent) =>
      sent.tool === "get_file_metadata"
        ? toolReply.answers({ ...file, id })
        : toolReply.answers({
            fileContent: "",
            textFormattingNotSupported: !supported,
          })
    );
  const empty = reading(true);
  const unsupported = reading(false);
  const found = await empty.run(call(readFile, input));
  const refused = await unsupported.run(call(readFile, input));
  assert.ok(
    Result.isSuccess(found) &&
      found.success.text === "" &&
      !found.success.truncated
  );
  assert.ok(Result.isFailure(refused) && refused.failure._tag === "NotText");
  assert.deepEqual(
    empty.sent.map((each) => each.arguments.fileId),
    [id, id]
  );
  assert.deepEqual(
    [
      ...empty.faults,
      ...empty.toApi,
      ...unsupported.faults,
      ...unsupported.toApi,
    ],
    []
  );
});
