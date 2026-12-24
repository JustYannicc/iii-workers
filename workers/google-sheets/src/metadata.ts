// The handlers of google-sheets::developer-metadata::*: one entry by id, and a search by data filters.
// The wide event gets ids and counts, never a key or a value.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { getDeveloperMetadata, searchDeveloperMetadata } from "./contracts.ts";
import {
  filterOf,
  GoogleMetadata,
  MatchedMetadata,
  metadataOf,
} from "./google-filters.ts";
import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

const note = Effect.fn("google-sheets.noteMetadata")(function* note(
  fields: Readonly<Record<string, unknown>>
) {
  const log = yield* EvlogLogger;
  log.set(fields);
});

export const getDeveloperMetadataLive = implement(
  getDeveloperMetadata,
  (input) =>
    service
      .send({
        account: input.account,
        method: "GET",
        // metadata_id is an integer, so it cannot change the path.
        params: {
          metadata_id: String(input.metadata_id),
          spreadsheetId: input.spreadsheet_id,
        },
        path: `${SPREADSHEET}/developerMetadata/{metadata_id}`,
      })
      .pipe(
        service.as(GoogleMetadata),
        Effect.map(metadataOf),
        Effect.tap(() =>
          note({
            metadata_id: input.metadata_id,
            spreadsheet_id: input.spreadsheet_id,
          })
        )
      )
);

export const searchDeveloperMetadataLive = implement(
  searchDeveloperMetadata,
  (input) =>
    service
      .send({
        account: input.account,
        body: { dataFilters: input.data_filters.map(filterOf) },
        method: "POST",
        params: { spreadsheetId: input.spreadsheet_id },
        path: `${SPREADSHEET}/developerMetadata:search`,
        reads: true,
      })
      .pipe(
        service.as(MatchedMetadata),
        Effect.map((answer) => ({
          metadata: (answer.matchedDeveloperMetadata ?? []).map((each) =>
            metadataOf(each.developerMetadata)
          ),
        })),
        Effect.tap((found) =>
          note({
            filters: input.data_filters.length,
            found: found.metadata.length,
            spreadsheet_id: input.spreadsheet_id,
          })
        )
      )
);
