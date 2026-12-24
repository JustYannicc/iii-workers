// Making and changing files, their labels, and who they are shared with: what each function asks
// Drive, and what it makes of Drive's documented answers.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  createFile,
  createPermission,
  cseKeyService,
  deleteFile,
  deletePermission,
  emptyTrash,
  generateIds,
  getAccessProposal,
  getFile,
  listActivity,
  listFiles,
  NotOffered,
  getPermission,
  listAccessProposals,
  listLabels,
  listPermissions,
  modifyLabels,
  resolveAccessProposal,
  updateFile,
  updatePermission,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { expectCall, served } from "./harness.ts";

const DETAILS =
  "id,name,mimeType,modifiedTime,webViewLink,parents,starred,trashed,description,driveId,createdTime,viewedByMeTime,size,ownedByMe,shared,folderColorRgb,writersCanShare,copyRequiresWriterPermission,contentRestrictions(readOnly),shortcutDetails(targetId)";
const FOLDER = {
  id: "folder1",
  kind: "drive#file",
  mimeType: "application/vnd.google-apps.folder",
  modifiedTime: "2026-12-08T10:00:00.000Z",
  name: "Plans",
  parents: ["root1"],
  starred: false,
  trashed: false,
  webViewLink: "https://drive.google.com/drive/folders/folder1",
};

test("create makes an empty folder or Google file from JSON alone", async () => {
  const made = await expectCall(
    createFile,
    { name: "Plans", parent_id: "root1", type: "folder" },
    FOLDER,
    {
      body: {
        mimeType: "application/vnd.google-apps.folder",
        name: "Plans",
        parents: ["root1"],
      },
      method: "POST",
      path: "/drive/v3/files",
      // Not open to a whole organisation, whatever its default for new files.
      query: {
        fields: DETAILS,
        ignoreDefaultVisibility: "true",
        supportsAllDrives: "true",
      },
    }
  );
  assert.deepEqual(made, {
    created_at: null,
    description: null,
    drive_id: null,
    editors_can_share: true,
    folder_color: null,
    id: "folder1",
    locked: false,
    mime_type: "application/vnd.google-apps.folder",
    modified_at: "2026-12-08T10:00:00.000Z",
    name: "Plans",
    owned_by_me: false,
    parents: ["root1"],
    shared: false,
    shortcut_to: null,
    size: null,
    starred: false,
    trashed: false,
    viewed_at: null,
    viewers_can_copy: true,
    web_link: "https://drive.google.com/drive/folders/folder1",
  });
});

test("get answers where a file is, its star and its trash", async () => {
  const found = await expectCall(
    getFile,
    { id: "folder1" },
    { ...FOLDER, driveId: "sd1", starred: true },
    {
      method: "GET",
      path: "/drive/v3/files/folder1",
      query: { fields: DETAILS, supportsAllDrives: "true" },
    }
  );
  assert.deepEqual(
    [found.drive_id, found.parents, found.starred],
    ["sd1", ["root1"], true]
  );
});

test("update renames, stars, trashes and moves in one patch", async () => {
  const moved = await expectCall(
    updateFile,
    {
      add_parents: ["a1", "a2"],
      id: "file1",
      name: "Plans 2027",
      remove_parents: ["root1"],
      starred: true,
      trashed: true,
    },
    {
      ...FOLDER,
      id: "file1",
      parents: ["a1", "a2"],
      starred: true,
      trashed: true,
    },
    {
      body: { name: "Plans 2027", starred: true, trashed: true },
      method: "PATCH",
      path: "/drive/v3/files/file1",
      query: {
        addParents: "a1,a2",
        fields: DETAILS,
        removeParents: "root1",
        supportsAllDrives: "true",
      },
    }
  );
  assert.deepEqual(
    [moved.parents, moved.starred, moved.trashed],
    [["a1", "a2"], true, true]
  );
});

