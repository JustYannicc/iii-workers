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
  HANDS_BACK,
  now,
  showsWhole,
} from "./asks.ts";
import {
  createBuildingLine,
  deleteBuildingLine,
  updateBuildingLine,
} from "./lines/workspace.ts";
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
import { asRead, replaced } from "./there.ts";

const fields = {
  address: Schema.optionalKey(
    Schema.Struct({
      addressLines: Schema.optionalKey(Schema.Array(Schema.String)),
      administrativeArea: optional,
      languageCode: optional,
      locality: optional,
      postalCode: optional,
      regionCode: Schema.String,
      sublocality: optional,
    })
  ),
  buildingName: optional,
  coordinates: Schema.optionalKey(
    Schema.Struct({ latitude: Schema.Finite, longitude: Schema.Finite })
  ),
  description: optional,
  floorNames: Schema.optionalKey(Schema.Array(Schema.String)),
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
      "Where the coordinates come from: as given, or resolved from the address (the default when an address is given).",
  })
);

export const listBuildings = defineFunction({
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
  ...reads,
  description: "Reads one building: its name, floors, address and coordinates.",
  error: Failure,
  id: "google-admin::buildings::get",
  input: Schema.Struct({ account, building: BuildingId }),
  output: Building,
});

export const createBuilding = defineFunction({
  ...asks(
    "google-admin::buildings::create",
    "Adds a building, with its floors, address or coordinates, for everyone who books rooms."
  ),
  input: Schema.Struct({
    account,
    building: Schema.Struct({
      ...fields,
      buildingId: Segment.check(Schema.isMaxLength(100)),
      buildingName: Schema.String,
      floorNames: Schema.Array(Schema.String),
    }),
    coordinates_source: CoordinatesSource,
  }).check(showsWhole(createBuildingLine)),
  output: Building,
});
export const describeCreateBuilding = describeContract(createBuilding);

export const updateBuilding = defineFunction({
  ...asks(
    "google-admin::buildings::update",
    `Changes a building's name, description, floors, address or coordinates. Fields left out stay as they are. ${HANDS_BACK}`
  ),
  input: Schema.Struct({
    account,
    ...onBuilding,
    changes: Schema.Struct(fields),
    coordinates_source: CoordinatesSource,
  }).check(
    showsWhole(updateBuildingLine),
    changesSomething(({ changes }) => changes)
  ),
  output: Schema.Struct({ ...Building.fields, before: Before }),
});
export const describeUpdateBuilding = describeContract(updateBuilding);

export const deleteBuilding = defineFunction({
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
      const { raw } = yield* theBuilding(input);
      const updated = yield* ask(
        {
          account: input.account,
          body: input.changes,
          method: "PATCH",
          ...one(input.building),
          query: { coordinatesSource: input.coordinates_source },
        },
        Building
      );
      return { ...updated, before: replaced(raw, Object.keys(input.changes)) };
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
