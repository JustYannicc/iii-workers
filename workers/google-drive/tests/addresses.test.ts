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
