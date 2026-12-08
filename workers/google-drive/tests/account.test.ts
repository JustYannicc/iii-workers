// Shared drives and the account as a whole: what each function asks Drive, and what it makes of
// Drive's documented answers.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  createDrive,
  deleteDrive,
  getAbout,
  getApp,
  getDrive,
  getOperation,
  hideDrive,
  listApps,
  listChanges,
  listDrives,
  startChanges,
  unhideDrive,
  updateDrive,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { expectCall, served, USER } from "./harness.ts";

const SHARED = {
  colorRgb: "#4285F4",
  createdTime: "2026-01-02T03:04:05Z",
  hidden: false,
  id: "sd1",
  kind: "drive#drive",
  name: "Team",
};

await test("shared drives: list, get, create once, update, hide, unhide, delete", async () => {
  const listed = await expectCall(
    listDrives,
    { as_admin: true, query: "name contains 'Team'" },
    { drives: [SHARED], kind: "drive#driveList" },
    {
      method: "GET",
      path: "/drive/v3/drives",
      query: {
        fields:
          "nextPageToken,drives(id,name,colorRgb,createdTime,hidden,restrictions)",
        q: "name contains 'Team'",
        useDomainAdminAccess: "true",
      },
    }
  );
  assert.deepEqual(listed.drives[0], {
    color: "#4285F4",
    created_at: "2026-01-02T03:04:05Z",
    hidden: false,
    id: "sd1",
    name: "Team",
    restrictions: {
      admin_managed: false,
      copy_requires_writer: false,
      domain_users_only: false,
      members_only: false,
      sharing_folders_requires_organizer: false,
    },
  });
  await expectCall(getDrive, { id: "sd1" }, SHARED, {
    method: "GET",
    path: "/drive/v3/drives/sd1",
  });
  await expectCall(createDrive, { name: "Team", request_id: "req-1" }, SHARED, {
    body: { name: "Team" },
    method: "POST",
    path: "/drive/v3/drives",
    query: {
      fields: "id,name,colorRgb,createdTime,hidden,restrictions",
      requestId: "req-1",
    },
  });
  await expectCall(
    updateDrive,
    { color: "#000000", id: "sd1", restrictions: { members_only: true } },
    SHARED,
    {
      body: { colorRgb: "#000000", restrictions: { driveMembersOnly: true } },
      method: "PATCH",
      path: "/drive/v3/drives/sd1",
    }
  );
  const hidden = await expectCall(
    hideDrive,
    { id: "sd1" },
    { ...SHARED, hidden: true },
    {
      method: "POST",
      path: "/drive/v3/drives/sd1/hide",
    }
  );
  assert.equal(hidden.hidden, true);
  await expectCall(unhideDrive, { id: "sd1" }, SHARED, {
    method: "POST",
    path: "/drive/v3/drives/sd1/unhide",
  });
  await expectCall(
    deleteDrive,
    { as_admin: true, id: "sd1", with_items: true },
    null,
    {
      method: "DELETE",
      path: "/drive/v3/drives/sd1",
      query: { allowItemDeletion: "true", useDomainAdminAccess: "true" },
    }
  );
});

await test("a shared drive made without a request id gets a fresh one, so the create is idempotent", async () => {
  const { run, sent } = withConnect(
    served,
    { body: SHARED, status: 200 },
    { service: service.service }
  );
  await run(call(createDrive, { name: "Team" }));
  assert.match(sent[0]?.query?.requestId ?? "", /^[0-9a-f-]{36}$/u);
});

await test("about: who, how much space, and int64s kept as text", async () => {
  assert.deepEqual(
    await expectCall(
      getAbout,
      {},
      {
        canCreateDrives: true,
        kind: "drive#about",
        maxUploadSize: "5242880000000",
        storageQuota: {
          limit: "16106127360",
          usage: "524288",
          usageInDrive: "262144",
          usageInDriveTrash: "0",
        },
        user: USER,
      },
      {
        method: "GET",
        path: "/drive/v3/about",
        query: { fields: "user,storageQuota,maxUploadSize,canCreateDrives" },
      }
    ),
    {
      can_create_drives: true,
      max_upload_size: "5242880000000",
      storage: {
        limit: "16106127360",
        usage: "524288",
        usage_in_drive: "262144",
        usage_in_trash: "0",
      },
      user: {
        email: "ada@example.com",
        name: "Ada Lovelace",
        permission_id: "0123",
      },
    }
  );
});

const APP = {
  authorized: true,
  id: "app1",
  installed: true,
  kind: "drive#app",
  name: "Diagrams",
  objectType: "diagram",
  primaryMimeTypes: ["application/vnd.jgraph.mxfile"],
  supportsCreate: true,
};

await test("apps: list by file type, and get one", async () => {
  const listed = await expectCall(
    listApps,
    { extensions: ["drawio", "xml"] },
    { defaultAppIds: ["app1"], items: [APP], kind: "drive#appList" },
    {
      method: "GET",
      path: "/drive/v3/apps",
      query: { appFilterExtensions: "drawio,xml" },
    }
  );
  assert.deepEqual(listed, {
    apps: [
      {
        authorized: true,
        id: "app1",
        installed: true,
        name: "Diagrams",
        object_type: "diagram",
        primary_mime_types: ["application/vnd.jgraph.mxfile"],
        product_url: null,
        secondary_mime_types: [],
        supports_create: true,
      },
    ],
    default_app_ids: ["app1"],
  });
  await expectCall(getApp, { id: "app1" }, APP, {
    method: "GET",
    path: "/drive/v3/apps/app1",
  });
});

await test("changes: a start token, then what changed and where to start next time", async () => {
  assert.deepEqual(
    await expectCall(
      startChanges,
      {},
      { kind: "drive#startPageToken", startPageToken: "100" },
      {
        method: "GET",
        path: "/drive/v3/changes/startPageToken",
        query: { supportsAllDrives: "true" },
      }
    ),
    { page_token: "100" }
  );
  const changed = await expectCall(
    listChanges,
    { page_token: "100" },
    {
      changes: [
        {
          changeType: "file",
          file: {
            id: "file1",
            mimeType: "text/plain",
            modifiedTime: "2026-12-08T09:00:00Z",
            name: "notes.txt",
          },
          fileId: "file1",
          kind: "drive#change",
          removed: false,
          time: "2026-12-08T09:00:01Z",
        },
        {
          changeType: "file",
          fileId: "gone1",
          removed: true,
          time: "2026-12-08T09:00:02Z",
        },
      ],
      kind: "drive#changeList",
      newStartPageToken: "102",
    },
    { method: "GET", path: "/drive/v3/changes" }
  );
  assert.equal(changed.new_start_page_token, "102");
  assert.deepEqual(changed.changes[1], {
    drive_id: null,
    file: null,
    file_id: "gone1",
    removed: true,
    time: "2026-12-08T09:00:02Z",
    type: "file",
  });
});

await test("operations: the state of a long one", async () => {
  assert.deepEqual(
    await expectCall(
      getOperation,
      { name: "op-1" },
      {
        done: true,
        error: { code: 9, message: "Failed precondition" },
        name: "op-1",
      },
      { method: "GET", path: "/drive/v3/operations/op-1" }
    ),
    {
      done: true,
      error: { code: 9, message: "Failed precondition" },
      name: "op-1",
    }
  );
});
