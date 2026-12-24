// What runs without asking looks first, and stops where the change would take something from others or
// could not be taken back; what it did comes back as it was before.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { untyped } from "google-suite/testing";
import { test } from "vitest";

import {
  copyFile,
  createFile,
  createReply,
  NotOffered,
  NotWhatWasApproved,
  previewEmptyTrash,
  requestSignature,
  restoreRevision,
  updateAnyFile,
  updateDrive,
  updateFile,
  updateSettings,
  uploadFile,
} from "../src/contracts.ts";
import { handlers } from "../src/functions.ts";
import {
  asked,
  DOC,
  FINGERPRINT,
  FOLDER,
  NEW,
  PDF,
  THERE,
} from "./approvals.ts";
import type { Said, There } from "./approvals.ts";

const FILE = {
  capabilities: { canUntrash: true },
  downloadRestrictions: {
    itemDownloadRestriction: {
      restrictedForReaders: false,
      restrictedForWriters: false,
    },
  },
  id: "file1",
  mimeType: PDF,
  modifiedTime: "2026-12-08T10:00:00.000Z",
  name: "report.pdf",
  ownedByMe: true,
  parents: ["mine"],
  shared: false,
  trashed: false,
};
/** Drive with file1 as the person's own, but for `rest`. */
const own = (rest: Said = {}, others: There = {}) => ({
  there: { "files/file1": { ...FILE, ...rest }, ...others },
});
const HOME = {
  id: "home",
  mimeType: FOLDER,
  modifiedTime: FILE.modifiedTime,
  name: "Home",
  ownedByMe: true,
  shared: false,
};

const statusOf = (failure: { readonly _tag: string } | undefined) =>
  failure === undefined ? undefined : refusedWith(failure)?.status;

test("a file in a bin it can leave again goes there, and the answer says until when", async () => {
  const before = Date.now();
  const { changes, result } = await asked(
    updateFile,
    { id: "file1", trashed: true },
    own()
  );
  assert.deepEqual(changes[0]?.body, { trashed: true });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.before, { trashed: false });
  const days =
    (Date.parse(result.success.restorable_until ?? "") - before) / 86_400_000;
  assert.ok(days >= 30 && days < 30.01, String(days));
});

/** Files the account can bring back from the bin, by each thing Google may say of one outside it. */
const RESTORABLE = [
  ["Google says so", { capabilities: { canUntrash: true }, ownedByMe: false }],
  ["it is their own", { capabilities: undefined }],
  ["it is their own, untrashed", { capabilities: { canUntrash: false } }],
  [
    "in a shared drive they may put it in the bin",
    {
      capabilities: { canTrash: true, canUntrash: false },
      driveId: "sd1",
      ownedByMe: undefined,
      shared: undefined,
    },
  ],
  [
    "the same, without a word about taking it out",
    {
      capabilities: { canTrash: true },
      driveId: "sd1",
      ownedByMe: undefined,
      shared: undefined,
    },
  ],
] as const;
const NOT_RESTORABLE = [
  [
    "nothing said, and not their own",
    { capabilities: undefined, ownedByMe: undefined },
  ],
  ["somebody else's", { capabilities: { canTrash: true }, ownedByMe: false }],
  [
    "a shared drive's, no role that bins",
    {
      capabilities: { canTrash: false, canUntrash: false },
      driveId: "sd1",
      ownedByMe: undefined,
    },
  ],
  [
    "a shared drive's, nothing said",
    { capabilities: {}, driveId: "sd1", ownedByMe: undefined },
  ],
  [
    "whether it is in the bin is not said",
    { capabilities: { canUntrash: false }, trashed: undefined },
  ],
  [
    "in the bin, where Google's no counts",
    { capabilities: { canTrash: true, canUntrash: false }, trashed: true },
  ],
] as const;
const binned = {
  file_id: "file1",
  file_name: "report.pdf",
  mime_type: PDF,
  trashed: true,
} as const;

