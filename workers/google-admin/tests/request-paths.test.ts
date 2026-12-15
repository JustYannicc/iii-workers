// Where each function whose path is a template sends its request, as connect fills the template:
// the exact method, path and query, through connect's stand-in.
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

// The printing functions read the customer's id first; updating a member reads the member first.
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
    "updating a user",
    call(admin.updateUser, { changes: { suspended: true }, user: EMAIL }),
    [`PATCH ${D}/users/${EMAIL_AT}`],
  ],
  [
    "deleting a user",
    call(admin.deleteUser, { user: EMAIL }),
    [`DELETE ${D}/users/${EMAIL_AT}`],
  ],
  [
    "undeleting a user",
    call(admin.undeleteUser, { org_unit: "/Sales", user: EMAIL }),
    [`POST ${D}/users/${EMAIL_AT}/undelete`],
  ],
  [
    "making a user an admin",
    call(admin.makeAdmin, { admin: true, user: EMAIL }),
    [`POST ${D}/users/${EMAIL_AT}/makeAdmin`],
  ],
  [
    "signing a user out",
    call(admin.signOut, { user: EMAIL }),
    [`POST ${D}/users/${EMAIL_AT}/signOut`],
  ],
  // Aliases
  [
    "listing a user's aliases",
    call(admin.listUserAliases, { user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/aliases`],
  ],
  [
    "adding a user alias",
    call(admin.addUserAlias, { alias: "x+y@example.com", user: EMAIL }),
    [`POST ${D}/users/${EMAIL_AT}/aliases`],
  ],
  [
    "removing a user alias",
    call(admin.removeUserAlias, { alias: "x+y@example.com", user: EMAIL }),
    [`DELETE ${D}/users/${EMAIL_AT}/aliases/x%2By%40example.com`],
  ],
  [
    "listing a group's aliases",
    call(admin.listGroupAliases, { group: EMAIL }),
    [`GET ${D}/groups/${EMAIL_AT}/aliases`],
  ],
  [
    "adding a group alias",
    call(admin.addGroupAlias, { alias: "x+y@example.com", group: EMAIL }),
    [`POST ${D}/groups/${EMAIL_AT}/aliases`],
  ],
  [
    "removing a group alias",
    call(admin.removeGroupAlias, { alias: "x+y@example.com", group: EMAIL }),
    [`DELETE ${D}/groups/${EMAIL_AT}/aliases/x%2By%40example.com`],
  ],
  // Photos
  [
    "getting a photo",
    call(admin.getPhoto, { user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/photos/thumbnail`],
  ],
  [
    "setting a photo",
    call(admin.setPhoto, { data: "/9j/4A==", user: EMAIL }),
    [`PATCH ${D}/users/${EMAIL_AT}/photos/thumbnail`],
  ],
  [
    "deleting a photo",
    call(admin.deletePhoto, { user: EMAIL }),
    [`DELETE ${D}/users/${EMAIL_AT}/photos/thumbnail`],
  ],
  // Groups and members
  [
    "getting a group",
    call(admin.getGroup, { group: EMAIL }),
    [`GET ${D}/groups/${EMAIL_AT}`],
  ],
  [
    "updating a group",
    call(admin.updateGroup, { description: "Sellers", group: EMAIL }),
    [`PATCH ${D}/groups/${EMAIL_AT}`],
  ],
  [
    "deleting a group",
    call(admin.deleteGroup, { group: EMAIL }),
    [`DELETE ${D}/groups/${EMAIL_AT}`],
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
    "adding a member",
    call(admin.addMember, { group: EMAIL, member: "o'neil+1@example.com" }),
    [`POST ${D}/groups/${EMAIL_AT}/members`],
  ],
  [
    "updating a member reads it, then writes it back to the same place",
    call(admin.updateMember, {
      delivery_settings: "NONE",
      group: EMAIL,
      member: "o'neil+1@example.com",
    }),
    [
      `GET ${D}/groups/${EMAIL_AT}/members/o'neil%2B1%40example.com`,
      `PUT ${D}/groups/${EMAIL_AT}/members/o'neil%2B1%40example.com`,
    ],
  ],
  [
    "removing a member",
    call(admin.removeMember, { group: EMAIL, member: "o'neil+1@example.com" }),
    [`DELETE ${D}/groups/${EMAIL_AT}/members/o'neil%2B1%40example.com`],
  ],
  // Org units: a path keeps its slashes, each segment escaped; an id goes after id:.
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
    "updating an org unit",
    call(admin.updateOrgUnit, {
      description: "Europe",
      org_unit: "/Sales/EMEA",
    }),
    [`PATCH ${C}/orgunits/Sales/EMEA`],
  ],
  [
    "deleting an org unit by id",
    call(admin.deleteOrgUnit, { org_unit: "id:03ph8a2z1" }),
    [`DELETE ${C}/orgunits/id:03ph8a2z1`],
  ],
  // Domains (letters, digits, dots and dashes only)
  [
    "getting a domain",
    call(admin.getDomain, { domain: "ex-ample.co.uk" }),
    [`GET ${C}/domains/ex-ample.co.uk`],
  ],
  [
    "deleting a domain",
    call(admin.deleteDomain, { domain: "ex-ample.co.uk" }),
    [`DELETE ${C}/domains/ex-ample.co.uk`],
  ],
  [
    "getting a domain alias",
    call(admin.getDomainAlias, { alias: "ex-ample.net" }),
    [`GET ${C}/domainaliases/ex-ample.net`],
  ],
  [
    "deleting a domain alias",
    call(admin.deleteDomainAlias, { alias: "ex-ample.net" }),
    [`DELETE ${C}/domainaliases/ex-ample.net`],
  ],
  // Roles, assignments, schemas
  [
    "getting a role",
    call(admin.getRole, { role: ODD }),
    [`GET ${C}/roles/${ODD_AT}`],
  ],
  [
    "updating a role",
    call(admin.updateRole, { description: "First line", role: ODD }),
    [`PATCH ${C}/roles/${ODD_AT}`],
  ],
  [
    "deleting a role",
    call(admin.deleteRole, { role: ODD }),
    [`DELETE ${C}/roles/${ODD_AT}`],
  ],
  [
    "getting a role assignment",
    call(admin.getRoleAssignment, { role_assignment: ODD }),
    [`GET ${C}/roleassignments/${ODD_AT}`],
  ],
  [
    "deleting a role assignment",
    call(admin.deleteRoleAssignment, { role_assignment: ODD }),
    [`DELETE ${C}/roleassignments/${ODD_AT}`],
  ],
  [
    "getting a schema",
    call(admin.getSchema, { schema: ODD }),
    [`GET ${C}/schemas/${ODD_AT}`],
  ],
  [
    "updating a schema",
    call(admin.updateSchema, { display_name: "Staff", schema: ODD }),
    [`PATCH ${C}/schemas/${ODD_AT}`],
  ],
  [
    "deleting a schema",
    call(admin.deleteSchema, { schema: ODD }),
    [`DELETE ${C}/schemas/${ODD_AT}`],
  ],
  // Sign-in security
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
    "deleting a token",
    call(admin.deleteToken, { client_id: ODD, user: EMAIL }),
    [`DELETE ${D}/users/${EMAIL_AT}/tokens/${ODD_AT}`],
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
    "deleting an app password",
    call(admin.deleteAsp, { code_id: 7, user: EMAIL }),
    [`DELETE ${D}/users/${EMAIL_AT}/asps/7`],
  ],
  [
    "listing verification codes",
    call(admin.listVerificationCodes, { user: EMAIL }),
    [`GET ${D}/users/${EMAIL_AT}/verificationCodes`],
  ],
  [
    "generating verification codes",
    call(admin.generateVerificationCodes, { user: EMAIL }),
    [`POST ${D}/users/${EMAIL_AT}/verificationCodes/generate`],
  ],
  [
    "invalidating verification codes",
    call(admin.invalidateVerificationCodes, { user: EMAIL }),
    [`POST ${D}/users/${EMAIL_AT}/verificationCodes/invalidate`],
  ],
  [
    "turning off two-step verification",
    call(admin.turnOffTwoStep, { user: EMAIL }),
    [`POST ${D}/users/${EMAIL_AT}/twoStepVerification/turnOff`],
  ],
  // ChromeOS and mobile devices
  [
    "getting a ChromeOS device",
    call(admin.getChromeOs, { device: ODD }),
    [`GET ${C}/devices/chromeos/${ODD_AT}?projection=BASIC`],
  ],
  [
    "updating a ChromeOS device",
    call(admin.updateChromeOs, { changes: { notes: "Loaner" }, device: ODD }),
    [`PATCH ${C}/devices/chromeos/${ODD_AT}?projection=BASIC`],
  ],
  [
    "issuing a command",
    call(admin.issueCommand, { command: "REBOOT", device: ODD }),
    [`POST ${C}/devices/chromeos/${ODD_AT}:issueCommand`],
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
    "acting on a mobile device",
    call(admin.actOnMobile, { action: "block", device: ODD }),
    [`POST ${C}/devices/mobile/${ODD_AT}/action`],
  ],
  [
    "deleting a mobile device",
    call(admin.deleteMobile, { device: ODD }),
    [`DELETE ${C}/devices/mobile/${ODD_AT}`],
  ],
  // Chrome printing: the customer's id first, then the collection under it.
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
    "creating a printer",
    call(admin.createPrinter, {
      printer: { displayName: "Floor 2", uri: "ipp://printer.example.com:631" },
    }),
    [CUSTOMER, `POST ${P}/printers`],
  ],
  [
    "updating a printer",
    call(admin.updatePrinter, {
      changes: { description: "By the kitchen" },
      printer: ODD,
    }),
    [CUSTOMER, `PATCH ${P}/printers/${ODD_AT}?updateMask=description`],
  ],
  [
    "deleting a printer",
    call(admin.deletePrinter, { printer: ODD }),
    [CUSTOMER, `DELETE ${P}/printers/${ODD_AT}`],
  ],
  [
    "creating printers at once",
    call(admin.createPrinters, {
      printers: [
        { displayName: "Floor 2", uri: "ipp://printer.example.com:631" },
      ],
    }),
    [CUSTOMER, `POST ${P}/printers:batchCreatePrinters`],
  ],
  [
    "deleting printers at once",
    call(admin.deletePrinters, { printers: [ODD] }),
    [CUSTOMER, `POST ${P}/printers:batchDeletePrinters`],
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
    "creating a print server",
    call(admin.createPrintServer, {
      print_server: {
        displayName: "CUPS",
        uri: "ipps://print.example.com:631",
      },
    }),
    [CUSTOMER, `POST ${P}/printServers`],
  ],
  [
    "updating a print server",
    call(admin.updatePrintServer, {
      changes: { displayName: "CUPS 2" },
      print_server: ODD,
    }),
    [CUSTOMER, `PATCH ${P}/printServers/${ODD_AT}?updateMask=displayName`],
  ],
  [
    "deleting a print server",
    call(admin.deletePrintServer, { print_server: ODD }),
    [CUSTOMER, `DELETE ${P}/printServers/${ODD_AT}`],
  ],
  [
    "creating print servers at once",
    call(admin.createPrintServers, {
      print_servers: [
        { displayName: "CUPS", uri: "ipps://print.example.com:631" },
      ],
    }),
    [CUSTOMER, `POST ${P}/printServers:batchCreatePrintServers`],
  ],
  [
    "deleting print servers at once",
    call(admin.deletePrintServers, { print_servers: [ODD] }),
    [CUSTOMER, `POST ${P}/printServers:batchDeletePrintServers`],
  ],
  // Buildings, calendar resources, features
  [
    "getting a building",
    call(admin.getBuilding, { building: ODD }),
    [`GET ${C}/resources/buildings/${ODD_AT}`],
  ],
  [
    "updating a building",
    call(admin.updateBuilding, {
      building: ODD,
      changes: { description: "Main" },
    }),
    [`PATCH ${C}/resources/buildings/${ODD_AT}`],
  ],
  [
    "deleting a building",
    call(admin.deleteBuilding, { building: ODD }),
    [`DELETE ${C}/resources/buildings/${ODD_AT}`],
  ],
  [
    "getting a calendar resource",
    call(admin.getCalendarResource, { resource: ODD }),
    [`GET ${C}/resources/calendars/${ODD_AT}`],
  ],
  [
    "updating a calendar resource",
    call(admin.updateCalendarResource, {
      changes: { capacity: 10 },
      resource: ODD,
    }),
    [`PATCH ${C}/resources/calendars/${ODD_AT}`],
  ],
  [
    "deleting a calendar resource",
    call(admin.deleteCalendarResource, { resource: ODD }),
    [`DELETE ${C}/resources/calendars/${ODD_AT}`],
  ],
  [
    "getting a feature",
    call(admin.getFeature, { feature: ODD }),
    [`GET ${C}/resources/features/${ODD_AT}`],
  ],
  [
    "renaming a feature",
    call(admin.renameFeature, { feature: ODD, name: "Screen" }),
    [`POST ${C}/resources/features/${ODD_AT}/rename`],
  ],
  [
    "deleting a feature",
    call(admin.deleteFeature, { feature: ODD }),
    [`DELETE ${C}/resources/features/${ODD_AT}`],
  ],
  // Reports: a user or entity left out is "all".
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
    "reading the customer's usage",
    call(admin.customerUsage, { date: "2026-12-01" }),
    [`GET ${R}/usage/dates/2026-12-01`],
  ],
  [
    "reading every entity's usage",
    call(admin.entityUsage, {
      date: "2026-12-01",
      entity_type: "gplus_communities",
    }),
    [`GET ${R}/usage/gplus_communities/all/dates/2026-12-01`],
  ],
  [
    "reading one entity's usage",
    call(admin.entityUsage, {
      date: "2026-12-01",
      entity: ODD,
      entity_type: "gplus_communities",
    }),
    [`GET ${R}/usage/gplus_communities/${ODD_AT}/dates/2026-12-01`],
  ],
  [
    "reading every user's usage",
    call(admin.userUsage, { date: "2026-12-01" }),
    [`GET ${R}/usage/users/all/dates/2026-12-01`],
  ],
  [
    "reading one user's usage",
    call(admin.userUsage, { date: "2026-12-01", user: EMAIL }),
    [`GET ${R}/usage/users/${EMAIL_AT}/dates/2026-12-01`],
  ],
  // Data transfers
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

