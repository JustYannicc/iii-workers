// Whatever a caller gives that lands in a path stays one segment of it, and the few inputs that
// change what is sent are read the way Google expects.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  addMember,
  issueCommand,
  updateMember,
  deleteFeature,
  getOrgUnit,
  getTransfer,
  moveChromeOs,
  removeUserAlias,
} from "../src/contracts.ts";
import { served } from "../src/served.ts";
import { allowed } from "./approvals.ts";

const refused = async (
  attempt: (
    run: ReturnType<typeof withConnect>["run"]
  ) => Promise<{ _tag: string }>
) => {
  const { run, sent } = withConnect(served, { body: {}, status: 200 });
  const result = await attempt(run);
  assert.equal(result._tag, "Failure");
  assert.deepEqual(sent, []);
};

test("an org unit path with a dot segment, or not starting at the root, never reaches connect", async () => {
  for (const org_unit of ["/Sales/../x", "/..", "Sales", "/Sales//x"]) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in at a time keeps what each sent apart
    await refused(async (run) => await run(call(getOrgUnit, { org_unit })));
  }
});

test("ids of only dots never reach connect", async () => {
  await refused(
    async (run) => await run(call(deleteFeature, { feature: ".." }))
  );
  await refused(async (run) => await run(call(getTransfer, { transfer: "." })));
  await refused(
    async (run) =>
      await run(
        call(removeUserAlias, {
          alias: "..",
          name_now: null,
          user: "ada@example.com",
        })
      )
  );
});

test("a name is escaped into one segment, and a slash in it is refused", async () => {
  const { sent } = await allowed(
    deleteFeature,
    { feature: "Projector a+b?" },
    () => ({ body: null, status: 204 })
  );
  assert.equal(
    sent[0]?.path,
    "/admin/directory/v1/customer/my_customer/resources/features/Projector%20a%2Bb%3F"
  );
  await refused(
    async (run_) => await run_(call(deleteFeature, { feature: "a/b" }))
  );
});

const sales = { group: "sales@example.com", group_name_now: "Sales" };
const ada = {
  ...sales,
  member: "ada@example.com",
  member_kind: "user",
  role_now: "MEMBER",
} as const;

test("a new member is named by address, as Google requires", async () => {
  await refused(
    async (run) =>
      await run(
        call(addMember, { ...sales, member: "1002", member_kind: "user" })
      )
  );
});

test("a write without the conditions Google puts on it is refused, and nothing changes", async () => {
  const device = { device: "d1", serial_number_now: null };
  await refused(
    async (run) =>
      await run(call(issueCommand, { ...device, command: "SET_VOLUME" }))
  );
  await refused(
    async (run) =>
      await run(call(issueCommand, { ...device, command: "REBOOT", volume: 5 }))
  );
  await refused(async (run) => await run(call(updateMember, ada)));
});

test("Google takes at most 50 devices to move at once", async () => {
  const devices = Array.from({ length: 51 }, (_, index) => ({
    id: `d${index}`,
    serial_number_now: null,
  }));
  await refused(
    async (run) => await run(call(moveChromeOs, { devices, org_unit: "/" }))
  );
});
