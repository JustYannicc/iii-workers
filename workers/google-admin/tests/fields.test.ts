// Every field a call that asks can give is in the line the person reads: each contract's input is
// gone through field by field, those inside its lists and objects too, so a new field fails here
// until the line says it.
import assert from "node:assert/strict";

import { Result, Schema } from "effect";
import type { FunctionSpec } from "iii-effect/contract";
import { test } from "vitest";

import * as admin from "../src/contracts.ts";
import { linesOf } from "./approvals.ts";

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isText = Schema.is(Schema.String);
const jsonOf = Schema.decodeUnknownSync(Schema.Json);

/** Every property a JSON schema names, at any depth, by its path. */
const propertiesOf = (
  schema: Json,
  definitions: Json,
  under = ""
): readonly string[] => {
  if (isList(schema)) {
    return schema.flatMap((each) => propertiesOf(each, definitions, under));
  }
  if (!isObject(schema)) {
    return [];
  }
  const { $ref } = schema;
  if (isText($ref) && isObject(definitions)) {
    return propertiesOf(
      definitions[$ref.split("/").at(-1) ?? ""] ?? null,
      definitions,
      under
    );
  }
  return Object.entries(schema).flatMap(([key, value]) => {
    if (key !== "properties") {
      return propertiesOf(value, definitions, under);
    }
    return isObject(value)
      ? Object.entries(value).flatMap(([name, each]) => [
          `${under}${name}`,
          ...propertiesOf(each, definitions, `${under}${name}.`),
        ])
      : [];
  });
};

const pathsOf = (value: Json, under = ""): readonly string[] => {
  if (isList(value)) {
    return value.flatMap((each) => pathsOf(each, under));
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([key, each]) => [
        `${under}${key}`,
        ...pathsOf(each, `${under}${key}.`),
      ])
    : [];
};

type Describe<I> = FunctionSpec<
  { readonly arguments: I },
  { readonly summary: string },
  never
>;

const asked = new Set<string>();

/** What the samples name, as long as people's own names, addresses and devices often are. */
const ORDINARY = new Map<string, string>([
  ["/Sales", "/Sales/Switzerland"],
  ["1001", "115236789012345678901"],
  ["1002", "115236789012345678902"],
  ["123", `115236789012-${"a1b2c3d4".repeat(4)}.apps.googleusercontent.com`],
  ["Ada", "Alexandra Montgomery"],
  ["Bo", "Benjamin Montgomery"],
  ["Pixel 9", "Samsung Galaxy S25 U"],
  ["Sales", "Marketing Switzerland"],
  ["a@example.com", "a.montgomery@example.com"],
  ["ada@example.com", "alexandra.montgomery@example.com"],
  ["ada@example.org", "alexandra.montgomery@example.org"],
  ["bo@example.com", "benjamin.montgomery@example.com"],
  ["example.com", "montgomery.example.com"],
  ["hq@example.org", "headquarters.office@example.org"],
  ["it@example.org", "information.technology@example.org"],
  ["m1", "AFiQxQ8Qgd-rouSmcd2UnuvhYV__WXdacTgJhPEA"],
  ["sales@example.com", "marketing.switzerland@example.com"],
]);
const ordinary = (value: Json): Json => {
  if (isList(value)) {
    return value.map(ordinary);
  }
  if (isObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([name, each]) => [name, ordinary(each)])
    );
  }
  return isText(value) ? (ORDINARY.get(value) ?? value) : value;
};

/**
 * Tests that each sample, a change of `plain`, has a line of its own that the gate shows whole, and
 * that `plain` and the samples give every field there is.
 */
