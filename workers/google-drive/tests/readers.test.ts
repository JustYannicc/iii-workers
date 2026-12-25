// Who can read a file, from what Drive's documentation says each field holds: `permissions` only
// for someone who may share the file and never in a shared drive, `permissionIds` for its readers,
// `ownedByMe` never in a shared drive.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { fileReaders } from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { served } from "./harness.ts";

const FIELDS =
  "name,driveId,ownedByMe,modifiedByMe,permissionIds,permissions(type),capabilities(canReadDrive)";

/** The fields of Drive's file this read asks for. */
interface Said {
  readonly capabilities?: { readonly canReadDrive: boolean };
  readonly driveId?: string;
  readonly modifiedByMe?: boolean;
  readonly ownedByMe?: boolean;
  readonly permissionIds?: readonly string[];
  readonly permissions?: readonly { readonly type: string }[];
}

/** What Drive says of a file's versions. */
interface Versions {
  readonly nextPageToken?: string;
  readonly refused?: number;
  readonly revisions?: readonly { readonly published?: boolean }[];
}

/** What the read answers while Drive says `answer` of the file and `versions` of its versions. */
const readersOf = async (answer: Said, versions: Versions = {}) => {
  const { run, sent } = withConnect(
    served,
    ({ path }) =>
      path.endsWith("/revisions")
        ? { body: versions, status: versions.refused ?? 200 }
        : { body: { name: "Plan", ...answer }, status: 200 },
    { service: service.service }
  );
  const result = await run(call(fileReaders, { account: "work", id: "f1" }));
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    new Map(sent.map(({ path, query }) => [path, query?.fields])),
    new Map([
      ["/drive/v3/files/f1", FIELDS],
      ["/drive/v3/files/f1/revisions", "nextPageToken,revisions(published)"],
    ])
  );
  return result.success;
};

const NOBODY_NEW = {
  anyone: false,
  drive_member: false,
  edited_by_me: false,
  name: "Plan",
  owned_by_me: false,
};

test("the account's own file, for itself alone and open to anyone with the link", async () => {
  const own = { ownedByMe: true, permissionIds: ["1"] };
  assert.deepEqual(
    await readersOf({ ...own, permissions: [{ type: "user" }] }),
    { ...NOBODY_NEW, owned_by_me: true }
  );
  const open = await readersOf({
    ...own,
    permissions: [{ type: "user" }, { type: "anyone" }],
  });
  assert.equal(open.anyone, true);
});

test("somebody else's file whose sharing the account may not read: only a yes counts", async () => {
  const theirs = { modifiedByMe: true, ownedByMe: false };
  const silent = await readersOf(theirs);
  assert.equal(silent.anyone, null);
  assert.equal(silent.edited_by_me, true);
  const some = await readersOf({ ...theirs, permissionIds: ["1", "2"] });
  assert.equal(some.anyone, null);
  const link = await readersOf({
    ...theirs,
    permissionIds: ["1", "anyoneWithLink"],
  });
  assert.equal(link.anyone, true);
});

test("a shared drive's file: its readers by id, and whether the account belongs to the drive", async () => {
  const shared = { driveId: "d1", permissionIds: ["1", "2"] };
  assert.deepEqual(
    await readersOf({ ...shared, capabilities: { canReadDrive: true } }),
    { ...NOBODY_NEW, drive_member: true }
  );
  const guest = await readersOf({
    ...shared,
    capabilities: { canReadDrive: false },
  });
  assert.equal(guest.drive_member, false);
  const open = await readersOf({ driveId: "d1", permissionIds: ["anyone"] });
  assert.equal(open.anyone, true);
  const unsaid = await readersOf({ driveId: "d1" });
  assert.equal(unsaid.anyone, null);
});

test("a file published to the web is open, whoever it is shared with; not knowing is no no", async () => {
  const own = {
    ownedByMe: true,
    permissionIds: ["1"],
    permissions: [{ type: "user" }],
  };
  const published = await readersOf(own, {
    revisions: [{ published: true }, { published: false }],
  });
  assert.equal(published.anyone, true);
  const never = await readersOf(own, { revisions: [{ published: false }] });
  assert.equal(never.anyone, false);
  const more = await readersOf(own, { nextPageToken: "2", revisions: [{}] });
  assert.equal(more.anyone, null);
  const refused = await readersOf(own, { refused: 403 });
  assert.equal(refused.anyone, null);
});