test.each(RESTORABLE)(
  "a file goes into the bin without asking when %s",
  async (_, rest) => {
    const kept = await asked(
      updateFile,
      { id: "file1", trashed: true },
      own(rest)
    );
    assert.equal(kept.changes.length, 1, String(kept.failure));
    // The function that asks is held to the same.
    const said = await asked(
      updateAnyFile,
      { ...binned, restorable: false },
      own(rest)
    );
    assert.ok(said.failure instanceof NotWhatWasApproved);
  }
);

test.each(NOT_RESTORABLE)(
  "a file is left to the function that asks: %s",
  async (_, rest) => {
    const { changes, failure } = await asked(
      updateFile,
      { id: "file1", trashed: true },
      own(rest)
    );
    assert.equal(statusOf(failure), 403);
    assert.match(String(failure), /files::update-any/u);
    assert.equal(changes.length, 0);
    const done = await asked(
      updateAnyFile,
      { ...binned, restorable: false },
      own(rest)
    );
    assert.ok(done.result._tag === "Success");
    assert.equal(done.result.success.restorable_until, null);
  }
);

test("out of the bin it comes without a word about it", async () => {
  const { changes, result } = await asked(
    updateFile,
    { id: "file1", trashed: false },
    own({ capabilities: undefined, trashed: true })
  );
  assert.deepEqual(changes[0]?.body, { trashed: false });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.before, { trashed: true });
  assert.equal(result.success.restorable_until, null);
});

test("everything a change changed comes back as it was", async () => {
  const { changes, result } = await asked(
    updateFile,
    {
      add_parents: ["home"],
      description: "New",
      editors_can_share: false,
      folder_color: "#4285F4",
      id: "file1",
      lock_reason: "Final",
      locked: true,
      name: "Plans 2027",
      starred: true,
      viewers_can_copy: false,
    },
    own(
      {
        contentRestrictions: [
          { ownerRestricted: false, readOnly: true, reason: "Draft" },
        ],
      },
      { "files/home": HOME }
    )
  );
  assert.equal(changes.length, 1);
  assert.deepEqual(changes[0]?.body, {
    contentRestrictions: [{ readOnly: true, reason: "Final" }],
    copyRequiresWriterPermission: true,
    description: "New",
    folderColorRgb: "#4285F4",
    name: "Plans 2027",
    starred: true,
    writersCanShare: false,
  });
  assert.equal(changes[0]?.query?.addParents, "home");
  assert.equal(changes[0]?.query?.removeParents, "mine");
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.before, {
    description: null,
    editors_can_copy: true,
    editors_can_share: true,
    folder_color: null,
    lock_owner_only: false,
    lock_reason: "Draft",
    locked: true,
    name: "report.pdf",
    parents: ["mine"],
    starred: false,
    viewers_can_copy: true,
  });
});

type Flags = Readonly<Record<string, boolean>>;
const downloads = (limits: Flags): Said => ({
  downloadRestrictions: { itemDownloadRestriction: limits },
});
const lock = (restriction: Flags): Said => ({
  contentRestrictions: [{ readOnly: true, ...restriction }],
});

