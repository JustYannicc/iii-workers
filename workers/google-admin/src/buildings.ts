// Buildings, which rooms and other bookable resources sit in.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/resources.buildings
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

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
  writes,
} from "./shared.ts";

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
  ...writes,
  description: "Adds a building, with its floors, address or coordinates.",
  error: Failure,
  id: "google-admin::buildings::create",
  input: Schema.Struct({
    account,
    building: Schema.Struct({
      ...fields,
      buildingId: Segment.check(Schema.isMaxLength(100)),
      buildingName: Schema.String,
      floorNames: Schema.Array(Schema.String),
    }),
    coordinates_source: CoordinatesSource,
  }),
  output: Building,
});

export const updateBuilding = defineFunction({
  ...writes,
  description:
    "Changes a building's name, description, floors, address or coordinates. Fields left out stay as they are.",
  error: Failure,
  id: "google-admin::buildings::update",
  input: Schema.Struct({
    account,
    building: BuildingId,
    changes: Schema.Struct(fields),
    coordinates_source: CoordinatesSource,
  }),
  output: Building,
});

export const deleteBuilding = defineFunction({
  ...writes,
  description: "Removes a building.",
  error: Failure,
  id: "google-admin::buildings::delete",
  input: Schema.Struct({ account, building: BuildingId }),
  output: Done,
});

const BASE = `${CUSTOMER}/resources/buildings`;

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
    ask(
      {
        account: input.account,
        body: input.building,
        method: "POST",
        path: BASE,
        query: { coordinatesSource: input.coordinates_source },
      },
      Building
    )
  ),
  implement(updateBuilding, (input) =>
    ask(
      {
        account: input.account,
        body: input.changes,
        method: "PATCH",
        params: { building: input.building },
        path: `${BASE}/{building}`,
        query: { coordinatesSource: input.coordinates_source },
      },
      Building
    )
  ),
  implement(deleteBuilding, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      params: { building: input.building },
      path: `${BASE}/{building}`,
    })
  )
);