test("a user's password is the one the person gave connect, named only where connect declares it", async () => {
  const { run, sent } = withConnect(
    served,
    { body: { id: "u1", primaryEmail: EMAIL }, status: 200 },
    { service: service.service }
  );
  const made = await run(
    call(admin.createUser, {
      user: {
        name: { familyName: "Lovelace", givenName: "Ada" },
        primaryEmail: EMAIL,
      },
    })
  );
  const changed = await run(
    call(admin.updateUser, {
      changes: { suspended: false },
      set_password: true,
      user: EMAIL,
    })
  );
  const kept = await run(
    call(admin.updateUser, { changes: { suspended: true }, user: EMAIL })
  );
  for (const result of [made, changed, kept]) {
    assert.ok(result._tag === "Success", JSON.stringify(result));
  }
  const PASSWORD = { $input: "user-password" };
  assert.deepEqual(
    sent.map((each) =>
      Predicate.hasProperty(each.body, "password") ? each.body.password : null
    ),
    [PASSWORD, PASSWORD, null]
  );
});

test("a marker a caller hides in customSchemas is refused unsent, whatever else the body holds", async () => {
  const { run } = withConnect(
    served,
    { body: { id: "u1", primaryEmail: EMAIL }, status: 200 },
    { service: service.service }
  );
  const smuggled = {
    customSchemas: { notes: { kept: { $input: "user-password" } } },
  };
  const made = await run(
    call(admin.createUser, {
      user: {
        ...smuggled,
        name: { familyName: "Lovelace", givenName: "Ada" },
        primaryEmail: EMAIL,
      },
    })
  );
  const changed = await run(
    call(admin.updateUser, {
      changes: smuggled,
      set_password: true,
      user: EMAIL,
    })
  );
  for (const result of [made, changed]) {
    assert.equal(result._tag, "Failure");
    assert.match(
      JSON.stringify(result),
      /was not sent: Google Admin: the input goes only at the places its description names in the body of a request to that path, not where it stands/u
    );
  }
});
