// Google takes a list a call gives as the whole list: what it leaves out goes. So a call says what
// goes, the person reads it, and nothing changes when anything else would go with it.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import * as admin from "../src/contracts.ts";
import { allowed, having, linesOf } from "./approvals.ts";
import type { There } from "./approvals.ts";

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
  const forgot = await allowed(
    admin.updateBuilding,
    { ...onHq, address_lines_gone: ["Main St 1"], changes },
    building
  );
  assert.ok(forgot.failure instanceof admin.NotWhatWasApproved);
  assert.deepEqual(forgot.changes, []);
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
  const forgot = await allowed(
    admin.updateCalendarResource,
    { ...onRoom, changes, features_gone: [] },
    room
  );
  assert.ok(forgot.failure instanceof admin.NotWhatWasApproved);
  assert.equal(forgot.failure.what, "list of features");
  assert.deepEqual(forgot.changes, []);
  const call = { ...onRoom, changes, features_gone: ["Phone"] };
  const named = await allowed(admin.updateCalendarResource, call, room);
  assert.equal(named.failure, undefined);
  assert.equal(named.changes.length, 1);
  assert.deepEqual(
    await linesOf(admin.describeUpdateCalendarResource, [call]),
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
      ],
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
const mailing = (...values: readonly string[]) => ({
  customSchemas: {
    Staff: { mails: values.map((value) => ({ value })) },
  },
});

test("one of several values goes only when the call names it, and one that stays keeps its type", async () => {
  const changes = mailing("b@example.org", "c@example.org");
  const going = (mails: readonly string[]) => ({
    ...onAda,
    changes,
    values_gone: { Staff: { mails } },
  });
  for (const input of [
    { ...onAda, changes },
    going(["b@example.org"]),
    going(["a@example.org", "b@example.org"]),
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one gate stands in for all of them
    const forgot = await allowed(admin.updateUser, input, user);
    assert.ok(forgot.failure instanceof admin.NotWhatWasApproved);
    assert.equal(forgot.failure.what, "list of values");
    assert.deepEqual(forgot.changes, []);
  }
  const named = await allowed(admin.updateUser, going(["a@example.org"]), user);
  assert.deepEqual(
    named.changes.map(({ body }) => body),
    [
      {
        customSchemas: {
          Staff: {
            mails: [
              { customType: "old", type: "custom", value: "b@example.org" },
              { value: "c@example.org" },
            ],
          },
        },
      },
    ]
  );
  const [line = ""] = await linesOf(admin.describeUpdateUser, [
    going(["a@example.org"]),
  ]);
  assert.match(line, /; "Staff\.mails" LOSES "a@example\.org"\./u);
});

test("a value in place of a whole list names the list, and a field that is emptied says so", async () => {
  const changes = { customSchemas: { Staff: { mails: "c@example.org" } } };
  const forgot = await allowed(admin.updateUser, { ...onAda, changes }, user);
  assert.ok(forgot.failure instanceof admin.NotWhatWasApproved);
  const emptied = await allowed(
    admin.updateUser,
    { ...onAda, changes: { customSchemas: { Staff: { mails: null } } } },
    user
  );
  assert.equal(emptied.failure, undefined);
  assert.equal(emptied.changes.length, 1);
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
