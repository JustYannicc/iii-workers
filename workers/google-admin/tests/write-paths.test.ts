// Where each write looks before it changes something, and where the change then goes: the exact
// requests, in order, as connect fills their paths. What a person approved by address or name is
// changed by the id Google gave for it.
import assert from "node:assert/strict";

import { wentTo } from "connect/testing";
import { test } from "vitest";

import { allowed, untyped } from "./approvals.ts";
import { googleOf } from "./cases/case.ts";
import { devices } from "./cases/devices.ts";
import { people } from "./cases/people.ts";
import { workspace } from "./cases/workspace.ts";

const D = "/admin/directory/v1";
const C = `${D}/customer/my_customer`;
const P = `${D}/customers/C01abc/chrome`;

const EXPECTED = new Map<string, readonly string[]>(
  Object.entries({
    "users::create": [`POST ${D}/users`],
    "users::update": [
      `GET ${D}/users/ada%40example.com`,
      `PATCH ${D}/users/1001`,
    ],
    "users::set-archived": [
      `GET ${D}/users/ada%40example.com`,
      `PATCH ${D}/users/1001`,
    ],
    "users::delete": [
      `GET ${D}/users/ada%40example.com`,
      `DELETE ${D}/users/1001`,
    ],
    "users::undelete": [
      `GET ${D}/users?customer=my_customer&maxResults=500&showDeleted=true`,
      `POST ${D}/users/1001/undelete`,
    ],
    "users::sign-out": [
      `GET ${D}/users/ada%40example.com`,
      `POST ${D}/users/1001/signOut`,
    ],
    "users::create-guest": [`POST ${D}/users:createGuest`],
    "users::aliases::add": [
      `GET ${D}/users/ada%40example.com`,
      `POST ${D}/users/1001/aliases`,
    ],
    "users::aliases::remove": [
      `GET ${D}/users/ada%40example.com`,
      `DELETE ${D}/users/1001/aliases/a%40example.com`,
    ],
    "users::photos::set": [
      `GET ${D}/users/ada%40example.com`,
      `PATCH ${D}/users/1001/photos/thumbnail`,
    ],
    "users::photos::delete": [
      `GET ${D}/users/ada%40example.com`,
      `DELETE ${D}/users/1001/photos/thumbnail`,
    ],
    "tokens::delete": [
      `GET ${D}/users/ada%40example.com`,
      `GET ${D}/users/1001/tokens/123.apps.googleusercontent.com`,
      `DELETE ${D}/users/1001/tokens/123.apps.googleusercontent.com`,
    ],
    "verification-codes::invalidate": [
      `GET ${D}/users/ada%40example.com`,
      `POST ${D}/users/1001/verificationCodes/invalidate`,
    ],
    "customer::update": [
      `GET ${D}/customers/my_customer`,
      `PATCH ${D}/customers/my_customer`,
    ],
    "mobile-devices::wipe": [
      `GET ${C}/devices/mobile/m1?projection=BASIC`,
      `POST ${C}/devices/mobile/m1/action`,
    ],
    "asps::delete": [
      `GET ${D}/users/ada%40example.com`,
      `GET ${D}/users/1001/asps/7`,
      `DELETE ${D}/users/1001/asps/7`,
    ],
    "groups::create": [`POST ${D}/groups`],
    "groups::update": [
      `GET ${D}/groups/sales%40example.com`,
      `PATCH ${D}/groups/g1`,
    ],
    "groups::delete": [
      `GET ${D}/groups/sales%40example.com`,
      `GET ${C}/roleassignments?includeIndirectRoleAssignments=true&userKey=g1`,
      `GET ${D}/groups?maxResults=200&userKey=sales%40example.com`,
      `DELETE ${D}/groups/g1`,
    ],
    "groups::aliases::add": [
      `GET ${D}/groups/sales%40example.com`,
      `POST ${D}/groups/g1/aliases`,
    ],
    "groups::aliases::remove": [
      `GET ${D}/groups/sales%40example.com`,
      `DELETE ${D}/groups/g1/aliases/sell%40example.com`,
    ],
    "members::add": [
      `GET ${D}/groups/sales%40example.com`,
      `GET ${D}/users/ada%40example.com`,
      `GET ${C}/roleassignments?includeIndirectRoleAssignments=true&userKey=g1`,
      `GET ${D}/groups?maxResults=200&userKey=sales%40example.com`,
      `POST ${D}/groups/g1/members`,
    ],
    "members::update": [
      `GET ${D}/groups/sales%40example.com`,
      `GET ${D}/groups/g1/members/ada%40example.com`,
      `GET ${C}/roleassignments?includeIndirectRoleAssignments=true&userKey=g1`,
      `GET ${D}/groups?maxResults=200&userKey=sales%40example.com`,
      `PUT ${D}/groups/g1/members/1001`,
    ],
    "members::remove": [
      `GET ${D}/groups/sales%40example.com`,
      `GET ${D}/groups/g1/members/ada%40example.com`,
      `GET ${C}/roleassignments?includeIndirectRoleAssignments=true&userKey=g1`,
      `GET ${D}/groups?maxResults=200&userKey=sales%40example.com`,
      `DELETE ${D}/groups/g1/members/1001`,
    ],
    "org-units::create": [`POST ${C}/orgunits`],
    "org-units::update": [
      `GET ${C}/orgunits/Sales/EMEA`,
      `PATCH ${C}/orgunits/id:03ph8a2z1`,
    ],
    "org-units::delete": [
      `GET ${C}/orgunits/Sales/EMEA`,
      `DELETE ${C}/orgunits/id:03ph8a2z1`,
    ],
    "schemas::create": [`POST ${C}/schemas`],
    "buildings::create": [
      `POST ${C}/resources/buildings?coordinatesSource=CLIENT_SPECIFIED`,
    ],
    "buildings::update": [
      `GET ${C}/resources/buildings/hq`,
      `PATCH ${C}/resources/buildings/hq`,
    ],
    "buildings::delete": [
      `GET ${C}/resources/buildings/hq`,
      `DELETE ${C}/resources/buildings/hq`,
    ],
    "calendar-resources::create": [`POST ${C}/resources/calendars`],
    "calendar-resources::update": [
      `GET ${C}/resources/calendars/r1`,
      `PATCH ${C}/resources/calendars/r1`,
    ],
    "calendar-resources::delete": [
      `GET ${C}/resources/calendars/r1`,
      `DELETE ${C}/resources/calendars/r1`,
    ],
    "features::create": [`POST ${C}/resources/features`],
    "features::rename": [`POST ${C}/resources/features/Video%20wall/rename`],
    "features::delete": [`DELETE ${C}/resources/features/Screen`],
    "chromeos::update": [
      `GET ${C}/devices/chromeos/d1?projection=BASIC`,
      `PATCH ${C}/devices/chromeos/d1?projection=BASIC`,
    ],
    "chromeos::move": [
      `GET ${C}/devices/chromeos/d1?projection=BASIC`,
      `POST ${C}/devices/chromeos/moveDevicesToOu?orgUnitPath=%2FSales`,
    ],
    "chromeos::change-status": [
      `GET ${C}/devices/chromeos/d1?projection=BASIC`,
      `GET ${C}/devices/chromeos/d2?projection=BASIC`,
      `POST ${C}/devices/chromeos:batchChangeStatus`,
    ],
    "chromeos::issue-command": [
      `GET ${C}/devices/chromeos/d1?projection=BASIC`,
      `POST ${C}/devices/chromeos/d1:issueCommand`,
    ],
    "mobile-devices::act": [
      `GET ${C}/devices/mobile/m1?projection=BASIC`,
      `POST ${C}/devices/mobile/m1/action`,
    ],
    "mobile-devices::delete": [
      `GET ${C}/devices/mobile/m1?projection=BASIC`,
      `DELETE ${C}/devices/mobile/m1`,
    ],
    "printers::create": [
      `GET ${D}/customers/my_customer`,
      `POST ${P}/printers`,
    ],
    "printers::update": [
      `GET ${D}/customers/my_customer`,
      `GET ${P}/printers/p1`,
      `PATCH ${P}/printers/p1?updateMask=description`,
    ],
    "printers::delete": [
      `GET ${D}/customers/my_customer`,
      `GET ${P}/printers/p1`,
      `DELETE ${P}/printers/p1`,
    ],
    "printers::create-many": [
      `GET ${D}/customers/my_customer`,
      `POST ${P}/printers:batchCreatePrinters`,
    ],
    "printers::delete-many": [
      `GET ${D}/customers/my_customer`,
      `GET ${P}/printers/p1`,
      `POST ${P}/printers:batchDeletePrinters`,
    ],
    "print-servers::create": [
      `GET ${D}/customers/my_customer`,
      `POST ${P}/printServers`,
    ],
    "print-servers::update": [
      `GET ${D}/customers/my_customer`,
      `GET ${P}/printServers/s1`,
      `PATCH ${P}/printServers/s1?updateMask=displayName`,
    ],
    "print-servers::delete": [
      `GET ${D}/customers/my_customer`,
      `GET ${P}/printServers/s1`,
      `DELETE ${P}/printServers/s1`,
    ],
    "print-servers::create-many": [
      `GET ${D}/customers/my_customer`,
      `POST ${P}/printServers:batchCreatePrintServers`,
    ],
    "print-servers::delete-many": [
      `GET ${D}/customers/my_customer`,
      `GET ${P}/printServers/s1`,
      `GET ${P}/printServers/s9`,
      `POST ${P}/printServers:batchDeletePrintServers`,
    ],
  })
);

const writes = [...people, ...workspace, ...devices].filter(
  ({ sent }) => sent.method !== "GET"
);

for (const each of writes) {
  test(`${each.contract.id} looks first, then changes that one thing`, async () => {
    const { sent } = await allowed(
      untyped(each.contract),
      each.input,
      googleOf(each)
    );
    assert.deepEqual(
      sent.map(wentTo),
      EXPECTED.get(each.contract.id.replace("google-admin::", ""))
    );
  });
}

test("every write that asks has its requests here", () => {
  assert.deepEqual(
    writes
      .map(({ contract }) => contract.id.replace("google-admin::", ""))
      .toSorted(),
    [...EXPECTED.keys()].toSorted()
  );
});
