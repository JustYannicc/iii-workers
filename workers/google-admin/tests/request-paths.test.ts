// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in. The writes are in write-paths.test.ts.
import assert from "node:assert/strict";

import { wentTo, withConnect } from "connect/testing";
import type { Sent } from "connect/testing";
import { Predicate } from "effect";
import type { Effect } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { test } from "vitest";

import * as admin from "../src/contracts.ts";
import { served } from "../src/served.ts";
import { service } from "../src/service.ts";
import { allowed } from "./approvals.ts";

const D = "/admin/directory/v1";
const C = `${D}/customer/my_customer`;
const R = "/admin/reports/v1";
const T = "/admin/datatransfer/v1";
// Google's customer id, odd on purpose: it lands in the printing paths as one escaped segment.
const P = `${D}/customers/C01%2Ba%2Fb/chrome`;

// A user or group named by an address with + and @ (Key allows no space or slash).
const EMAIL = "a.b+c@example.com";
const EMAIL_AT = "a.b%2Bc%40example.com";
// Any other id Google names (Segment): a space, + and @, never a slash.
const ODD = "Q3 plan+draft@x";
const ODD_AT = "Q3%20plan%2Bdraft%40x";

// The printing functions read the customer's id first.
const answer = (sent: Sent) =>
  sent.path === `${D}/customers/my_customer`
    ? { body: { id: "C01+a/b" }, status: 200 }
    : {
        body: {
          delivery_settings: "ALL_MAIL",
          id: "1002",
          role: "MANAGER",
          type: "USER",
        },
        status: 200,
      };
const CUSTOMER = "GET /admin/directory/v1/customers/my_customer";

type Case = readonly [
  name: string,
  effect: Effect.Effect<unknown, unknown, IIIWorker>,
  expected: readonly string[],
];