const fields = <I extends object, O, E>(
  contract: FunctionSpec<I, O, E>,
  describe: Describe<I>,
  plain: I,
  samples: readonly Partial<I>[]
) => {
  asked.add(contract.id);
  const inputs = [
    plain,
    { ...plain, account: "work" },
    ...samples.map((each) => ({ ...plain, ...each })),
  ];
  test(`${contract.id}: is not refused for names of an ordinary length`, () => {
    const taken = Schema.decodeUnknownResult(contract.input);
    assert.deepEqual(
      inputs.flatMap((input) => {
        const longer = ordinary(jsonOf({ ...input, account: "consulting" }));
        return Result.isFailure(taken(longer)) ? [longer] : [];
      }),
      []
    );
  });
  test(`${contract.id}: every field is given, and changes the line`, async () => {
    const { definitions, schema } = Schema.toJsonSchemaDocument(contract.input);
    const given = new Set(pathsOf(jsonOf(inputs)));
    assert.deepEqual(
      [...new Set(propertiesOf(jsonOf(schema), jsonOf(definitions)))].filter(
        (path) => !given.has(path)
      ),
      []
    );
    // A field only `plain` gives has not been seen to change anything.
    const changed = new Set(samples.flatMap((each) => Object.keys(each)));
    assert.deepEqual(
      Object.keys(plain).filter((name) => !changed.has(name)),
      []
    );
    const lines = await linesOf(describe, inputs);
    const seen = new Set<string>();
    for (const [at, line] of lines.entries()) {
      const input = JSON.stringify(inputs[at]);
      assert.ok(line.length <= 256, `${line.length}: ${line}`);
      assert.doesNotMatch(line, /undefined|refused|\[object/u, input);
      assert.ok(!seen.has(line), `${line}\n${input}`);
      seen.add(line);
    }
  });
};

const user = { name_now: "Ada", user: "ada@example.com" };
const ofUser = [
  { name_now: "Bo" },
  { name_now: null },
  { user: "bo@example.com" },
];
const adminNow = [
  { admin_now: "admin" as const },
  { admin_now: "super_admin" as const },
];
const NAME = { familyName: "Lovelace", givenName: "Ada" };
/** What both a new user and a changed one take. */
const USER_FIELDS = [
  { changePasswordAtNextLogin: true },
  { changePasswordAtNextLogin: false },
  { customSchemas: { Staff: { number: 7 } } },
  { customSchemas: { Staff: { number: "7" } } },
  { customSchemas: { Staff: { number: null } } },
  { customSchemas: { Staff: { desk: 7 } } },
  { includeInGlobalAddressList: true },
  { includeInGlobalAddressList: false },
  { orgUnitPath: "/Sales" },
  { suspended: true },
  { suspended: false },
  { name: { ...NAME, givenName: "Bo" } },
  { name: { ...NAME, familyName: "Byron" } },
  { primaryEmail: "bo@example.com" },
];
/** A change of a user, which says that nothing goes where it empties a field. */
const withGone = (changes: (typeof USER_FIELDS)[number]) => ({
  changes,
  ...(changes.customSchemas?.Staff.number === null
    ? { values_gone: { Staff: { number: [] } } }
    : undefined),
});
const newUser = { name: NAME, primaryEmail: "ada@example.com" };

fields(
  admin.createUser,
  admin.describeCreateUser,
  { user: newUser },
  [
    ...USER_FIELDS,
    { recoveryEmail: "ada@example.org" },
    { recoveryPhone: "+15555550100" },
  ].map((each) => ({ user: { ...newUser, ...each } }))
);
fields(
  admin.updateUser,
  admin.describeUpdateUser,
  { ...user, admin_now: "no", changes: { orgUnitPath: "/" } },
  [
    ...ofUser,
    ...adminNow,
    ...USER_FIELDS.map(withGone),
    ...adminNow.flatMap((admin_was) =>
      USER_FIELDS.map((changes) => ({ ...admin_was, ...withGone(changes) }))
    ),
    { changes: { orgUnitPath: "/Sales", suspended: true } },
    ...[
      ["a"],
      ["b"],
      ["a", "b"],
      [7],
      [{ type: "work", value: "a" }],
      [{ type: "home", value: "a" }],
      [{ customType: "x", type: "custom", value: "a" }],
      [{ customType: "y", type: "custom", value: "a" }],
    ].flatMap((mails) => [
      {
        changes: { customSchemas: { Staff: { mails: [{ value: "c" }] } } },
        values_gone: { Staff: { mails } },
      },
      {
        changes: { customSchemas: { Staff: { mails: null } } },
        values_gone: { Staff: { mails } },
      },
    ]),
    ...[[], ["c"], ["c", "d"], ["d"]].map((added) => ({
      changes: {
        customSchemas: {
          Staff: { mails: [{ value: "c" }, { value: "d" }, { value: "e" }] },
        },
      },
      values_gone: { Staff: { mails: [] } },
      values_new: { Staff: { mails: added.map((value) => ({ value })) } },
    })),
  ]
);
fields(
  admin.deleteUser,
  admin.describeDeleteUser,
  { ...user, admin_now: "no" },
  [...ofUser, ...adminNow]
);
fields(
  admin.setArchived,
  admin.describeSetArchived,
  { ...user, admin_now: "no", archived: true },
  [...ofUser, ...adminNow, { archived: false }]
);
fields(admin.signOut, admin.describeSignOut, user, ofUser);
fields(
  admin.invalidateVerificationCodes,
  admin.describeInvalidateVerificationCodes,
  user,
  ofUser
);
fields(
  admin.updateCustomer,
  admin.describeUpdateCustomer,
  { changes: { language: "en" }, domain_now: "example.com" },
  [
    { domain_now: "example.org" },
    { domain_now: null },
    ...["hq@example.org", "old@example.org", null].map((contact_now) => ({
      changes: { alternateEmail: "it@example.org" },
      contact_now,
    })),
    { changes: { alternateEmail: "hr@example.org" }, contact_now: null },
    ...[
      { language: "de" },
      { phoneNumber: "+15555550100" },
      ...[
        { addressLine1: "x" },
        { addressLine2: "x" },
        { addressLine3: "x" },
        { contactName: "x" },
        { countryCode: "x" },
        { locality: "x" },
        { organizationName: "x" },
        { postalCode: "x" },
        { region: "x" },
      ].map((postalAddress) => ({ postalAddress })),
    ].map((changes) => ({ changes })),
  ]
);
fields(
  admin.createGuest,
  admin.describeCreateGuest,
  { email: "bo@example.org" },
  [{ email: "cy@example.org" }]
);
fields(admin.setPhoto, admin.describeSetPhoto, { ...user, data: "/9j/4A==" }, [
  ...ofUser,
  { data: "/9j/4AAAAAA=" },
  { mime_type: "PNG" },
]);
fields(admin.deletePhoto, admin.describeDeletePhoto, user, ofUser);
const alias = { alias: "a@example.com" };
const otherAlias = [{ alias: "b@example.com" }];
fields(admin.addUserAlias, admin.describeAddUserAlias, { ...user, ...alias }, [
  ...ofUser,
  ...otherAlias,
]);
fields(
  admin.removeUserAlias,
  admin.describeRemoveUserAlias,
  { ...user, ...alias },
  [...ofUser, ...otherAlias]
);
fields(
  admin.deleteToken,
  admin.describeDeleteToken,
  { ...user, app_now: "Notes", client_id: "123" },
  [...ofUser, { app_now: "Mail" }, { app_now: null }, { client_id: "124" }]
);
fields(
  admin.deleteAsp,
  admin.describeDeleteAsp,
  { ...user, code_id: 7, password_name_now: "Mail" },
  [
    ...ofUser,
    { code_id: 8 },
    { password_name_now: "Phone" },
    { password_name_now: null },
  ]
);

const group = { group: "sales@example.com", group_name_now: "Sales" };
const ofGroup = [
  { group: "all@example.com" },
  { group_name_now: "All" },
  { group_name_now: null },
];
fields(
  admin.createGroup,
  admin.describeCreateGroup,
  { email: "sales@example.com" },
  [{ email: "all@example.com" }, { name: "All" }, { description: "Everyone" }]
);
fields(
  admin.updateGroup,
  admin.describeUpdateGroup,
  { ...group, name: "Sellers" },
  [
    ...ofGroup,
    { name: "Selling" },
    { description: "Everyone" },
    { email: "sell@example.com" },
  ]
);
fields(
  admin.deleteGroup,
  admin.describeDeleteGroup,
  { ...group, direct_members_now: 2 },
  [...ofGroup, { direct_members_now: 3 }]
);
fields(
  admin.addGroupAlias,
  admin.describeAddGroupAlias,
  { ...group, ...alias },
  [...ofGroup, ...otherAlias]
);
fields(
  admin.removeGroupAlias,
  admin.describeRemoveGroupAlias,
  { ...group, ...alias },
  [...ofGroup, ...otherAlias]
);
const MAILS = (
  ["ALL_MAIL", "DAILY", "DIGEST", "DISABLED", "NONE"] as const
).map((delivery_settings) => ({ delivery_settings }));
const member = {
  ...group,
  member: "ada@example.com",
  member_kind: "user",
} as const;
const ofMember = [
  ...ofGroup,
  { member: "bo@example.com" },
  { member_kind: "group" as const },
];
fields(admin.addMember, admin.describeAddMember, member, [
  ...ofMember,
  ...MAILS,
  { member_kind: "outside" },
  { member_kind: "outside", role: "OWNER" },
  { role: "OWNER" },
  { role: "MANAGER" },
]);
const inGroup = { ...member, role_now: "MEMBER" } as const;
const roleNow = [
  { role_now: "OWNER" as const },
  { role_now: "MANAGER" as const },
];
fields(
  admin.updateMember,
  admin.describeUpdateMember,
  { ...inGroup, role: "OWNER" },
  [...ofMember, ...roleNow, ...MAILS, { role: "MEMBER" }, { role: "MANAGER" }]
);
fields(admin.removeMember, admin.describeRemoveMember, inGroup, [
  ...ofMember,
  ...roleNow,
]);
fields(
  admin.undeleteUser,
  admin.describeUndeleteUser,
  { ...user, admin_now: "no", id: "1001" },
  [
    ...ofUser,
    ...adminNow,
    { admin_now: null },
    { id: "1002" },
    { org_unit: "/Sales" },
  ]
);

fields(
  admin.createOrgUnit,
  admin.describeCreateOrgUnit,
  { name: "EMEA", parent: "/" },
  [{ name: "APAC" }, { parent: "/Sales" }, { description: "Europe" }]
);
fields(
  admin.updateOrgUnit,
  admin.describeUpdateOrgUnit,
  { name: "EU", org_unit: "/EMEA" },
  [{ name: "UK" }, { org_unit: "/APAC" }, { description: "Europe" }]
);
fields(
  admin.deleteOrgUnit,
  admin.describeDeleteOrgUnit,
  { org_unit: "/EMEA" },
  [{ org_unit: "/APAC" }]
);
const field = {
  fieldName: "number",
  fieldType: "INT64",
  readAccessType: "ADMINS_AND_SELF",
} as const;
fields(
  admin.createSchema,
  admin.describeCreateSchema,
  { fields: [field], name: "Staff" },
  [
    { name: "Trip" },
    { display_name: "People" },
    ...[
      { fieldName: "desk" },
      { fieldType: "STRING" as const },
      { readAccessType: "ALL_DOMAIN_USERS" as const },
      { displayName: "No." },
      // Searchable is what Google makes of a field that does not say.
      { indexed: false },
      { multiValued: true },
      { multiValued: false },
      { numericIndexingSpec: {} },
      { numericIndexingSpec: { minValue: 1 } },
      { numericIndexingSpec: { maxValue: 9 } },
    ].map((each) => ({ fields: [{ ...field, ...each }] })),
    { fields: [field, { ...field, fieldName: "desk" }] },
  ]
);

const address = { regionCode: "CH" };
const coordinates = { latitude: 1, longitude: 2 };
const BUILDING_FIELDS = [
  { buildingName: "Annex" },
  { description: "Old" },
  { floorNames: ["1", "2"] },
  { coordinates: { latitude: 1, longitude: 2 } },
  { coordinates: { latitude: 2, longitude: 2 } },
  { coordinates: { latitude: 1, longitude: 3 } },
  { address },
  { address: { regionCode: "AT" } },
  { address: { ...address, addressLines: ["Main St 1"] } },
  { address: { ...address, administrativeArea: "ZH" } },
  { address: { ...address, languageCode: "de" } },
  { address: { ...address, locality: "Bern" } },
  { address: { ...address, postalCode: "3000" } },
  { address: { ...address, sublocality: "Old town" } },
];
const building = { buildingId: "hq", buildingName: "Head", floorNames: ["1"] };
fields(admin.createBuilding, admin.describeCreateBuilding, { building }, [
  { building: { ...building, buildingId: "h2" } },
  ...BUILDING_FIELDS.map((each) => ({ building: { ...building, ...each } })),
  { coordinates_source: "RESOLVED_FROM_ADDRESS" },
  {
    building: { ...building, address, coordinates },
    coordinates_source: "CLIENT_SPECIFIED",
  },
]);
const buildingNow = { building: "hq", building_name_now: "Head" };
const ofBuilding = [
  { building: "h2" },
  { building_name_now: "Annex" },
  { building_name_now: null },
];
fields(
  admin.updateBuilding,
  admin.describeUpdateBuilding,
  { ...buildingNow, changes: { description: "New" } },
  [
    ...ofBuilding,
    ...BUILDING_FIELDS.map((changes) => ({
      changes,
      ...("floorNames" in changes ? { floors_gone: [] } : undefined),
      ...("address" in changes && "addressLines" in changes.address
        ? { address_lines_gone: [] }
        : undefined),
    })),
    { changes: { floorNames: ["1"] }, floors_gone: ["2"] },
    { changes: { floorNames: ["1"] }, floors_gone: ["3"] },
    ...[[], ["1"], ["2"], ["1", "2"], ["1", "3"]].map((floors_new) => ({
      changes: { floorNames: ["1", "2", "3"] },
      floors_gone: [],
      floors_new,
    })),
    {
      address_lines_gone: ["Main St 2"],
      changes: { address: { ...address, addressLines: ["Main St 1"] } },
    },
    { coordinates_source: "RESOLVED_FROM_ADDRESS" },
    {
      changes: { address, coordinates },
      coordinates_source: "CLIENT_SPECIFIED",
    },
  ]
);
fields(
  admin.deleteBuilding,
  admin.describeDeleteBuilding,
  buildingNow,
  ofBuilding
);

const ROOM_FIELDS = [
  { buildingId: "hq" },
  { capacity: 9 },
  { featureInstances: [] },
  { featureInstances: [{ feature: { name: "Screen" } }] },
  { floorName: "2" },
  { floorSection: "B" },
  { resourceCategory: "CONFERENCE_ROOM" as const },
  { resourceCategory: "OTHER" as const },
  { resourceCategory: "CATEGORY_UNKNOWN" as const },
  { resourceDescription: "By the stairs" },
  { resourceName: "Room 2" },
  { resourceType: "Car" },
  { userVisibleDescription: "By the stairs" },
];
const resource = { resourceId: "r1", resourceName: "Room 1" };
fields(
  admin.createCalendarResource,
  admin.describeCreateCalendarResource,
  { resource },
  [
    { resource: { ...resource, resourceId: "r2" } },
    ...ROOM_FIELDS.map((each) => ({ resource: { ...resource, ...each } })),
  ]
);
const roomNow = { resource: "r1", resource_name_now: "Room 1" };
const ofRoom = [
  { resource: "r2" },
  { resource_name_now: "Room 2" },
  { resource_name_now: null },
];
fields(
  admin.updateCalendarResource,
  admin.describeUpdateCalendarResource,
  { ...roomNow, changes: { capacity: 8 } },
  [
    ...ofRoom,
    ...ROOM_FIELDS.map((changes) => ({
      changes,
      ...("featureInstances" in changes ? { features_gone: [] } : undefined),
    })),
    { changes: { featureInstances: [] }, features_gone: ["Screen"] },
    { changes: { featureInstances: [] }, features_gone: ["Phone"] },
    ...[[], ["Screen"], ["Phone"]].map((features_new) => ({
      changes: {
        featureInstances: [
          { feature: { name: "Screen" } },
          { feature: { name: "Phone" } },
        ],
      },
      features_gone: [],
      features_new,
    })),
  ]
);
fields(
  admin.deleteCalendarResource,
  admin.describeDeleteCalendarResource,
  roomNow,
  ofRoom
);
fields(admin.createFeature, admin.describeCreateFeature, { name: "Screen" }, [
  { name: "Phone" },
]);
fields(
  admin.renameFeature,
  admin.describeRenameFeature,
  { feature: "Screen", name: "Wall" },
  [{ feature: "Phone" }, { name: "Display" }]
);
fields(
  admin.deleteFeature,
  admin.describeDeleteFeature,
  { feature: "Screen" },
  [{ feature: "Phone" }]
);

const sn1 = { id: "d1", serial_number_now: "SN1" };

fields(
  admin.updateChromeOs,
  admin.describeUpdateChromeOs,
  { changes: { notes: "Loaner" }, device: "d1", serial_number_now: null },
  [
    { device: "d2" },
    { serial_number_now: "SN2" },
    { changes: { annotatedAssetId: "7" } },
    { changes: { annotatedLocation: "Lobby" } },
    { changes: { annotatedUser: "ada@example.com" } },
    { changes: { notes: "Broken" } },
    { changes: { orgUnitPath: "/Sales" } },
  ]
);
const DEVICES = [
  { devices: [{ ...sn1, serial_number_now: "SN2" }] },
  { devices: [{ ...sn1, serial_number_now: null }] },
  { devices: [{ id: "d2", serial_number_now: null }] },
  { devices: [sn1, { id: "d2", serial_number_now: "SN2" }] },
];
fields(
  admin.moveChromeOs,
  admin.describeMoveChromeOs,
  { devices: [sn1], org_unit: "/" },
  [...DEVICES, { org_unit: "/Sales" }]
);
fields(
  admin.changeChromeOsStatus,
  admin.describeChangeChromeOsStatus,
  { action: "DISABLE", devices: [sn1] },
  [...DEVICES, { action: "REENABLE" }]
);
fields(
  admin.issueCommand,
  admin.describeIssueCommand,
  { command: "REBOOT", device: "d1", serial_number_now: null },
  [
    { device: "d2" },
    { serial_number_now: "SN2" },
    { delay_seconds: 60 },
    { command: "FETCH_CRD_AVAILABILITY_INFO" },
    { command: "SET_VOLUME", volume: 5 },
    { command: "SET_VOLUME", volume: 0 },
  ]
);
const phone = {
  device: "m1",
  model_now: "Pixel 9",
  users_now: ["ada@example.com"],
};
const ofPhone = [
  { device: "m2" },
  { model_now: "Pixel 8" },
  { model_now: null },
  { users_now: [] },
  { users_now: ["bo@example.com"] },
  { users_now: ["ada@example.com", "bo@example.com"] },
];
fields(
  admin.actOnMobile,
  admin.describeActOnMobile,
  { ...phone, action: "approve" },
  [
    ...ofPhone,
    { action: "block" },
    { action: "cancel_remote_wipe_then_activate" },
    { action: "cancel_remote_wipe_then_block" },
  ]
);
fields(admin.deleteMobile, admin.describeDeleteMobile, phone, ofPhone);
fields(
  admin.wipeMobile,
  admin.describeWipeMobile,
  { ...phone, last_sync_now: "2026-12-20T17:30:04.325Z", what: "device" },
  [...ofPhone, { last_sync_now: null }, { what: "work_account" }]
);

const uri = "ipp://print.example.com:631";
const named = { displayName: "Floor 2", uri };
const PRINT_FIELDS = [
  { description: "By the stairs" },
  { displayName: "Floor 3" },
  { uri: `${uri}1` },
];
const PRINTER_FIELDS = [
  ...PRINT_FIELDS,
  { makeAndModel: "brother mfc" },
  { useDriverlessConfig: true },
  { useDriverlessConfig: false },
];
const owned = [{ org_unit: "/Sales" }];
const nameNow = [{ name_now: "Floor 3" }, { name_now: null }];
const p1 = { id: "p1", name_now: "Floor 2" };
const SEVERAL = [
  [{ ...p1, id: "p2" }],
  [{ ...p1, name_now: "Floor 3" }],
  [{ ...p1, name_now: null }],
  [p1, { ...p1, id: "p2" }],
];
fields(
  admin.createPrinter,
  admin.describeCreatePrinter,
  { printer: named },
  [...PRINTER_FIELDS, ...owned].map((each) => ({
    printer: { ...named, ...each },
  }))
);
fields(
  admin.createPrinters,
  admin.describeCreatePrinters,
  { printers: [named] },
  [
    ...[...PRINTER_FIELDS, ...owned].map((each) => ({
      printers: [{ ...named, ...each }],
    })),
    { printers: [named, named] },
  ]
);
fields(
  admin.updatePrinter,
  admin.describeUpdatePrinter,
  { changes: { displayName: "Hall" }, name_now: "Floor 2", printer: "p1" },
  [
    { printer: "p2" },
    ...nameNow,
    ...PRINTER_FIELDS.map((changes) => ({ changes })),
  ]
);
fields(
  admin.deletePrinter,
  admin.describeDeletePrinter,
  { name_now: "Floor 2", printer: "p1" },
  [{ printer: "p2" }, ...nameNow]
);
fields(
  admin.deletePrinters,
  admin.describeDeletePrinters,
  { printers: [p1] },
  SEVERAL.map((printers) => ({ printers }))
);
fields(
  admin.createPrintServer,
  admin.describeCreatePrintServer,
  { print_server: named },
  [...PRINT_FIELDS, ...owned].map((each) => ({
    print_server: { ...named, ...each },
  }))
);
fields(
  admin.createPrintServers,
  admin.describeCreatePrintServers,
  { print_servers: [named] },
  [
    ...[...PRINT_FIELDS, ...owned].map((each) => ({
      print_servers: [{ ...named, ...each }],
    })),
    { print_servers: [named, named] },
  ]
);
fields(
  admin.updatePrintServer,
  admin.describeUpdatePrintServer,
  { changes: { displayName: "Hall" }, name_now: "Floor 2", print_server: "s1" },
  [
    { print_server: "s2" },
    ...nameNow,
    ...PRINT_FIELDS.map((changes) => ({ changes })),
  ]
);
fields(
  admin.deletePrintServer,
  admin.describeDeletePrintServer,
  { name_now: "Floor 2", print_server: "s1" },
  [{ print_server: "s2" }, ...nameNow]
);
fields(
  admin.deletePrintServers,
  admin.describeDeletePrintServers,
  { print_servers: [p1] },
  SEVERAL.map((print_servers) => ({ print_servers }))
);

test("an ordinary first day fits in the line, with all that can only be set then", async () => {
  const first = {
    changePasswordAtNextLogin: true,
    name: NAME,
    orgUnitPath: "/Sales",
    primaryEmail: "ada.lovelace@example.com",
    recoveryEmail: "ada.lovelace@example.org",
    recoveryPhone: "+15555550100",
  };
  const longer = {
    ...first,
    name: { familyName: "Montgomery", givenName: "Alexandra" },
    primaryEmail: "alexandra.montgomery@example.com",
    recoveryEmail: "alexandra.montgomery@example.org",
  };
  const { recoveryEmail: _none, ...phoneOnly } = longer;
  const [line = "", , labelled = ""] = await linesOf(admin.describeCreateUser, [
    { account: "work", user: first },
    { account: "consulting", user: longer },
    {
      account: "consulting",
      user: { ...phoneOnly, orgUnitPath: "/Sales/Switzerland and Austria" },
    },
  ]);
  assert.equal(
    line,
    'Create "ada.lovelace@example.com", "Ada" "Lovelace", recovery "ada.lovelace@example.org", "+15555550100", in "/Sales"; password from Connections, to be changed; may cost money monthly, no price known. As account "work"'
  );
  assert.match(labelled, /recovery "\+15555550100"/u);
});

const changing = (manager: string) => ({
  ...user,
  admin_now: "no" as const,
  changes: { customSchemas: { Staff: { manager } } },
});

test("a new name and address go in one call, and what both lose is said once", async () => {
  const name = { familyName: "King", givenName: "Alexandra" };
  const montgomery = {
    account: "consulting",
    admin_now: "no" as const,
    name_now: "Alexandra Montgomery",
    user: "alexandra.montgomery@example.com",
  };
  const [both = "", hidden = "", moved = ""] = await linesOf(
    admin.describeUpdateUser,
    [
      { ...montgomery, changes: { name, primaryEmail: "a.king@example.com" } },
      { ...montgomery, changes: { includeInGlobalAddressList: false, name } },
      { ...montgomery, changes: { name, orgUnitPath: "/Sales/Switzerland" } },
    ]
  );
  assert.equal(
    both,
    'Change the account of "alexandra.montgomery@example.com" ("Alexandra Montgomery"): name "Alexandra" "King", sign-in address "a.king@example.com", old one an alias; they LOSE ChromeOS and Android work profiles, some app data. As account "consulting"'
  );
  assert.match(
    hidden,
    /directory; Google says they LOSE their ChromeOS profile and what is saved in it\. As/u
  );
  assert.match(
    moved,
    /price; they may LOSE their ChromeOS profile's data\. As/u
  );
});

test("the work account comes off an ordinary phone, with what that may erase", async () => {
  const [line = ""] = await linesOf(admin.describeWipeMobile, [
    {
      account: "consulting",
      device: "AFiQxQ8Qgd-rouSmcd2UnuvhYV__WXdacTgJhPEA",
      last_sync_now: "2026-12-20T17:30:04.325Z",
      model_now: "Samsung Galaxy S25 U",
      users_now: ["alexandra.montgomery@example.com"],
      what: "work_account",
    },
  ]);
  assert.equal(
    line,
    'Wipe the work account off the mobile device "Samsung Galaxy S25 U" ("…cTgJhPEA") of "alexandra.montgomery@example.com", last seen "2026-12-20T17:30:04.325Z": if company-owned or work-only, it ERASES ALL, PERSONAL TOO, for good. As account "consulting"'
  );
});

test("a value of the Workspace's own is said whole, or the call is refused", async () => {
  const long =
    "ada.with.a.very.long.name.that.goes.on.and.on.and.on.lovelace@example.com";
  const [one = "", two = ""] = await linesOf(admin.describeUpdateUser, [
    changing(long),
    changing(long.replace(".com", ".org")),
  ]);
  assert.ok(one.includes(`"${long}"`), one);
  assert.notEqual(one, two);
  const isTaken = Schema.is(admin.updateUser.input);
  assert.ok(isTaken(changing(long)));
  assert.ok(!isTaken(changing(long.repeat(3))));
});

test("every function that asks, and can act, is gone through here", () => {
  const all = Object.values(admin).flatMap((each) =>
    "onBehalf" in each &&
    (each.onBehalf === "sends" || each.onBehalf === "spends") &&
    each.refuses === undefined
      ? [each.id]
      : []
  );
  assert.equal(all.length, 53);
  assert.deepEqual([...asked].toSorted(), all.toSorted());
});
