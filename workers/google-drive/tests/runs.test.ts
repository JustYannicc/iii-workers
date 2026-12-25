// What runs without asking looks first, and stops where the change would take something from others or
// could not be taken back; what it did comes back as it was before.
import assert from "node:assert/strict";

import { refusedWith } from "connect/testing";
import { untyped } from "google-suite/testing";
import { call } from "iii-effect";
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
import { FORM } from "../src/drive.ts";
import { handlers } from "../src/functions.ts";
import {
  asked,
  DOC,
  FINGERPRINT,
  FOLDER,
  NEW,
  PDF,
  THERE,
  worker,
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

/** Files nobody else has, which the account can bring back from the bin. */
const THEIR_OWN = [
  ["Google says it can come back", {}],
  ["Google does not say", { capabilities: undefined }],
  [
    "Google says no of a file in no bin",
    { capabilities: { canUntrash: false } },
  ],
] as const;
/** Files the account can bring back, and that others lose with it. */
const OTHERS_HAVE = [
  ["it is shared", { shared: true }],
  ["Drive does not say whether it is shared", { shared: undefined }],
  ["it is somebody else's", { ownedByMe: false }],
  ["Drive does not say whose it is", { ownedByMe: undefined }],
  [
    "it is a shared drive's",
    {
      capabilities: { canTrash: true, canUntrash: false },
      driveId: "sd1",
      ownedByMe: undefined,
      shared: undefined,
    },
  ],
  [
    "it is a shared drive's, without a word about taking it out",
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

test.each(THEIR_OWN)(
  "a file nobody else has goes into the bin without asking: %s",
  async (_, rest) => {
    const { changes, failure } = await asked(
      updateFile,
      { id: "file1", trashed: true },
      own(rest)
    );
    assert.equal(changes.length, 1, String(failure));
    // The function that asks is held to what Drive says of taking it out.
    const said = await asked(
      updateAnyFile,
      { ...binned, restorable: false },
      own(rest)
    );
    assert.ok(said.failure instanceof NotWhatWasApproved);
  }
);

test.each(OTHERS_HAVE)(
  "the bin asks where others would lose the file: %s",
  async (_, rest) => {
    const { changes, failure } = await asked(
      updateFile,
      { id: "file1", trashed: true },
      own(rest)
    );
    assert.equal(statusOf(failure), 403);
    assert.equal(changes.length, 0);
    // What the refusal says to give is what Drive has, so the person is asked once.
    const restorable =
      /files::update-any.*restorable (?<said>true|false)/u.exec(String(failure))
        ?.groups?.said;
    const done = await asked(
      updateAnyFile,
      { ...binned, restorable: restorable === "true" },
      own(rest)
    );
    assert.equal(done.changes.length, 1, String(done.failure));
    const wrong = await asked(
      updateAnyFile,
      { ...binned, restorable: restorable !== "true" },
      own(rest)
    );
    assert.ok(wrong.failure instanceof NotWhatWasApproved);
    assert.equal(wrong.changes.length, 0);
  }
);

/** A Google Doc nobody was given, by what Drive says of its versions. */
const published = (versions: Said | undefined) =>
  own({ mimeType: DOC }, { "files/file1/revisions": versions });

test("a document nobody was given goes into the bin while none of its versions is published", async () => {
  const { changes, failure } = await asked(
    updateFile,
    { id: "file1", trashed: true },
    published({ revisions: [{ published: false }, {}] })
  );
  assert.equal(changes.length, 1, String(failure));
});

test.each([
  ["is published", { revisions: [{}, { published: true }] }],
  ["has more versions than one look shows", { nextPageToken: "more" }],
  ["does not show its versions", undefined],
] as const)("a document that %s asks before the bin", async (_, versions) => {
  const { changes, failure } = await asked(
    updateFile,
    { id: "file1", trashed: true },
    published(versions)
  );
  assert.equal(statusOf(failure), 403);
  assert.match(String(failure), /files::update-any/u);
  assert.equal(changes.length, 0);
});

test("of a site Drive does not say whether it is published, so the bin asks", async () => {
  const { changes, failure } = await asked(
    updateFile,
    { id: "file1", trashed: true },
    own(
      { mimeType: "application/vnd.google-apps.site" },
      { "files/file1/revisions": { revisions: [{}] } }
    )
  );
  assert.equal(statusOf(failure), 403);
  assert.match(String(failure), /files::update-any/u);
  assert.equal(changes.length, 0);
});

test("a form goes into the bin for google-forms alone, which looks who answers it", async () => {
  const form = own({ mimeType: FORM, shared: true }).there;
  const agent = await asked(
    updateFile,
    { id: "file1", trashed: true },
    { there: form }
  );
  assert.equal(statusOf(agent.failure), 403);
  assert.match(String(agent.failure), /google-forms::forms::trash/u);
  assert.equal(agent.changes.length, 0);
  const forms = worker(form, "google-forms");
  const result = await forms.run(
    call(updateFile, { id: "file1", trashed: true })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  // Another file has no such way through, nor a form the account could not bring back.
  const others = [
    own({ shared: true }),
    own({ capabilities: undefined, mimeType: FORM, ownedByMe: false }),
  ];
  await Promise.all(
    others.map(async ({ there }) => {
      const refused = await worker(there, "google-forms").run(
        call(updateFile, { id: "file1", trashed: true })
      );
      assert.ok(refused._tag === "Failure");
      assert.equal(statusOf(refused.failure), 403);
    })
  );
});

const PART = { mimeType: PDF, ownedByMe: true, shared: false };
const folderWith = (inside: Said) =>
  own({ mimeType: FOLDER }, { files: inside });

test.each([
  ["nothing", { files: [] }],
  ["only files nobody else has", { files: [PART, PART] }],
] as const)("a folder with %s goes into the bin", async (_, inside) => {
  const { changes, failure, sent } = await asked(
    updateFile,
    { id: "file1", trashed: true },
    folderWith(inside)
  );
  assert.equal(changes.length, 1, String(failure));
  const look = sent.find(({ path }) => path === "/drive/v3/files");
  assert.deepEqual(look?.query, {
    fields:
      "nextPageToken,incompleteSearch,files(driveId,mimeType,ownedByMe,shared)",
    pageSize: "1000",
    q: "'file1' in parents and trashed = false",
  });
});

test.each([
  ["a file others have", { files: [PART, { ...PART, shared: true }] }],
  ["a file Drive says nothing of", { files: [{ mimeType: PDF }] }],
  [
    "a document, which may be published",
    { files: [{ ...PART, mimeType: DOC }] },
  ],
  [
    "a folder, which nobody looked into",
    { files: [{ ...PART, mimeType: FOLDER }] },
  ],
  ["more than one look shows", { files: [PART], nextPageToken: "more" }],
  ["more than Drive looked through", { files: [PART], incompleteSearch: true }],
] as const)("a folder with %s asks before the bin", async (_, inside) => {
  const { changes, failure } = await asked(
    updateFile,
    { id: "file1", trashed: true },
    folderWith(inside)
  );
  assert.equal(statusOf(failure), 403);
  assert.match(String(failure), /files::update-any/u);
  assert.equal(changes.length, 0);
});

test.each(NOT_RESTORABLE)(
  "a file is left to the function that asks: %s",
  async (_, rest) => {
    const { changes, failure } = await asked(
      updateFile,
      { id: "file1", trashed: true },
      own(rest)
    );
    assert.equal(statusOf(failure), 403);
    assert.match(String(failure), /files::update-any.*restorable false/u);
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