const cases: readonly Case[] = [
  // Users
  [
    "getting a user",
    call(admin.getUser, { user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}`],
  ],
  [
    "listing a user's aliases",
    call(admin.listUserAliases, { user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/aliases`],
  ],
  [
    "listing a group's aliases",
    call(admin.listGroupAliases, { group: EMAIL }),
    [`GET ${D}/groups/${EMAIL_AT}/aliases`],
  ],
  [
    "getting a photo",
    call(admin.getPhoto, { user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/photos/thumbnail`],
  ],
  [
    "getting a group",
    call(admin.getGroup, { group: EMAIL }),
    [`GET ${D}/groups/${EMAIL_AT}`],
  ],
  [
    "listing members",
    call(admin.listMembers, { group: EMAIL }),
    [`GET ${D}/groups/${EMAIL_AT}/members?maxResults=100`],
  ],
  [
    "getting a member",
    call(admin.getMember, { group: EMAIL, member: "o'neil+1@example.com" }),
    [`GET ${D}/groups/${EMAIL_AT}/members/o'neil%2B1%40example.com`],
  ],
  [
    "asking whether someone is a member",
    call(admin.hasMember, { group: EMAIL, member: "o'neil+1@example.com" }),
    [`GET ${D}/groups/${EMAIL_AT}/hasMember/o'neil%2B1%40example.com`],
  ],
  [
    "getting an org unit by path",
    call(admin.getOrgUnit, { org_unit: "/Q3 plan+x@y/EMEA draft" }),
    [`GET ${C}/orgunits/Q3%20plan%2Bx%40y/EMEA%20draft`],
  ],
  [
    "getting an org unit by id",
    call(admin.getOrgUnit, { org_unit: "id:03ph8a2z1" }),
    [`GET ${C}/orgunits/id:03ph8a2z1`],
  ],
  [
    "getting a domain",
    call(admin.getDomain, { domain: "ex-ample.co.uk" }),
    [`GET ${C}/domains/ex-ample.co.uk`],
  ],
  [
    "getting a domain alias",
    call(admin.getDomainAlias, { alias: "ex-ample.net" }),
    [`GET ${C}/domainaliases/ex-ample.net`],
  ],
  [
    "getting a role",
    call(admin.getRole, { role: ODD }),
    [`GET ${C}/roles/${ODD_AT}`],
  ],
  [
    "getting a role assignment",
    call(admin.getRoleAssignment, { role_assignment: ODD }),
    [`GET ${C}/roleassignments/${ODD_AT}`],
  ],
  [
    "getting a schema",
    call(admin.getSchema, { schema: ODD }),
    [`GET ${C}/schemas/${ODD_AT}`],
  ],
  [
    "listing tokens",
    call(admin.listTokens, { user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/tokens`],
  ],
  [
    "getting a token",
    call(admin.getToken, { client_id: ODD, user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/tokens/${ODD_AT}`],
  ],
  [
    "listing app passwords",
    call(admin.listAsps, { user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/asps`],
  ],
  [
    "getting an app password",
    call(admin.getAsp, { code_id: 7, user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/asps/7`],
  ],
  [
    "listing verification codes",
    call(admin.listVerificationCodes, { user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/verificationCodes`],
  ],
  [
    "getting a ChromeOS device",
    call(admin.getChromeOs, { device: ODD }),
    [`GET ${C}/devices/chromeos/${ODD_AT}?projection=BASIC`],
  ],
  [
    "getting a command",
    call(admin.getCommand, { command_id: "90 01+x", device: ODD }),
    [`GET ${C}/devices/chromeos/${ODD_AT}/commands/90%2001%2Bx`],
  ],
  [
    "getting a mobile device",
    call(admin.getMobile, { device: ODD }),
    [`GET ${C}/devices/mobile/${ODD_AT}?projection=BASIC`],
  ],
  [
    "listing printers",
    call(admin.listPrinters, {}),
    [CUSTOMER, `GET ${P}/printers`],
  ],
  [
    "getting a printer",
    call(admin.getPrinter, { printer: ODD }),
    [CUSTOMER, `GET ${P}/printers/${ODD_AT}`],
  ],
  [
    "listing printer models",
    call(admin.listPrinterModels, {}),
    [CUSTOMER, `GET ${P}/printers:listPrinterModels`],
  ],
  [
    "listing print servers",
    call(admin.listPrintServers, {}),
    [CUSTOMER, `GET ${P}/printServers`],
  ],
  [
    "getting a print server",
    call(admin.getPrintServer, { print_server: ODD }),
    [CUSTOMER, `GET ${P}/printServers/${ODD_AT}`],
  ],
  [
    "getting a building",
    call(admin.getBuilding, { building: ODD }),
    [`GET ${C}/resources/buildings/${ODD_AT}`],
  ],
  [
    "getting a calendar resource",
    call(admin.getCalendarResource, { resource: ODD }),
    [`GET ${C}/resources/calendars/${ODD_AT}`],
  ],
  [
    "getting a feature",
    call(admin.getFeature, { feature: ODD }),
    [`GET ${C}/resources/features/${ODD_AT}`],
  ],
  [
    "reading every user's activity",
    call(admin.listActivities, { application: "admin" }),
    [`GET ${R}/activity/users/all/applications/admin`],
  ],
  [
    "reading one user's activity",
    call(admin.listActivities, { application: "user_accounts", user: EMAIL }),
    [`GET ${R}/activity/users/${EMAIL_AT}/applications/user_accounts`],
  ],
  [
    "getting a transfer application",
    call(admin.getApplication, { application: ODD }),
    [`GET ${T}/applications/${ODD_AT}`],
  ],
  [
    "getting a transfer",
    call(admin.getTransfer, { transfer: ODD }),
    [`GET ${T}/transfers/${ODD_AT}`],
  ],
];

for (const [name, effect, expected] of cases) {
  test(`${name} sends ${expected.join(", ")}`, async () => {
    const { run, sent } = withConnect(served, answer);
    await run(effect);
    assert.deepEqual(sent.map(wentTo), expected);
  });
}

const NEW_USER = {
  name: { familyName: "Lovelace", givenName: "Ada" },
  primaryEmail: EMAIL,
};
const asDescribed = { service: service.service };

test("a user's password is the one the person gave connect, named only where connect declares it", async () => {
  const { failure, sent } = await allowed(
    admin.createUser,
    { user: NEW_USER },
    () => ({ body: { id: "u1", primaryEmail: EMAIL }, status: 200 }),
    asDescribed
  );
  assert.equal(failure, undefined);
  assert.deepEqual(
    sent.map((each) =>
      Predicate.hasProperty(each.body, "password") ? each.body.password : null
    ),
    [{ $input: "user-password" }]
  );
});

test("a marker a caller hides in customSchemas is refused unsent, whatever else the body holds", async () => {
  const smuggled = {
    customSchemas: { notes: { kept: { $input: "user-password" } } },
  };
  const { failure } = await allowed(
    admin.createUser,
    { user: { ...smuggled, ...NEW_USER } },
    () => ({ body: { id: "u1", primaryEmail: EMAIL }, status: 200 }),
    asDescribed
  );
  assert.match(
    failure?.message ?? "",
    /was not sent: Google Admin: the input goes only at the places its description names in the body of a request to that path, not where it stands/u
  );
});
