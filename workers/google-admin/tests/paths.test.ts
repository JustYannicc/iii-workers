// Whatever a caller gives that lands in a path stays one segment of it, and the few inputs that
// change what is sent are read the way Google expects.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  addMember,
  changeChromeOsStatus,
  createRoleAssignment,
  issueCommand,
  updateMember,
  deleteFeature,
  getOrgUnit,
  getTransfer,
  moveChromeOs,
  removeUserAlias,
} from "../src/contracts.ts";
import { served } from "../src/served.ts";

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

await test("an org unit path with a dot segment, or not starting at the root, never reaches connect", async () => {
  for (const org_unit of ["/Sales/../x", "/..", "Sales", "/Sales//x"]) {
    // oxlint-disable-next-line no-await-in-loop -- one stand-in at a time keeps what each sent apart
    await refused(async (run) => await run(call(getOrgUnit, { org_unit })));
  }
});

await test("ids of only dots never reach connect", async () => {
  await refused(
    async (run) => await run(call(deleteFeature, { feature: ".." }))
  );
  await refused(async (run) => await run(call(getTransfer, { transfer: "." })));
  await refused(
    async (run) =>
      await run(call(removeUserAlias, { alias: "..", user: "1001" }))
  );
});

await test("a name is escaped into one segment, and a slash in it is refused", async () => {
  const { run, sent } = withConnect(served, { body: null, status: 204 });
  await run(call(deleteFeature, { feature: "Projector a+b?" }));
  assert.equal(
    sent[0]?.path,
    "/admin/directory/v1/customer/my_customer/resources/features/Projector%20a%2Bb%3F"
  );
  await refused(
    async (run_) => await run_(call(deleteFeature, { feature: "a/b" }))
  );
});

await test("a new member is named by address, as Google requires", async () => {
  await refused(
    async (run) => await run(call(addMember, { group: "g1", member: "1002" }))
  );
});

await test("changing only how a member gets mail keeps their role, by a full update", async () => {
  const { run, sent } = withConnect(served, {
    body: {
      delivery_settings: "ALL_MAIL",
      id: "1002",
      role: "MANAGER",
      type: "USER",
    },
    status: 200,
  });
  await run(
    call(updateMember, {
      delivery_settings: "NONE",
      group: "g1",
      member: "1002",
    })
  );
  assert.deepEqual(
    sent.map((each) => each.method),
    ["GET", "PUT"]
  );
  assert.deepEqual(sent[1]?.body, {
    delivery_settings: "NONE",
    role: "MANAGER",
  });
});

await test("conditions Google puts on a write are checked before anyone approves it", async () => {
  await refused(
    async (run) =>
      await run(
        call(changeChromeOsStatus, { action: "DEPROVISION", devices: ["d1"] })
      )
  );
  await refused(
    async (run) =>
      await run(
        call(createRoleAssignment, {
          assigned_to: "1001",
          role: "9170",
          scope: "ORG_UNIT",
        })
      )
  );
  await refused(
    async (run) =>
      await run(call(issueCommand, { command: "SET_VOLUME", device: "d1" }))
  );
  await refused(
    async (run) =>
      await run(call(updateMember, { group: "g1", member: "1002" }))
  );
});

await test("Google takes at most 50 devices to move at once", async () => {
  const devices = Array.from({ length: 51 }, (_, index) => `d${index}`);
  await refused(
    async (run) => await run(call(moveChromeOs, { devices, org_unit: "/" }))
  );
});
