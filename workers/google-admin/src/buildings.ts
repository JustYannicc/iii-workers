// Buildings, which rooms and other bookable resources sit in.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/resources.buildings
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import {
  asks,
  Before,
  changesSomething,
  givesWhatIsNew,
  goneFrom,
  HANDS_BACK,
  newIn,
  now,
  orOnlyNew,
  saysWhatGoes,
  showsWhole,
} from "./asks.ts";
import {
  createBuildingLine,
  deleteBuildingLine,
  placedBy,
  updateBuildingLine,
} from "./lines/workspace.ts";
import type { Source as PlacedBy } from "./lines/workspace.ts";
import {
  account,
  act,
  ask,
  CUSTOMER,
  Done,
  Failure,
  listed,
  Most,
  NextPage,
  optional,
  PageToken,
  reads,
  Segment,
} from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { asRead, onlyGoes, replaced } from "./there.ts";

const Address = Schema.Struct({
  addressLines: Schema.optionalKey(Schema.Array(Schema.String)),
  administrativeArea: optional,
  languageCode: optional,
  locality: optional,
  postalCode: optional,
  regionCode: Schema.String,
  sublocality: optional,
});
const Floors = Schema.Array(Schema.String)
  .check(Schema.isMinLength(1))
  .annotate({
    description:
      "The names of all floors, at least one, from the lowest to the highest.",
  });
const fields = {
  address: Schema.optionalKey(Address),
  buildingName: optional,
  coordinates: Schema.optionalKey(
    Schema.Struct({ latitude: Schema.Finite, longitude: Schema.Finite })
  ),
  description: optional,
  floorNames: Schema.optionalKey(Schema.Array(Schema.String)),
};

/** The same as a call gives them: Google takes no list of floors or address lines without any. */
const toGive = {
  ...fields,
  address: Schema.optionalKey(
    Address.check(
      Schema.makeFilter(({ addressLines }) =>
        addressLines?.length === 0 ? "an address has at least one line" : true
      )
    )
  ),
  floorNames: Schema.optionalKey(Floors),
};

export const Building = Schema.Struct({ ...fields, buildingId: Schema.String });

const BuildingId = Segment.annotate({ description: "A building's id." });
const onBuilding = {
  building: BuildingId,
  building_name_now: now("The building's name"),
};

const CoordinatesSource = Schema.optionalKey(
  Schema.Literals([
    "CLIENT_SPECIFIED",
    "RESOLVED_FROM_ADDRESS",
    "SOURCE_UNSPECIFIED",
  ]).annotate({
    description:
      "Where the coordinates come from: CLIENT_SPECIFIED takes those given; RESOLVED_FROM_ADDRESS finds them from the address, which is what Google does whenever an address is given and this is not.",
  })
);

interface Placed {
  readonly address?: unknown;
  readonly coordinates?: unknown;
}

/** Refuses coordinates Google would ignore, and a source that has none. */
const placesIt = <A>(
  placed: (input: A) => {
    readonly fields: Placed;
    readonly source: PlacedBy | undefined;
  }
) =>
  Schema.makeFilter((input: A) => {
    const { fields: given, source } = placed(input);
    const by = placedBy(given, source);
    if (given.coordinates !== undefined && by === "RESOLVED_FROM_ADDRESS") {
      return "Google would take the coordinates from the address and ignore those given: give coordinates_source CLIENT_SPECIFIED, or leave the coordinates out";
    }
    return by === "CLIENT_SPECIFIED" && given.coordinates === undefined
      ? "CLIENT_SPECIFIED takes the coordinates given, and none are"
      : true;
  });

export const listBuildings = defineFunction({
  title: "List buildings",
  ...reads,
  description: "Lists the Workspace's buildings.",
  error: Failure,
  id: "google-admin::buildings::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Most(500)),
    page_token: PageToken,
  }),
  output: Schema.Struct({
    buildings: Schema.Array(Building),
    next_page_token: NextPage,
  }),
});

export const getBuilding = defineFunction({
  title: "Show a building",
  ...reads,
  description: "Reads one building: its name, floors, address and coordinates.",
  error: Failure,
  id: "google-admin::buildings::get",
  input: Schema.Struct({ account, building: BuildingId }),
  output: Building,
});

export const createBuilding = defineFunction({
  title: "Add a building",
  ...asks(
    "google-admin::buildings::create",
    "Adds a building, with its floors, address or coordinates, for everyone who books rooms."
  ),
  input: Schema.Struct({
    account,
    building: Schema.Struct({
      ...toGive,
      buildingId: Segment.check(Schema.isMaxLength(100)),
      buildingName: Schema.String,
      floorNames: Floors,
    }),
    coordinates_source: CoordinatesSource,
  }).check(
    showsWhole(createBuildingLine),
    placesIt(({ building, coordinates_source }) => ({
      fields: building,
      source: coordinates_source,
    }))
  ),
  output: Building,
});
export const describeCreateBuilding = describeContract(createBuilding);