test("delete, empty-trash, generate-ids and cse-key-service", async () => {
  assert.deepEqual(
    await expectCall(deleteFile, { id: "file1" }, null, {
      method: "DELETE",
      path: "/drive/v3/files/file1",
      query: { supportsAllDrives: "true" },
    }),
    { id: "file1" }
  );
  assert.deepEqual(
    await expectCall(emptyTrash, { drive_id: "sd1" }, null, {
      method: "DELETE",
      path: "/drive/v3/files/trash",
      query: { driveId: "sd1" },
    }),
    { emptied: true }
  );
  assert.deepEqual(
    await expectCall(
      generateIds,
      { count: 2 },
      { ids: ["n1", "n2"], kind: "drive#generatedIds", space: "drive" },
      {
        method: "GET",
        path: "/drive/v3/files/generateIds",
        query: { count: "2", space: "drive" },
      }
    ),
    { ids: ["n1", "n2"] }
  );
  assert.deepEqual(
    await expectCall(
      cseKeyService,
      { file_id: "n3" },
      { currentKaclsId: "k1", fileId: "n3", jwt: "[withheld]" },
      {
        method: "GET",
        path: "/drive/v3/files/generateCseToken",
        query: { fileId: "n3" },
      }
    ),
    { file_id: "n3", kacls_id: "k1", kacls_name: null }
  );
  // The token never leaves connect: connect blanks it in the answer to that path.
  assert.deepEqual(service.service.api.withhold, [
    { fields: ["jwt"], path: "/drive/v3/files/generateCseToken" },
  ]);
});

const LABEL = {
  fields: {
    f1: { id: "f1", kind: "drive#labelField", text: ["Q4"], valueType: "text" },
    f2: {
      id: "f2",
      user: [{ emailAddress: "ada@example.com", kind: "drive#user" }],
      valueType: "user",
    },
  },
  id: "label1",
  kind: "drive#label",
  revisionId: "3",
};

test("labels are listed with their values as text, and modified all at once", async () => {
  const listed = await expectCall(
    listLabels,
    { file_id: "file1" },
    { kind: "drive#labelList", labels: [LABEL] },
    { method: "GET", path: "/drive/v3/files/file1/listLabels", query: {} }
  );
  assert.deepEqual(listed.labels[0]?.fields, [
    { id: "f1", type: "text", values: ["Q4"] },
    { id: "f2", type: "user", values: ["ada@example.com"] },
  ]);
  const modified = await expectCall(
    modifyLabels,
    {
      changes: [
        { fields: [{ field_id: "f1", texts: ["Q1"] }], label_id: "label1" },
        { label_id: "label2", remove: true },
      ],
      file_id: "file1",
    },
    { kind: "drive#modifyLabelsResponse", modifiedLabels: [LABEL] },
    {
      body: {
        labelModifications: [
          {
            fieldModifications: [{ fieldId: "f1", setTextValues: ["Q1"] }],
            labelId: "label1",
          },
          { labelId: "label2", removeLabel: true },
        ],
      },
      method: "POST",
      path: "/drive/v3/files/file1/modifyLabels",
    }
  );
  assert.equal(modified.labels[0]?.id, "label1");
});

const PERMISSION_FIELDS =
  "id,type,role,emailAddress,domain,displayName,allowFileDiscovery,expirationTime,pendingOwner";
const PERMISSION = {
  displayName: "Ada Lovelace",
  emailAddress: "ada@example.com",
  id: "perm1",
  kind: "drive#permission",
  role: "writer",
  type: "user",
};
const SHAPED = {
  allow_discovery: null,
  display_name: "Ada Lovelace",
  domain: null,
  email: "ada@example.com",
  expires_at: null,
  id: "perm1",
  pending_owner: false,
  role: "writer",
  type: "user",
};

/** The same in a list, which says of each whether it is for a published view alone. */
const LISTED = { ...SHAPED, view: null };

