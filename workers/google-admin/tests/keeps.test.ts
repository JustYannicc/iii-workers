// Google takes a list a call gives as the whole list: what it leaves out goes. So a call says what
// goes, the person reads it, and nothing changes when anything else would go with it.
import assert from "node:assert/strict";

import { withConnect } from "connect/testing";
import { Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import * as admin from "../src/contracts.ts";
import { served } from "../src/served.ts";
import { allowed, having, linesOf } from "./approvals.ts";
import type { There } from "./approvals.ts";

type Json = typeof Schema.Json.Type;
type Mail = Readonly<Record<string, string>>;

const D = "/admin/directory/v1";
const RESOURCES = `${D}/customer/my_customer/resources`;
const HQ = `${RESOURCES}/buildings/hq`;
const address = { addressLines: ["Main St 1", "Yard"], regionCode: "CH" };
const hq = {
  address,
  buildingId: "hq",
  buildingName: "Head",
  coordinates: { latitude: 47, longitude: 8 },
  floorNames: ["B1", "1", "2"],
};
const onHq = { building: "hq", building_name_now: "Head" };
/** Google, which has this at a path and takes a change of it. */
const keeping = (path: string, there: There[string]) =>
  having({ [`GET ${path}`]: there, [`PATCH ${path}`]: there });
const building = keeping(HQ, hq);

test("a floor goes only when the call names it", async () => {
  const changes = { floorNames: ["1", "2", "3"] };
  for (const floors_gone of [[], ["2"], ["B1", "2"], ["B1", "9"]]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const forgot = await allowed(
      admin.updateBuilding,
      { ...onHq, changes, floors_gone },
      building
    );
    assert.ok(forgot.failure instanceof admin.NotWhatWasApproved);
    assert.equal(forgot.failure.what, "list of floors");
    assert.deepEqual(forgot.changes, []);
  }
  const named = await allowed(
    admin.updateBuilding,
    { ...onHq, changes, floors_gone: ["B1"] },
    building
  );
  assert.deepEqual(
    named.changes.map(({ body }) => body),
    [changes]
  );
  assert.deepEqual(named.success?.before, { floorNames: hq.floorNames });
});

test("an address line goes only when the call names it, and other parts are not touched", async () => {
  const changes = {
    address: { addressLines: ["Main St 2"], regionCode: "CH" },
  };
  for (const address_lines_gone of [
    [],
    ["Main St 1"],
    ["Main St 1", "Yard", "Attic"],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const forgot = await allowed(
      admin.updateBuilding,
      { ...onHq, address_lines_gone, changes },
      building
    );
    assert.ok(forgot.failure instanceof admin.NotWhatWasApproved);
    assert.equal(forgot.failure.what, "list of address lines");
    assert.deepEqual(forgot.changes, []);
  }
  const named = await allowed(
    admin.updateBuilding,
    { ...onHq, address_lines_gone: ["Yard", "Main St 1"], changes },
    building
  );
  assert.deepEqual(
    named.changes.map(({ body }) => body),
    [changes]
  );
  // Google places the building anew with another address, so where it was comes back too.
  assert.deepEqual(named.success?.before, {
    address,
    coordinates: hq.coordinates,
  });
});

test("where Google places a building is said, and coordinates it would ignore are refused", async () => {
  const placed = { address: { regionCode: "CH" } };
  const [anew = "", kept = ""] = await linesOf(admin.describeUpdateBuilding, [
    { ...onHq, changes: placed },
    {
      ...onHq,
      changes: { ...placed, coordinates: hq.coordinates },
      coordinates_source: "CLIENT_SPECIFIED",
    },
  ]);
  assert.match(anew, /address "CH", placed where its address is\./u);
  assert.match(kept, /address "CH", at 47, 8\./u);
  const isTaken = Schema.is(admin.updateBuilding.input);
  const { coordinates } = hq;
  assert.ok(!isTaken({ ...onHq, changes: { ...placed, coordinates } }));
  assert.ok(
    !isTaken({
      ...onHq,
      changes: placed,
      coordinates_source: "CLIENT_SPECIFIED",
    })
  );
});

const ROOM = `${RESOURCES}/calendars/r1`;
const feature = (name: string) => ({ feature: { name } });
const onRoom = { resource: "r1", resource_name_now: "Room 1" };
const room = keeping(ROOM, {
  featureInstances: [feature("Screen"), feature("Phone")],
  resourceId: "r1",
  resourceName: "Room 1",
});

test("a room's feature goes only when the call names it", async () => {
  const changes = { featureInstances: [feature("Screen"), feature("Board")] };
  for (const features_gone of [[], ["Screen"], ["Phone", "Sink"]]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const forgot = await allowed(
      admin.updateCalendarResource,
      { ...onRoom, changes, features_gone },
      room
    );
    assert.ok(forgot.failure instanceof admin.NotWhatWasApproved);
    assert.equal(forgot.failure.what, "list of features");
    assert.deepEqual(forgot.changes, []);
  }
  const input = { ...onRoom, changes, features_gone: ["Phone"] };
  const named = await allowed(admin.updateCalendarResource, input, room);
  assert.equal(named.failure, undefined);
  assert.deepEqual(
    named.changes.map(({ body }) => body),
    [changes]
  );
  assert.deepEqual(
    await linesOf(admin.describeUpdateCalendarResource, [input]),
    [
      'Change "Room 1" ("r1"), which everyone can book: has "Screen", "Board"; no longer has "Phone". As default account',
    ]
  );
});

const ADA = `${D}/users/ada%40example.com`;
const ada = {
  customSchemas: {
    Staff: {
      desk: "1b",
      mails: [
        { type: "work", value: "a@example.org" },
        { customType: "old", type: "custom", value: "b@example.org" },
      ] as const,
    },
  },
  id: "1001",
  isAdmin: false,
  isDelegatedAdmin: false,
  name: { fullName: "Ada Lovelace" },
  primaryEmail: "ada@example.com",
};
const onAda = {
  admin_now: "no" as const,
  name_now: "Ada Lovelace",
  user: "ada@example.com",
};
const user = having({
  [`GET ${ADA}`]: ada,
  [`PATCH ${D}/users/1001`]: ada,
});
const [WORK, OLD] = ada.customSchemas.Staff.mails;
const NEW = { value: "c@example.org" };
/** A change of the addresses, with what the call says goes, and is new. */
const mails = (
  given: readonly Mail[] | null,
  gone: readonly Json[],
  added?: readonly Mail[]
) => ({
  ...onAda,
  changes: { customSchemas: { Staff: { mails: given } } },
  values_gone: { Staff: { mails: gone } },
  ...(added && { values_new: { Staff: { mails: added } } }),
});

test("one of several values goes only when the call names it as it was read, and one that stays keeps its type", async () => {
  const given = [{ value: "b@example.org" }, NEW];
  for (const gone of [
    [],
    [OLD],
    [WORK, OLD],
    ["a@example.org"],
    [WORK, WORK],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const forgot = await allowed(admin.updateUser, mails(given, gone), user);
    assert.ok(forgot.failure instanceof admin.NotWhatWasApproved);
    assert.equal(forgot.failure.what, "list of values");
    assert.match(forgot.failure.message, /users::get and with_custom_fields/u);
    assert.deepEqual(forgot.changes, []);
  }
  const named = await allowed(admin.updateUser, mails(given, [WORK]), user);
  assert.equal(named.failure, undefined);
  assert.deepEqual(
    named.changes.map(({ body }) => body),
    [{ customSchemas: { Staff: { mails: [OLD, NEW] } } }]
  );
  assert.deepEqual(
    await linesOf(admin.describeUpdateUser, [mails(given, [WORK])]),
    [
      'Change the account of "ada@example.com" ("Ada Lovelace"): "Staff.mails" = "b@example.org", "c@example.org" (LOSES "a@example.org" (work)). As default account',
    ]
  );
});

test("a type that changes, and one of two that are alike, go only when the call names them", async () => {
  const home = { type: "home", value: "a@example.org" };
  const retyped = [home, OLD];
  const twice = having({
    [`GET ${ADA}`]: {
      ...ada,
      customSchemas: { Staff: { mails: [WORK, home] } },
    },
    [`PATCH ${D}/users/1001`]: ada,
  });
  for (const [input, there, isTaken] of [
    [mails(retyped, []), user, false],
    [mails(retyped, [WORK]), user, true],
    [mails([{ value: "a@example.org" }], []), twice, false],
    [mails([{ value: "a@example.org" }], [home]), twice, true],
    [mails([home], [WORK]), twice, true],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { changes, failure } = await allowed(admin.updateUser, input, there);
    assert.equal(failure === undefined, isTaken, JSON.stringify(input));
    assert.equal(changes.length, isTaken ? 1 : 0);
  }
});

const emptying = (gone: readonly Json[]) => ({
  ...onAda,
  changes: { customSchemas: { Staff: { desk: null } } },
  values_gone: { Staff: { desk: gone } },
});

test("a field that is emptied names all that goes, of one value too", async () => {
  for (const input of [mails(null, []), mails(null, [WORK]), emptying([])]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { changes, failure } = await allowed(admin.updateUser, input, user);
    assert.ok(failure instanceof admin.NotWhatWasApproved);
    assert.deepEqual(changes, []);
  }
  for (const input of [mails(null, [OLD, WORK]), emptying(["1b"])]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const { changes, failure } = await allowed(admin.updateUser, input, user);
    assert.equal(failure, undefined);
    assert.deepEqual(
      changes.map(({ body }) => body),
      [input.changes]
    );
  }
});

test("several values in place of one name it, and are sent as they are given", async () => {
  const given = [{ value: "1b" }];
  const changes = { customSchemas: { Staff: { desk: given } } };
  const listing = (desk: readonly Json[]) => ({
    ...onAda,
    changes,
    values_gone: { Staff: { desk } },
  });
  const forgot = await allowed(admin.updateUser, listing([]), user);
  assert.ok(forgot.failure instanceof admin.NotWhatWasApproved);
  const named = await allowed(admin.updateUser, listing(["1b"]), user);
  assert.deepEqual(
    named.changes.map(({ body }) => body),
    [changes]
  );
});

test("one value never takes the place of several, and the failure says what does", async () => {
  const changes = { customSchemas: { Staff: { mails: "c@example.org" } } };
  const { changes: sent, failure } = await allowed(
    admin.updateUser,
    { ...onAda, changes },
    user
  );
  assert.ok(failure instanceof admin.NotWhatWasApproved);
  assert.equal(failure.what, "field with several values");
  assert.match(failure.message, /Give it the whole list/u);
  assert.deepEqual(sent, []);
});

test("a long text that is emptied is cut with its length, an address never", async () => {
  const note = "Works from home on Fridays. ".repeat(12).trim();
  const [line = ""] = await linesOf(admin.describeUpdateUser, [
    emptying([note]),
  ]);
  assert.match(
    line,
    /"Staff\.desk" emptied \(LOSES "Works from home[^"]*…" \(335 characters\)\)\./u
  );
  const emptied = emptying([`${"a".repeat(250)}@example.org`]);
  assert.throws(
    () => Schema.decodeUnknownSync(admin.updateUser.input)(emptied),
    /or say it shorter; where names alone/u
  );
});

test("one ordinary address of twenty is swapped in one call", async () => {
  const twenty = Array.from({ length: 20 }, (_, at) => ({
    type: "work",
    value: `firstname.middle.lastname.${at}@example.com`,
  }));
  const own = {
    type: "work",
    value: "firstname.middle.lastname.20@example.com",
  };
  const swapped = {
    ...mails([...twenty.slice(1), own], twenty.slice(0, 1), [own]),
    name_now: "Alexandra Zimmermann",
    user: "alexandra.zimmermann.booking@example.com",
  };
  assert.deepEqual(await linesOf(admin.describeUpdateUser, [swapped]), [
    'Change the account of "alexandra.zimmermann.booking@example.com" ("Alexandra Zimmermann"): "Staff.mails": new "firstname.middle.lastname.20@example.com" (work) as no. 20, 19 stay (LOSES "firstname.middle.lastname.0@example.com" (work)). As default account',
  ]);
});

test("a schema without a field changes nothing, and is refused", () => {
  const isTaken = Schema.is(admin.updateUser.input);
  for (const customSchemas of [{}, { Staff: {} }]) {
    assert.ok(!isTaken({ ...onAda, changes: { customSchemas } }));
  }
});

test("a call says what goes from each custom field it gives whole, and from no other, or is refused", () => {
  const isTaken = Schema.is(admin.updateUser.input);
  const { values_gone, ...unsaid } = mails([NEW], [WORK]);
  assert.ok(isTaken({ ...unsaid, values_gone }));
  assert.ok(!isTaken(unsaid));
  assert.ok(!isTaken({ ...unsaid, values_gone: { Staff: { desk: ["1b"] } } }));
  const { values_gone: _all, ...emptied } = mails(null, []);
  assert.ok(!isTaken(emptied));
  const suspending = { ...onAda, changes: { suspended: true } };
  assert.ok(isTaken(suspending));
  assert.ok(!isTaken({ ...suspending, values_gone }));
  assert.ok(!isTaken({ ...suspending, values_new: values_gone }));
  const desk = {
    ...onAda,
    changes: { customSchemas: { Staff: { desk: "2a" } } },
  };
  assert.ok(isTaken(desk));
  assert.ok(!isTaken({ ...desk, values_gone: { Staff: { desk: ["1b"] } } }));
});

const giving = (one: Json) => ({
  ...onAda,
  changes: { customSchemas: { Staff: { mails: [one] } } },
  values_gone: { Staff: { mails: [] } },
});

test("each of several values is an object with its value, and its type where it has one", () => {
  const isTaken = Schema.is(admin.updateUser.input);
  for (const one of [NEW, OLD, { type: "home", value: 7 }]) {
    assert.ok(isTaken(giving(one)), JSON.stringify(one));
  }
  for (const one of [
    "c@example.org",
    { type: "work" },
    { type: "custom", value: "c" },
    { customType: "old", type: "work", value: "c" },
    { type: "office", value: "c" },
    { primary: true, value: "c" },
  ]) {
    assert.ok(!isTaken(giving(one)), JSON.stringify(one));
  }
});

test("custom fields are read only when they are asked for, as Google has them", async () => {
  const { run, sent } = withConnect(served, { body: ada, status: 200 });
  const plain = await run(call(admin.getUser, { user: "1001" }));
  const all = await run(
    call(admin.getUser, { user: "1001", with_custom_fields: true })
  );
  assert.ok(plain._tag === "Success" && all._tag === "Success");
  assert.ok(!("custom_fields" in plain.success));
  assert.deepEqual(all.success.custom_fields, ada.customSchemas);
  assert.deepEqual(
    sent.map(({ query }) => query?.projection),
    [undefined, "full"]
  );
});

const FLOORS = Array.from({ length: 35 }, (_, at) => `${at + 1}`);
const tower = keeping(HQ, { ...hq, floorNames: FLOORS });
const PLACES = Array.from({ length: 9 }, (_, at) => ({
  type: "work",
  value: `person.${at}@example.org`,
}));

test("a long list is changed by what is new in it, what goes and how many stay", async () => {
  const floors = {
    ...onHq,
    changes: { floorNames: ["B1", ...FLOORS.slice(0, 34), "34a", "36"] },
    floors_gone: ["35"],
    floors_new: ["36", "B1", "34a"],
  };
  const values = mails([...PLACES.slice(1), NEW], PLACES.slice(0, 1), [NEW]);
  assert.deepEqual(await linesOf(admin.describeUpdateBuilding, [floors]), [
    'Change the building "Head" ("hq"): floors: new "B1" first, "34a", "36" after "34", 34 stay as they are; TAKES AWAY the floors "35", and Google does not say what becomes of rooms there. As default account',
  ]);
  assert.deepEqual(await linesOf(admin.describeUpdateUser, [values]), [
    'Change the account of "ada@example.com" ("Ada Lovelace"): "Staff.mails": new "c@example.org" after "person.8@example.org" (work), 8 stay as they are (LOSES "person.0@example.org" (work)). As default account',
  ]);
  const built = await allowed(admin.updateBuilding, floors, tower);
  assert.deepEqual(
    built.changes.map(({ body }) => body),
    [floors.changes]
  );
  const changed = await allowed(
    admin.updateUser,
    values,
    having({
      [`GET ${ADA}`]: { ...ada, customSchemas: { Staff: { mails: PLACES } } },
      [`PATCH ${D}/users/1001`]: ada,
    })
  );
  assert.equal(changed.failure, undefined);
  assert.equal(changed.changes.length, 1);

  const [one = "", two = "", ...others] = FLOORS;
  for (const [floorNames, floors_new] of [
    [[...FLOORS, "36"], []],
    [
      [...FLOORS, "36"],
      ["36", "35"],
    ],
    // Those that stay are in another order, which the line would not say.
    [[two, one, ...others, "36"], ["36"]],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const other = await allowed(
      admin.updateBuilding,
      { ...onHq, changes: { floorNames }, floors_gone: [], floors_new },
      tower
    );
    assert.ok(other.failure instanceof admin.NotWhatWasApproved);
    assert.deepEqual(other.changes, []);
  }
});

test("what is new is in the list itself, and too long a list says how to go on", () => {
  const isTaken = Schema.is(admin.updateBuilding.input);
  const floors = { ...onHq, changes: { floorNames: ["1"] }, floors_gone: [] };
  assert.ok(isTaken({ ...floors, floors_new: ["1"] }));
  assert.ok(!isTaken({ ...floors, floors_new: ["2"] }));
  assert.ok(!isTaken({ ...floors, floors_new: ["1", "1"] }));
  assert.throws(
    () =>
      Schema.decodeUnknownSync(admin.updateBuilding.input)({
        ...onHq,
        changes: { floorNames: FLOORS },
        floors_gone: [],
      }),
    /name what is new in floors_new/u
  );
});

test("a building has a floor, and an address a line, or Google would refuse", () => {
  const isTaken = Schema.is(admin.updateBuilding.input);
  assert.ok(
    !isTaken({ ...onHq, changes: { floorNames: [] }, floors_gone: [] })
  );
  assert.ok(
    !isTaken({
      ...onHq,
      address_lines_gone: [],
      changes: { address: { addressLines: [], regionCode: "CH" } },
    })
  );
});

test("a list comes only with what it leaves out, never one without the other", () => {
  const field = { fieldName: "desk", fieldType: "STRING" } as const;
  const read = { ...field, readAccessType: "ADMINS_AND_SELF" } as const;
  const privileges = [{ privilegeName: "USERS_RETRIEVE", serviceId: "s1" }];
  const takes = {
    building: Schema.is(admin.updateBuilding.input),
    role: Schema.is(admin.updateRole.input),
    room: Schema.is(admin.updateCalendarResource.input),
    schema: Schema.is(admin.updateSchema.input),
  };
  const floors = { ...onHq, changes: { floorNames: ["1"] } };
  assert.ok(!takes.building(floors));
  assert.ok(takes.building({ ...floors, floors_gone: [] }));
  assert.ok(
    !takes.building({ ...onHq, changes: { description: "x" }, floors_gone: [] })
  );
  assert.ok(!takes.room({ ...onRoom, changes: { featureInstances: [] } }));
  assert.ok(!takes.role({ privileges, role: "9170" }));
  assert.ok(takes.role({ privileges, privileges_gone: [], role: "9170" }));
  assert.ok(!takes.schema({ fields: [read], schema: "s1" }));
  assert.ok(takes.schema({ fields: [read], fields_gone: [], schema: "s1" }));
  // Who reads a field is never left to what Google would make of it.
  assert.ok(!takes.schema({ fields: [field], fields_gone: [], schema: "s1" }));
});
