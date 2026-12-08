// The Drive fake's labels, shared drives and account: about, apps, changes, operations.
import { bodyOf, error, notFound, NOW, ok, userOf } from "./fake-kit.ts";
import type { Route } from "./fake-kit.ts";
import { at, fresh, ID, one, patch, remove, stateOf } from "./fake-store.ts";
import type { Row } from "./fake-store.ts";

export const ACCOUNT: readonly Route[] = [
  // labels: one label on every file, which modify replaces
  {
    answer: () =>
      ok({
        kind: "drive#labelList",
        labels: [
          {
            fields: {
              status: { id: "status", text: ["draft"], valueType: "text" },
            },
            id: "label1",
            kind: "drive#label",
            revisionId: "1",
          },
        ],
      }),
    method: "GET",
    pattern: at(`files/${ID}/listLabels`),
  },
  {
    answer: () =>
      ok({
        kind: "drive#modifyLabelsResponse",
        modifiedLabels: [
          {
            fields: {
              status: { id: "status", text: ["final"], valueType: "text" },
            },
            id: "label1",
            kind: "drive#label",
            revisionId: "2",
          },
        ],
      }),
    method: "POST",
    pattern: at(`files/${ID}/modifyLabels`),
  },
  // shared drives
  {
    answer: (r) =>
      ok({ drives: stateOf(r.account).drives, kind: "drive#driveList" }),
    method: "GET",
    pattern: at("drives"),
  },
  {
    answer: (r, [id]) => one(stateOf(r.account).drives, id, "Shared drive"),
    method: "GET",
    pattern: at(`drives/${ID}`),
  },
  {
    answer: (r) => {
      const state = stateOf(r.account);
      const requestId = r.query?.requestId ?? "";
      if (state.drives.some((row) => row.requestId === requestId)) {
        return error(
          409,
          "A shared drive with this request id exists.",
          "duplicate"
        );
      }
      const row: Row = {
        ...bodyOf(r),
        createdTime: NOW,
        hidden: false,
        id: fresh(state, "0Adrive"),
        kind: "drive#drive",
        requestId,
      };
      state.drives.push(row);
      return ok(row);
    },
    method: "POST",
    pattern: at("drives"),
  },
  {
    answer: (r, [id]) =>
      patch(stateOf(r.account).drives, id, "Shared drive", bodyOf(r)),
    method: "PATCH",
    pattern: at(`drives/${ID}`),
  },
  {
    answer: (r, [id]) =>
      patch(stateOf(r.account).drives, id, "Shared drive", { hidden: true }),
    method: "POST",
    pattern: at(`drives/${ID}/hide`),
  },
  {
    answer: (r, [id]) =>
      patch(stateOf(r.account).drives, id, "Shared drive", { hidden: false }),
    method: "POST",
    pattern: at(`drives/${ID}/unhide`),
  },
  {
    answer: (r, [id]) => remove(stateOf(r.account).drives, id, "Shared drive"),
    method: "DELETE",
    pattern: at(`drives/${ID}`),
  },
  // the account
  {
    answer: (r) =>
      ok({
        canCreateDrives: true,
        kind: "drive#about",
        maxUploadSize: "5242880000000",
        storageQuota: {
          limit: "16106127360",
          usage: "524288",
          usageInDrive: "262144",
          usageInDriveTrash: "0",
        },
        user: userOf(r.account),
      }),
    method: "GET",
    pattern: at("about"),
  },
  {
    answer: () =>
      ok({
        defaultAppIds: ["app1"],
        items: [
          {
            authorized: true,
            id: "app1",
            installed: true,
            kind: "drive#app",
            name: "Diagrams",
            objectType: "diagram",
            primaryMimeTypes: ["application/vnd.jgraph.mxfile"],
            supportsCreate: true,
          },
        ],
        kind: "drive#appList",
      }),
    method: "GET",
    pattern: at("apps"),
  },
  {
    answer: (_r, [id]) =>
      id === "app1"
        ? ok({ authorized: true, id, installed: true, name: "Diagrams" })
        : notFound("App"),
    method: "GET",
    pattern: at(`apps/${ID}`),
  },
  {
    answer: () => ok({ kind: "drive#startPageToken", startPageToken: "100" }),
    method: "GET",
    pattern: at("changes/startPageToken"),
  },
  {
    answer: (r) =>
      ok({
        changes:
          r.query?.pageToken === "100"
            ? [
                {
                  changeType: "file",
                  fileId: "1PersonalNotesText000000",
                  kind: "drive#change",
                  removed: true,
                  time: NOW,
                },
              ]
            : [],
        kind: "drive#changeList",
        newStartPageToken: "101",
      }),
    method: "GET",
    pattern: at("changes"),
  },
  {
    answer: (_r, [name]) => ok({ done: true, name }),
    method: "GET",
    pattern: at(`operations/${ID}`),
  },
];