test("permissions: list, get, share by email, change and stop sharing", async () => {
  assert.deepEqual(
    await expectCall(
      listPermissions,
      { file_id: "file1" },
      {
        kind: "drive#permissionList",
        permissions: [PERMISSION, { ...PERMISSION, view: "published" }],
      },
      {
        method: "GET",
        path: "/drive/v3/files/file1/permissions",
        query: {
          fields: `nextPageToken,permissions(${PERMISSION_FIELDS},view)`,
          supportsAllDrives: "true",
        },
      }
    ),
    {
      next_page_token: null,
      permissions: [LISTED, { ...LISTED, view: "published" }],
    }
  );
  assert.deepEqual(
    await expectCall(
      getPermission,
      { file_id: "file1", id: "perm1" },
      PERMISSION,
      {
        method: "GET",
        path: "/drive/v3/files/file1/permissions/perm1",
      }
    ),
    SHAPED
  );
  await expectCall(
    createPermission,
    {
      email: "ada@example.com",
      file_id: "file1",
      message: "For the plans",
      notify: true,
      role: "writer",
      type: "user",
    },
    PERMISSION,
    {
      body: { emailAddress: "ada@example.com", role: "writer", type: "user" },
      method: "POST",
      path: "/drive/v3/files/file1/permissions",
      query: {
        emailMessage: "For the plans",
        fields: PERMISSION_FIELDS,
        sendNotificationEmail: "true",
        supportsAllDrives: "true",
      },
    }
  );
  await expectCall(
    updatePermission,
    { file_id: "file1", id: "perm1", role: "reader" },
    { ...PERMISSION, role: "reader" },
    {
      body: { role: "reader" },
      method: "PATCH",
      path: "/drive/v3/files/file1/permissions/perm1",
    }
  );
  assert.deepEqual(
    await expectCall(
      deletePermission,
      { file_id: "file1", id: "perm1" },
      null,
      {
        method: "DELETE",
        path: "/drive/v3/files/file1/permissions/perm1",
      }
    ),
    { id: "perm1" }
  );
});

const PROPOSAL = {
  createTime: "2026-12-07T09:00:00Z",
  fileId: "file1",
  proposalId: "prop1",
  recipientEmailAddress: "grace@example.com",
  requestMessage: "May I see this?",
  requesterEmailAddress: "grace@example.com",
  rolesAndViews: [{ role: "reader" }],
};

test("access proposals: list, get, and accept with roles", async () => {
  const listed = await expectCall(
    listAccessProposals,
    { file_id: "file1" },
    { accessProposals: [PROPOSAL] },
    { method: "GET", path: "/drive/v3/files/file1/accessproposals" }
  );
  assert.deepEqual(listed.proposals[0], {
    created_at: "2026-12-07T09:00:00Z",
    file_id: "file1",
    id: "prop1",
    message: "May I see this?",
    recipient: "grace@example.com",
    requester: "grace@example.com",
    roles: [{ role: "reader", view: null }],
  });
  await expectCall(
    getAccessProposal,
    { file_id: "file1", id: "prop1" },
    PROPOSAL,
    {
      method: "GET",
      path: "/drive/v3/files/file1/accessproposals/prop1",
    }
  );
  assert.deepEqual(
    await expectCall(
      resolveAccessProposal,
      { action: "accept", file_id: "file1", id: "prop1", roles: ["reader"] },
      {},
      {
        body: { action: "ACCEPT", role: ["reader"] },
        method: "POST",
        path: "/drive/v3/files/file1/accessproposals/prop1:resolve",
      }
    ),
    { action: "accept", id: "prop1" }
  );
});

test("update colors a folder, locks it, and sets who may share and copy", async () => {
  const changed = await expectCall(
    updateFile,
    {
      editors_can_share: false,
      folder_color: "#4285F4",
      id: "folder1",
      lock_reason: "Final",
      locked: true,
      viewers_can_copy: false,
    },
    {
      ...FOLDER,
      contentRestrictions: [{ readOnly: true, reason: "Final" }],
      copyRequiresWriterPermission: true,
      folderColorRgb: "#4285F4",
      writersCanShare: false,
    },
    {
      body: {
        contentRestrictions: [{ readOnly: true, reason: "Final" }],
        copyRequiresWriterPermission: true,
        folderColorRgb: "#4285F4",
        writersCanShare: false,
      },
      method: "PATCH",
      path: "/drive/v3/files/folder1",
    }
  );
  assert.deepEqual(
    [
      changed.locked,
      changed.folder_color,
      changed.editors_can_share,
      changed.viewers_can_copy,
    ],
    [true, "#4285F4", false, false]
  );
});

