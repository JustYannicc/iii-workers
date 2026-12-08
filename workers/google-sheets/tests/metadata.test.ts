// google-sheets::developer-metadata::* against a stand-in for connect.
import assert from "node:assert/strict";
import { test } from "node:test";

import { call } from "iii-effect";
import { withConnect } from "signalbox-connect/testing";

import {
  getDeveloperMetadata,
  searchDeveloperMetadata,
} from "../src/contracts.ts";
import { functions, ID } from "./harness.ts";

await test("one entry is read by its id and shaped, a first-tab location keeping sheet id 0", async () => {
  const { run, sent } = withConnect(functions(), {
    // Google leaves sheetId 0 out.
    body: {
      location: { locationType: "SHEET" },
      metadataId: 42,
      metadataKey: "source",
      visibility: "DOCUMENT",
    },
    status: 200,
  });
  const result = await run(
    call(getDeveloperMetadata, { metadata_id: 42, spreadsheet_id: ID })
  );
  assert.deepEqual(sent, [
    {
      method: "GET",
      path: `/v4/spreadsheets/${ID}/developerMetadata/42`,
      service: "google-sheets",
    },
  ]);
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    id: 42,
    key: "source",
    location: {
      dimension_range: null,
      sheet_id: 0,
      spreadsheet: false,
      type: "SHEET",
    },
    value: null,
    visibility: "DOCUMENT",
  });
});

await test("a search sends its filters and answers every entry matched", async () => {
  const { run, sent } = withConnect(functions(), {
    body: {
      matchedDeveloperMetadata: [
        {
          dataFilters: [{ developerMetadataLookup: { metadataKey: "row" } }],
          developerMetadata: {
            location: {
              dimensionRange: {
                dimension: "ROWS",
                endIndex: 5,
                sheetId: 7,
                startIndex: 4,
              },
              locationType: "ROW",
            },
            metadataId: 1,
            metadataKey: "row",
            metadataValue: "invoice-17",
            visibility: "PROJECT",
          },
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(searchDeveloperMetadata, {
      data_filters: [{ developer_metadata_lookup: { metadata_key: "row" } }],
      spreadsheet_id: ID,
    })
  );
  assert.deepEqual(sent[0]?.body, {
    dataFilters: [{ developerMetadataLookup: { metadataKey: "row" } }],
  });
  assert.equal(
    sent[0]?.path,
    `/v4/spreadsheets/${ID}/developerMetadata:search`
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.metadata, [
    {
      id: 1,
      key: "row",
      location: {
        dimension_range: {
          dimension: "ROWS",
          end_index: 5,
          sheet_id: 7,
          start_index: 4,
        },
        sheet_id: null,
        spreadsheet: false,
        type: "ROW",
      },
      value: "invoice-17",
      visibility: "PROJECT",
    },
  ]);
});

await test("nothing matched is an empty list", async () => {
  const { run } = withConnect(functions(), { body: {}, status: 200 });
  const result = await run(
    call(searchDeveloperMetadata, {
      data_filters: [{ a1_range: "Sheet1!A1" }],
      spreadsheet_id: ID,
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.metadata, []);
});

await test("a row 0 or spreadsheet location, which Google answers without its zeros, keeps them", async () => {
  const { run } = withConnect(functions(), {
    body: {
      matchedDeveloperMetadata: [
        {
          developerMetadata: {
            location: {
              dimensionRange: { dimension: "COLUMNS", endIndex: 1 },
              locationType: "COLUMN",
            },
            metadataId: 3,
            metadataKey: "first-column",
            visibility: "DOCUMENT",
          },
        },
        {
          developerMetadata: {
            location: { locationType: "SPREADSHEET", spreadsheet: true },
            metadataId: 4,
            metadataKey: "whole",
            visibility: "DOCUMENT",
          },
        },
      ],
    },
    status: 200,
  });
  const result = await run(
    call(searchDeveloperMetadata, {
      data_filters: [
        {
          developer_metadata_lookup: {
            location: { spreadsheet: true },
            location_matching_strategy: "INTERSECTING_LOCATION",
          },
        },
      ],
      spreadsheet_id: ID,
    })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(
    result.success.metadata.map((each) => each.location),
    [
      {
        dimension_range: {
          dimension: "COLUMNS",
          end_index: 1,
          sheet_id: 0,
          start_index: 0,
        },
        sheet_id: null,
        spreadsheet: false,
        type: "COLUMN",
      },
      {
        dimension_range: null,
        sheet_id: null,
        spreadsheet: true,
        type: "SPREADSHEET",
      },
    ]
  );
});

await test("a lookup Google would refuse is refused before anything is sent", async () => {
  const { run, sent } = withConnect(functions(), { body: {}, status: 200 });
  const results = await Promise.all(
    [
      {},
      { location_matching_strategy: "EXACT_LOCATION" as const },
      { location: { sheet_id: 1, spreadsheet: true } },
    ].map(
      async (lookup) =>
        await run(
          call(searchDeveloperMetadata, {
            // @ts-expect-error -- input Google would refuse, as a caller might send it.
            data_filters: [{ developer_metadata_lookup: lookup }],
            spreadsheet_id: ID,
          })
        )
    )
  );
  assert.deepEqual(
    results.map((each) => each._tag),
    ["Failure", "Failure", "Failure"]
  );
  assert.equal(sent.length, 0);
});