export const updateBuilding = defineFunction({
  title: "Change a building",
  ...asks(
    "google-admin::buildings::update",
    `Changes a building's name, description, floors, address or coordinates. Fields left out stay as they are, and so do parts of the address. floorNames and addressLines are whole lists: every floor or line that stays is in them, and floors_gone and address_lines_gone name the others. Another address places the building anew where that is, unless coordinates_source is CLIENT_SPECIFIED with coordinates. ${HANDS_BACK}`
  ),
  input: Schema.Struct({
    account,
    ...onBuilding,
    address_lines_gone: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: goneFrom("addressLines", "the address's lines now"),
      })
    ),
    changes: Schema.Struct(toGive),
    coordinates_source: CoordinatesSource,
    floors_gone: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: goneFrom("floorNames", "the building's floors now"),
      })
    ),
    floors_new: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({ description: newIn("floorNames") })
    ),
  }).check(
    showsWhole(updateBuildingLine, orOnlyNew("floors_new")),
    givesWhatIsNew(
      ({ changes, floors_new }) => ({
        added: floors_new,
        given: changes.floorNames,
      }),
      "changes.floorNames and floors_new"
    ),
    saysWhatGoes(
      ({ changes, floors_gone }) => ({
        given: changes.floorNames,
        gone: floors_gone,
      }),
      "changes.floorNames and floors_gone"
    ),
    saysWhatGoes(
      ({ address_lines_gone, changes }) => ({
        given: changes.address?.addressLines,
        gone: address_lines_gone,
      }),
      "changes.address.addressLines and address_lines_gone"
    ),
    placesIt(({ changes, coordinates_source }) => ({
      fields: changes,
      source: coordinates_source,
    })),
    changesSomething(({ changes }) => changes)
  ),
  output: Schema.Struct({ ...Building.fields, before: Before }),
});
export const describeUpdateBuilding = describeContract(updateBuilding);

export const deleteBuilding = defineFunction({
  title: "Delete a building",
  ...asks(
    "google-admin::buildings::delete",
    "Removes a building for good. Google does not say what becomes of its rooms."
  ),
  input: Schema.Struct({ account, ...onBuilding }).check(
    showsWhole(deleteBuildingLine)
  ),
  output: Done,
});
export const describeDeleteBuilding = describeContract(deleteBuilding);

const BASE = `${CUSTOMER}/resources/buildings`;

const one = (building: string) => ({
  params: { building },
  path: `${BASE}/{building}`,
});

const theBuilding = (input: {
  readonly account?: string | undefined;
  readonly building: string;
  readonly building_name_now: string | null;
}) =>
  asRead(
    "building",
    { account: input.account, ...one(input.building) },
    Building,
    ({ buildingId, buildingName }) =>
      buildingId === input.building &&
      (buildingName ?? null) === input.building_name_now
  );

export const buildings = serve(
  implement(listBuildings, (input) =>
    ask(
      {
        account: input.account,
        path: BASE,
        query: { maxResults: input.limit, pageToken: input.page_token },
      },
      Schema.Struct({
        buildings: Schema.optionalKey(Schema.Array(Building)),
        nextPageToken: optional,
      })
    ).pipe(
      Effect.flatMap((answer) =>
        listed("buildings", answer.buildings, answer.nextPageToken)
      )
    )
  ),
  implement(getBuilding, (input) =>
    ask(
      {
        account: input.account,
        params: { building: input.building },
        path: `${BASE}/{building}`,
      },
      Building
    )
  ),
  implement(createBuilding, (input) =>
    Effect.gen(function* create() {
      yield* requirePersonApproval(createBuilding);
      yield* takesAll(createBuilding, input);
      return yield* ask(
        {
          account: input.account,
          body: input.building,
          method: "POST",
          path: BASE,
          query: { coordinatesSource: input.coordinates_source },
        },
        Building
      );
    })
  ),
  implement(updateBuilding, (input) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updateBuilding);
      yield* takesAll(updateBuilding, input);
      const { changes, coordinates_source } = input;
      const { found, raw } = yield* theBuilding(input);
      yield* onlyGoes("list of floors", {
        added: input.floors_new,
        given: changes.floorNames,
        gone: input.floors_gone,
        now: found.floorNames,
      });
      yield* onlyGoes("list of address lines", {
        given: changes.address?.addressLines,
        gone: input.address_lines_gone,
        now: found.address?.addressLines,
      });
      const isMoved =
        placedBy(changes, coordinates_source) === "RESOLVED_FROM_ADDRESS";
      const updated = yield* ask(
        {
          account: input.account,
          body: changes,
          method: "PATCH",
          ...one(input.building),
          query: { coordinatesSource: coordinates_source },
        },
        Building
      );
      return {
        ...updated,
        before: replaced(raw, [
          ...Object.keys(changes),
          ...(isMoved ? ["coordinates"] : []),
        ]),
      };
    })
  ),
  implement(deleteBuilding, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteBuilding);
      yield* takesAll(deleteBuilding, input);
      yield* theBuilding(input);
      return yield* act({
        account: input.account,
        method: "DELETE",
        ...one(input.building),
      });
    })
  ),
  describing(describeCreateBuilding, createBuildingLine),
  describing(describeUpdateBuilding, updateBuildingLine),
  describing(describeDeleteBuilding, deleteBuildingLine)
);
