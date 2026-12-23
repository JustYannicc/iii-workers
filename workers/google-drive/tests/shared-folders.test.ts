// What goes into a folder goes to everyone the folder is shared with, so uploading and copying take
// only a folder that is not shared, and look before they do anything.
import assert from "node:assert/strict";

import { refusedWith, withConnect } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { copyFile, uploadFile } from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { served } from "./harness.ts";

const MADE = {
  id: "new1",
  mimeType: "image/png",
  modifiedTime: "2026-12-08T09:00:00.000Z",
  name: "plant.png",
};

const FOLDER = "application/vnd.google-apps.folder";
/** What Drive says of each folder, asked with fields=driveId,mimeType,shared. */
interface Said {
  readonly driveId?: string;
  readonly mimeType: string;
  readonly shared?: boolean;
}
const folder = (rest: Omit<Said, "mimeType">): Said => ({
  mimeType: FOLDER,
  ...rest,
});
const FOLDERS = new Map<string, Said>([
  ["mine", folder({ shared: false })],
  ["root", folder({ shared: false })],
  ["shared-drive", folder({ driveId: "sd1", shared: false })],
  ["shared-with", folder({ shared: true })],
  ["silent", folder({})],
  [
    "a-shortcut",
    { mimeType: "application/vnd.google-apps.shortcut", shared: false },
  ],
]);

/** Drive with those folders, and what it says of `file1`, asked with fields=mimeType,parents. */
const drive = (
  file1: {
    readonly mimeType?: string;
    readonly parents?: readonly string[];
  } = {},
  caller = "test"
) =>
  withConnect(
    served,
    (sent: Sent): Answer => {
      if (sent.method !== "GET") {
        return { body: MADE, status: 200 };
      }
      const id = sent.path.split("/").at(-1) ?? "";
      return {
        body:
          id === "file1"
            ? { mimeType: "image/png", ...file1 }
            : FOLDERS.get(id),
        status: 200,
      };
    },
    { caller: { worker: caller }, service: service.service }
  );

const upload = { base64: "aGk=", content_type: "text/plain", name: "hi.txt" };
/** The status a call was refused with; undefined when it was not refused. */
const statusOf = (
  result:
    | { readonly _tag: "Success" }
    | { readonly _tag: "Failure"; readonly failure: { readonly _tag: string } }
) =>
  result._tag === "Failure" ? refusedWith(result.failure)?.status : undefined;
const writes = (sent: readonly Sent[]) =>
  sent.filter(({ method }) => method !== "GET").length;

test.each(["shared-with", "shared-drive", "silent"])(
  "nothing is uploaded or copied to a folder that is %s",
  async (parent_id) => {
    const { run, sent } = drive();
    const refused = [
      await run(call(uploadFile, { ...upload, parent_id })),
      await run(call(copyFile, { id: "file1", parent_id })),
    ];
    assert.deepEqual(refused.map(statusOf), [403, 403]);
    assert.equal(writes(sent), 0);
  }
);

test.each(["mine", "root"])(
  "a folder of the person's own takes an upload and a copy: %s",
  async (parent_id) => {
    const { run, sent } = drive();
    const done = [
      await run(call(uploadFile, { ...upload, parent_id })),
      await run(call(copyFile, { id: "file1", parent_id })),
    ];
    assert.deepEqual(
      done.map(({ _tag }) => _tag),
      ["Success", "Success"]
    );
    assert.equal(writes(sent), 2);
  }
);

test("a copy without a folder goes next to the original, so that folder is looked at", async () => {
  const shared = drive({ parents: ["shared-with"] });
  const refused = await shared.run(call(copyFile, { id: "file1" }));
  assert.equal(statusOf(refused), 403);
  assert.equal(writes(shared.sent), 0);
  // A file shared with the person names no folder: Drive puts its copy in My Drive.
  for (const file1 of [{ parents: ["mine"] }, {}]) {
    const own = drive(file1);
    // oxlint-disable-next-line no-await-in-loop -- each has its own Drive
    const result = await own.run(call(copyFile, { id: "file1" }));
    assert.equal(result._tag, "Success");
    assert.equal(writes(own.sent), 1);
  }
});

test("a shortcut is no folder, whatever Drive says of its sharing", async () => {
  const { run, sent } = drive();
  const refused = await run(
    call(uploadFile, { ...upload, parent_id: "a-shortcut" })
  );
  assert.equal(statusOf(refused), 400);
  assert.equal(writes(sent), 0);
});

test("a new file is the person's alone, whatever their organisation's default, and lands where was looked", async () => {
  const { run, sent } = drive();
  await run(call(uploadFile, upload));
  // file1 names no folder the account can see.
  await run(call(copyFile, { id: "file1" }));
  const made = sent.filter(({ method }) => method === "POST");
  assert.deepEqual(
    made.map(({ query }) => query?.ignoreDefaultVisibility),
    ["true", "true"]
  );
  assert.deepEqual(made[1]?.body, { parents: ["root"] });
  // A new version keeps the visibility its file has.
  await run(call(uploadFile, { ...upload, replace_id: "file1" }));
  const version = sent.at(-1);
  assert.equal(version?.method, "PATCH");
  assert.equal(version?.query?.ignoreDefaultVisibility, undefined);
});

test("a Google Form is copied for google-forms alone, which a deployment decides on for forms", async () => {
  const form = { mimeType: "application/vnd.google-apps.form" };
  const agent = drive(form, "harness");
  const refused = await agent.run(call(copyFile, { id: "file1" }));
  assert.equal(statusOf(refused), 403);
  assert.equal(writes(agent.sent), 0);
  const forms = drive(form, "google-forms");
  const copied = await forms.run(call(copyFile, { id: "file1" }));
  assert.equal(copied._tag, "Success");
});