test("a shortcut is created pointing at its file, and needs one", async () => {
  const made = await expectCall(
    createFile,
    { name: "Budget", target_id: "file1", type: "shortcut" },
    {
      ...FOLDER,
      mimeType: "application/vnd.google-apps.shortcut",
      shortcutDetails: { targetId: "file1" },
    },
    {
      body: {
        mimeType: "application/vnd.google-apps.shortcut",
        name: "Budget",
        shortcutDetails: { targetId: "file1" },
      },
      method: "POST",
      path: "/drive/v3/files",
    }
  );
  assert.equal(made.shortcut_to, "file1");
  const { run, sent } = withConnect(
    served,
    { body: FOLDER, status: 200 },
    { service: service.service }
  );
  const refused = await run(
    call(createFile, { name: "Budget", type: "shortcut" })
  );
  assert.equal(refused._tag, "Failure");
  assert.equal(sent.length, 0);
});

test("a list follows Drive's views: Recent, Storage, Shared with me", async () => {
  for (const [order, orderBy] of [
    ["opened", "viewedByMeTime desc"],
    ["largest", "quotaBytesUsed desc"],
    ["shared", "sharedWithMeTime desc"],
  ] as const) {
    const { run, sent } = withConnect(
      served,
      {
        body: { files: [] },
        status: 200,
      },
      { service: service.service }
    );
    // oxlint-disable-next-line no-await-in-loop -- one stand-in at a time.
    await run(call(listFiles, { order, query: "sharedWithMe" }));
    assert.equal(sent[0]?.query?.orderBy, orderBy, order);
  }
});

test("the words Drive keeps for its own paths are never ids", async () => {
  const { run, sent } = withConnect(
    served,
    { body: null, status: 204 },
    { service: service.service }
  );
  const result = await run(call(deleteFile, { id: "trash" }));
  assert.equal(result._tag, "Failure");
  assert.equal(sent.length, 0);
});

test("what the API cannot do refuses with NotOffered, naming the route, and sends nothing", async () => {
  const { run, sent } = withConnect(
    served,
    { body: {}, status: 200 },
    { service: service.service }
  );
  const result = await run(call(listActivity, { file_id: "file1" }));
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.match(result.failure.message, /driveactivity\.googleapis\.com/u);
  assert.match(result.failure.route, /second address/u);
  assert.equal(sent.length, 0);
});

test("an order is dropped when the query has a fullText term, which Drive cannot sort", async () => {
  const { run, sent } = withConnect(
    served,
    {
      body: { files: [] },
      status: 200,
    },
    { service: service.service }
  );
  await run(
    call(listFiles, { order: "largest", query: "fullText contains 'budget'" })
  );
  assert.equal(sent[0]?.query?.orderBy, undefined);
});

test("a lock reason goes only with a lock", async () => {
  const { run, sent } = withConnect(
    served,
    { body: FOLDER, status: 200 },
    { service: service.service }
  );
  const refused = await run(
    call(updateFile, { id: "folder1", lock_reason: "done", locked: false })
  );
  assert.equal(refused._tag, "Failure");
  assert.equal(sent.length, 0);
});

test("activity is of one file or of a folder, not both", async () => {
  const { run, sent } = withConnect(
    served,
    { body: {}, status: 200 },
    { service: service.service }
  );
  const result = await run(
    call(listActivity, { file_id: "file1", folder_id: "folder1" })
  );
  assert.ok(
    result._tag === "Failure" && !(result.failure instanceof NotOffered)
  );
  assert.equal(sent.length, 0);
});
