// Whom a file is shared with, taken from or handed to: each address says in the line what is odd about it.
import assert from "node:assert/strict";

import type { FunctionSpec } from "iii-effect/contract";
import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { linesOf, PDF } from "./approvals.ts";

const BO = "bo@example.com";
const CY = "cy@example.com";
const AT = "2026-12-24T17:00:00Z";
const file = { file_id: "file1", file_name: "report.pdf", mime_type: PDF };
const onPermission = { ...file, id: "p1", role_now: "reader", whom: BO };
const onApproval = { ...file, id: "a1", started_by: BO };

const lineOf = async <I>(
  describe: Parameters<typeof linesOf<I>>[0],
  input: I
) => {
  const [line = ""] = await linesOf(describe, [input]);
  return line;
};
const marks = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Parameters<typeof linesOf<I>>[0],
  calls: readonly NoInfer<I>[],
  hosts: readonly string[] = []
) => ({
  id: contract.id,
  problems: async () =>
    await unmarkedAddresses<I, O, E>({
      calls,
      contract,
      hosts,
      lineOf: async (input) => await lineOf(describe, input),
    }),
});

test.each([
  marks(
    contracts.createPermission,
    contracts.describeCreatePermission,
    [
      { ...file, email: BO, role: "writer", type: "user" },
      {
        ...file,
        email: BO,
        message: "Have a look",
        role: "reader",
        type: "group",
      },
      {
        ...file,
        email: CY,
        owner_now: BO,
        role: "owner",
        transfer_ownership: true,
        type: "user",
      },
      {
        ...file,
        allow_discovery: false,
        domain: "example.com",
        role: "reader",
        type: "domain",
      },
    ],
    ["domain"]
  ),
  marks(
    contracts.updatePermission,
    contracts.describeUpdatePermission,
    [
      { ...onPermission, expires_now: null, role: "writer" },
      {
        ...onPermission,
        expires_now: null,
        role: "writer",
        whom: "example.com",
      },
    ],
    ["whom"]
  ),
  marks(contracts.deletePermission, contracts.describeDeletePermission, [
    onPermission,
  ]),
  marks(
    contracts.resolveAccessProposal,
    contracts.describeResolveAccessProposal,
    [
      {
        ...file,
        action: "accept",
        id: "r1",
        notify: true,
        recipient: BO,
        requester: CY,
        roles: ["reader"],
      },
    ]
  ),
  marks(contracts.startApproval, contracts.describeStartApproval, [
    {
      ...file,
      due_at: AT,
      lock_file: true,
      on_change: "reset",
      reviewers: [BO, CY],
    },
  ]),
  marks(contracts.reassignApproval, contracts.describeReassignApproval, [
    { ...onApproval, add: [CY], replace: [{ from: BO, to: CY }] },
  ]),
  marks(contracts.updateAnyFile, contracts.describeUpdateAnyFile, [
    {
      ...file,
      from_folder: "Plans",
      owner_now: BO,
      to_drive: "Team",
      to_folder: { id: "f2", name: "Shared" },
    },
  ]),
])("$id says it of every address", async ({ problems }) => {
  assert.deepEqual(await problems(), []);
});

// check-public: allow-next-line example.com with an umlaut, nobody's address
const XN = "ada@xn--exmple-cua.com";
const inFolder = (length: number) => ({
  file_id: "file1",
  file_name: "r".repeat(length),
  mime_type: "application/vnd.google-apps.folder",
});

const ending = (length: number) => ({
  ...inFolder(length),
  id: "p1",
  role_now: "reader",
  whom: XN,
});
const sharing = (email: string) => ({
  ...inFolder(170),
  email,
  role: "writer" as const,
  type: "user" as const,
});

test("sharing can end where the same address in its letters has room", async () => {
  assert.match(
    await lineOf(contracts.describeDeletePermission, ending(70)),
    / with "ada@ex\u00E4mple\.com" \(with \u00E4\), who may read now/u
  );
  assert.match(
    await lineOf(contracts.describeDeletePermission, ending(140)),
    /^This will be refused: it names too much to show whole here: the person does it in Drive, under Share$/u
  );
});

test("a share or a change that has no room says what to do instead", async () => {
  assert.match(
    await lineOf(contracts.describeCreatePermission, sharing(XN)),
    /^This will be refused: it names too much to show whole here: the person does it in Drive, under Share$/u
  );
  assert.match(
    await lineOf(contracts.describeUpdatePermission, {
      ...ending(170),
      expires_now: null,
      role: "writer",
    }),
    /^This will be refused: it names too much to show whole here: the person does it in Drive, under Share$/u
  );
});

// check-public: allow-next-line example.com with an umlaut, nobody's address
const ODD_ONE = "bo@xn--exmple-cua.com";
const content = `+${ODD_ONE} have a look`;
const changed = { content, content_now: "Fine", id: "c1" };
test.each([
  {
    line: async () =>
      await lineOf(contracts.describeCreateComment, { ...file, content }),
    what: "a comment",
  },
  {
    line: async () =>
      await lineOf(contracts.describeUpdateComment, {
        ...file,
        ...changed,
      }),
    what: "a changed comment",
  },
  {
    line: async () =>
      await lineOf(contracts.describeUpdateReply, {
        ...file,
        ...changed,
        comment_id: "c0",
      }),
    what: "a changed reply",
  },
  {
    line: async () =>
      await lineOf(contracts.describeCreateReply, {
        ...file,
        comment_by: "Ada",
        comment_id: "c0",
        comment_text: "Fine",
        content,
      }),
    what: "a reply",
  },
])("whom $what names is said with what is odd about it", async ({ line }) => {
  assert.match(
    await line(),
    /, naming "\+bo@xn--exmple-cua\.com" \(READS AS "ex\u00E4mple\.com", with \u00E4\)/u
  );
});

const askedBy = async (started_by: string) =>
  await lineOf(contracts.describeApproveApproval, {
    ...onApproval,
    started_by,
  });

test("who asked is an address only where Drive gives one: a name has any letters", async () => {
  assert.match(
    await askedBy("bo@ex\u00E4mple.com"),
    /"bo@ex\u00E4mple\.com" \(with \u00E4\)/u
  );
  assert.match(await askedBy("Bo M\u00FCller"), /"Bo M\u00FCller" for/u);
});

test("a person in a label's field is said with what is odd about their address, put in or gone", async () => {
  const labelled = {
    ...file,
    changes: [
      {
        fields: [{ field_id: "f1", goes: [CY], users: [BO] }],
        label_id: "l1",
      },
      { goes: [CY], label_id: "l2", remove: true },
    ],
  };
  const { problems } = marks(
    contracts.modifyLabels,
    contracts.describeModifyLabels,
    [labelled]
  );
  assert.deepEqual(await problems(), []);
  // What a field says is no address for a sign in it.
  assert.match(
    await lineOf(contracts.describeModifyLabels, {
      ...file,
      changes: [{ goes: ["Late @ home"], label_id: "l2", remove: true }],
    }),
    /and with it "Late @ home"\. /u
  );
  // Nor is a text put in, whatever it looks like.
  assert.match(
    await lineOf(contracts.describeModifyLabels, {
      ...file,
      changes: [
        {
          fields: [{ field_id: "f1", goes: [], texts: ["Q1@2027"] }],
          label_id: "l1",
        },
      ],
    }),
    /becomes the text "Q1@2027"\. /u
  );
});