test("a limit or a lock that could not be set back is left to the function that asks", async () => {
  for (const [rest, change] of [
    [
      downloads({ restrictedForReaders: true, restrictedForWriters: true }),
      { viewers_can_copy: true },
    ],
    [
      downloads({ restrictedForReaders: true, restrictedForWriters: true }),
      { viewers_can_copy: false },
    ],
    // Drive does not say.
    [downloads({}), { viewers_can_copy: true }],
    [{ downloadRestrictions: undefined }, { viewers_can_copy: true }],
    [lock({ ownerRestricted: true }), { locked: false }],
    [lock({ ownerRestricted: true }), { locked: true }],
    [lock({}), { locked: false }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { changes, failure } = await asked(
      updateFile,
      { id: "file1", ...change },
      own(rest)
    );
    assert.equal(statusOf(failure), 403, JSON.stringify([rest, change]));
    assert.match(String(failure), /files::update-any/u);
    assert.equal(changes.length, 0);
  }
  // The file's own limit is what comes back, not one its organisation adds.
  const { result } = await asked(
    updateFile,
    { id: "file1", viewers_can_copy: false },
    own({ copyRequiresWriterPermission: true })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.before, {
    editors_can_copy: true,
    viewers_can_copy: true,
  });
});

test("a file others have is renamed and starred, and nothing about their rights is changed", async () => {
  const others = [
    { shared: true },
    { shared: undefined },
    { ownedByMe: false },
    { ownedByMe: undefined },
    { driveId: "sd1" },
  ];
  for (const rest of others) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const named = await asked(
      updateFile,
      { id: "file1", name: "Plan", starred: true },
      own(rest)
    );
    assert.equal(named.changes.length, 1);
    for (const change of [
      { locked: true },
      { locked: false },
      { editors_can_share: true },
      { viewers_can_copy: true },
      { name: "Plan", viewers_can_copy: false },
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      const { changes, failure } = await asked(
        updateFile,
        { id: "file1", ...change },
        own(rest)
      );
      assert.equal(statusOf(failure), 403, JSON.stringify([rest, change]));
      assert.equal(changes.length, 0);
    }
  }
});

test("a file moves between folders nobody else has, and no other way", async () => {
  const there = { "files/home": HOME };
  for (const [rest, move] of [
    // Into a shared folder, and out of one: Drive takes access with the folder.
    [{}, { add_parents: ["team"] }],
    [{ parents: ["team"] }, { add_parents: ["home"] }],
    [{ parents: ["team"] }, { remove_parents: ["team"] }],
    // Not the person's own, or in a shared drive.
    [{ ownedByMe: false }, { add_parents: ["home"] }],
    [{ driveId: "sd1" }, { add_parents: ["home"] }],
    // Where it is now is not shown.
    [{ parents: undefined }, { add_parents: ["home"] }],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { changes, failure } = await asked(
      updateFile,
      { id: "file1", ...move },
      own(rest, there)
    );
    assert.equal(statusOf(failure), 403, JSON.stringify([rest, move]));
    assert.match(String(failure), /files::update-any/u);
    assert.equal(changes.length, 0);
  }
  const wrong = await asked(
    updateFile,
    { id: "file1", remove_parents: ["home"] },
    own({}, there)
  );
  assert.equal(statusOf(wrong.failure), 409);
  // It is there already: nothing is moved, and nothing is said of a move.
  const stays = await asked(
    updateFile,
    { add_parents: ["mine"], id: "file1", name: "Plan" },
    own()
  );
  assert.equal(stays.changes[0]?.query?.addParents, undefined);
  assert.ok(stays.result._tag === "Success");
  assert.deepEqual(stays.result.success.before, { name: "report.pdf" });
  // So is a file in My Drive that is moved to root, its other name.
  const root = await asked(
    updateFile,
    { add_parents: ["root"], id: "file1", name: "Plan" },
    own({}, { "files/root": { ...HOME, id: "mine" } })
  );
  assert.equal(root.changes[0]?.query?.addParents, undefined);
  assert.equal(root.changes[0]?.query?.removeParents, undefined);
});

test("a move the person approved answers where the file was", async () => {
  const { changes, result } = await asked(
    updateAnyFile,
    {
      file_id: "file1",
      file_name: "report.pdf",
      from_folder: null,
      mime_type: PDF,
      to_folder: { id: "team", name: "Team" },
    },
    own({ parents: undefined })
  );
  assert.equal(changes[0]?.query?.addParents, "team");
  assert.equal(changes[0]?.query?.removeParents, undefined);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.before, { parents: [] });
});

test("nothing new is made in a folder others have", async () => {
  const { changes, failure } = await asked(createFile, {
    name: "Budget",
    parent_id: "team",
    type: "spreadsheet",
  });
  assert.equal(statusOf(failure), 403);
  assert.match(String(failure), /files::create-any/u);
  assert.equal(changes.length, 0);
});

test("a shared drive renamed answers its name and color before", async () => {
  const { changes, result } = await asked(updateDrive, {
    color: "#000000",
    id: "sd1",
    name: "Family",
  });
  assert.deepEqual(changes[0]?.body, { colorRgb: "#000000", name: "Family" });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.before, { color: "#4285F4", name: "Team" });
});

/** A bin whose list says `page` too. */
const many = (page: Said) => ({
  there: {
    files: {
      files: [
        { id: "a", name: "a" },
        { id: "b", name: "b" },
      ],
      ...page,
    },
  },
});

test("a bin is counted to its end, or not at all", async () => {
  const counted = await asked(previewEmptyTrash, {});
  assert.ok(counted.result._tag === "Success");
  assert.deepEqual(counted.result.success, {
    files: 4,
    fingerprint: FINGERPRINT,
    latest: ["Old plan", "Draft", "Notes"],
  });
  assert.equal(counted.sent[0]?.query?.q, "trashed = true and 'me' in owners");
  const ofDrive = await asked(previewEmptyTrash, { drive_id: "sd1" });
  assert.equal(ofDrive.sent[0]?.query?.driveId, "sd1");
  assert.equal(ofDrive.sent[0]?.query?.q, "trashed = true");
  // Every page names another one.
  const endless = await asked(
    previewEmptyTrash,
    {},
    many({ nextPageToken: "more" })
  );
  assert.equal(statusOf(endless.failure), 413);
  assert.equal(endless.sent.length, 10);
  const partly = await asked(
    previewEmptyTrash,
    {},
    many({ incompleteSearch: true })
  );
  assert.equal(statusOf(partly.failure), 503);
});

test("a version put back is its bytes, uploaded as the newest", async () => {
  const version = {
    file_id: "file1",
    id: "v1",
    modified_at: FILE.modifiedTime,
  };
  const { changes } = await asked(restoreRevision, {
    ...version,
    file_name: "report.pdf",
    mime_type: PDF,
  });
  assert.equal(changes[0]?.path, "/upload/drive/v3/files/file1");
  assert.equal(changes[0]?.query?.uploadType, "media");
  assert.equal(changes[0]?.body_base64, NEW);
  assert.equal(changes[0]?.content_type, PDF);
  const google = await asked(
    restoreRevision,
    {
      ...version,
      file_id: "doc1",
      file_name: "Garden plans",
      mime_type: DOC,
    },
    { there: { "files/doc1/revisions/v1": THERE["files/file1/revisions/v1"] } }
  );
  assert.ok(google.failure instanceof NotOffered);
  assert.match(google.failure.route, /browser/u);
  assert.equal(google.changes.length, 0);
});

test("what cannot act yet refuses though the person allowed it, and sends nothing", async () => {
  const signed = await asked(requestSignature, {
    file_id: "file1",
    signers: ["bo@example.com"],
  });
  const set = await asked(updateSettings, { theme: "dark" });
  for (const { failure, sent } of [signed, set]) {
    assert.ok(failure instanceof NotOffered);
    assert.equal(sent.length, 0);
  }
});

test("a field a function does not take is refused by name, not dropped", async () => {
  for (const [contract, input] of [
    [updateFile, { id: "file1", name: "x" }],
    [copyFile, { id: "file1" }],
    [uploadFile, { base64: NEW, content_type: PDF, name: "x" }],
    [
      createReply,
      {
        comment_by: null,
        comment_id: "c1",
        comment_text: "x",
        content: "x",
        file_id: "file1",
        file_name: "report.pdf",
        mime_type: PDF,
      },
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, so each is seen alone
    const { failure, sent } = await asked(untyped(contract), {
      ...input,
      visibility: "public",
    });
    assert.match(String(failure), /it takes no field visibility, only /u);
    assert.equal(sent.length, 0);
  }
});

test("each function says whom it acts for", () => {
  assert.deepEqual(
    handlers.flatMap(({ spec }) =>
      spec.readOnly === true || spec.onBehalf !== undefined ? [] : [spec.id]
    ),
    []
  );
});
