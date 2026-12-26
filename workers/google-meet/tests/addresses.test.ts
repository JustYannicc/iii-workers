// Who joins a meeting without knocking, becomes co-host or is taken off: each address says in the line
// what is odd about it.
import assert from "node:assert/strict";

import { unmarkedAddresses } from "person-approval/testing";
import { test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { lineOf } from "./approvals.ts";

const meeting = {
  account: "work",
  meeting_code_now: "abc-mnop-xyz",
  space_id: "s1",
};
const member = { email_now: "bo@example.com", member_id: "m1", role_now: null };

test("a member is let in with what is odd about their address", async () => {
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [
        { ...meeting, email: "bo@example.com" },
        { ...meeting, email: "bo@example.com", role: "COHOST" },
      ],
      contract: contracts.createMember,
      lineOf: async (input) =>
        await lineOf(contracts.describeCreateMember, input),
    }),
    []
  );
});

test("so is one who is changed, alone or among others, and one who is taken off", async () => {
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [
        { ...meeting, members: [{ ...member, role: "COHOST" }] },
        {
          ...meeting,
          members: ["bo", "cy"].map((name) => ({
            email_now: `${name}@example.com`,
            member_id: name,
            role: "ROLE_UNSPECIFIED" as const,
            role_now: "COHOST" as const,
          })),
        },
      ],
      contract: contracts.batchUpdateMembers,
      lineOf: async (input) =>
        await lineOf(contracts.describeBatchUpdateMembers, input),
    }),
    []
  );
  assert.deepEqual(
    await unmarkedAddresses({
      calls: [{ ...meeting, ...member }],
      contract: contracts.deleteMember,
      lineOf: async (input) =>
        await lineOf(contracts.describeDeleteMember, input),
    }),
    []
  );
});

const membersAt = (host: string, many: number) =>
  Array.from({ length: many }, (_, at) => ({
    ...member,
    email_now: `person${at}@${host}`,
    member_id: `m${at}`,
    role: "ROLE_UNSPECIFIED" as const,
    role_now: "COHOST" as const,
  }));

const read = async (host: string, many: number) =>
  await lineOf(contracts.describeBatchUpdateMembers, {
    ...meeting,
    members: membersAt(host, many),
  });

test("no change is refused for a small note: that goes where everybody has no room otherwise", async () => {
  assert.match(await read("ex\u00E4mple.com", 1), / \(with \u00E4\)/u);
  assert.doesNotMatch(await read("example.com", 4), /^This will be refused/u);
  const full = await read("ex\u00E4mple.com", 4);
  assert.doesNotMatch(full, /^This will be refused|with \u00E4/u);
  assert.match(await read("ex\u0430mple.com", 4), /^This will be refused/u);
});
