// The developer metadata a batch changes, or that goes with the tabs, rows and columns it deletes, as
// it was. An earlier request of the same batch may move cells, so what is found before it is held to
// what Google says of it afterwards.
import { Effect, Schema } from "effect";

import { idOf, isThing, Thing } from "./google-things.ts";
import type { GoogleThing } from "./google-things.ts";
import { SPREADSHEET } from "./google.ts";
import { service } from "./service.ts";

const Matched = Schema.Struct({
  matchedDeveloperMetadata: Schema.optionalKey(
    Schema.Array(Schema.Struct({ developerMetadata: Thing }))
  ),
});

const search = (
  account: string | undefined,
  spreadsheet: string,
  dataFilters: readonly (typeof Schema.Json.Type)[]
) =>
  service
    .send({
      account,
      body: { dataFilters },
      method: "POST",
      params: { spreadsheetId: spreadsheet },
      path: `${SPREADSHEET}/developerMetadata:search`,
      reads: true,
    })
    .pipe(
      service.as(Matched),
      Effect.map(({ matchedDeveloperMetadata = [] }) =>
        matchedDeveloperMetadata.map((each) => each.developerMetadata)
      )
    );

/** All that is on a tab, a row or a column, and goes with it. */
const PLACED = ["ROW", "COLUMN", "SHEET"].map((locationType) => ({
  developerMetadataLookup: { locationType },
}));

/** What of a batch concerns developer metadata. */
export interface MetadataTouched {
  readonly deletedTabs: readonly number[];
  /** The filters of the requests that update it. */
  readonly filters: readonly (typeof Schema.Json.Type)[];
  /** Whether rows or columns are deleted. */
  readonly losesLines: boolean;
}

interface Found {
  /** What the batch's own filters find; undefined where Google cannot say before the batch. */
  readonly changing: readonly GoogleThing[] | undefined;
  readonly placed: readonly GoogleThing[];
}

export const metadataBefore = Effect.fnUntraced(function* metadataBefore(
  account: string | undefined,
  spreadsheet: string,
  { deletedTabs, filters, losesLines }: MetadataTouched
) {
  const changing =
    filters.length === 0
      ? []
      : yield* search(account, spreadsheet, filters).pipe(
          // A filter may name a tab the batch makes first: whether it is right is Google's to say.
          Effect.catchTag("ServiceRefused", (refused) =>
            refused.status === 400
              ? Effect.succeed(undefined)
              : Effect.fail(refused)
          )
        );
  const placed =
    deletedTabs.length > 0 || losesLines
      ? yield* search(account, spreadsheet, PLACED)
      : [];
  return { changing, placed } satisfies Found;
});

const metadataId = (entry: GoogleThing) => idOf(entry.metadataId);
const placeOf = ({ location }: GoogleThing) =>
  isThing(location) ? location : {};
const isOnLine = (entry: GoogleThing) => isThing(placeOf(entry).dimensionRange);
/** The tab an entry is on, or whose row or column it is on. Google leaves out an id of 0. */
const tabOf = (entry: GoogleThing) => {
  const place = placeOf(entry);
  const { dimensionRange } = place;
  return idOf(isThing(dimensionRange) ? dimensionRange.sheetId : place.sheetId);
};

/** The ids Google names in its replies to one kind of request. */
const repliedIds = (
  replies: readonly GoogleThing[],
  kind: string,
  field: string
) =>
  new Set(
    replies.flatMap((reply) => {
      const said = reply[kind];
      const entries = isThing(said) ? [said[field] ?? []].flat() : [];
      return entries.flatMap((entry) =>
        isThing(entry) ? [metadataId(entry)] : []
      );
    })
  );

/** The entries that went with deleted rows or columns; undefined where Google does not say. */
const goneWithLines = Effect.fnUntraced(function* goneWithLines(
  account: string | undefined,
  spreadsheet: string,
  lines: readonly GoogleThing[]
) {
  if (lines.length === 0) {
    return [];
  }
  // The batch is done by then, so nothing here fails it.
  const left = yield* search(account, spreadsheet, PLACED).pipe(Effect.option);
  if (left._tag === "None") {
    return;
  }
  const still = new Set(left.value.map(metadataId));
  return lines.filter((entry) => !still.has(metadataId(entry)));
});

/** The entries as they were, and in words what is missing among them. */
export const metadataWas = Effect.fnUntraced(function* metadataWas(
  account: string | undefined,
  spreadsheet: string,
  { deletedTabs, filters, losesLines }: MetadataTouched,
  { changing, placed }: Found,
  replies: readonly GoogleThing[]
) {
  if (filters.length === 0 && deletedTabs.length === 0 && !losesLines) {
    return { missing: [] };
  }
  const updated = repliedIds(
    replies,
    "updateDeveloperMetadata",
    "developerMetadata"
  );
  // Google hands these back in the reply itself.
  const deleted = repliedIds(
    replies,
    "deleteDeveloperMetadata",
    "deletedDeveloperMetadata"
  );
  // An entry on a tab, a row or a column was found with those, wherever the batch's own filter looked.
  const seen = new Map(
    [...placed, ...(changing ?? [])].map((entry) => [metadataId(entry), entry])
  );
  const changed = [...seen.values()].filter((entry) =>
    updated.has(metadataId(entry))
  );
  const known = new Set(changed.map(metadataId));
  const unknown = [...updated].filter((id) => !known.has(id));
  const tabs = new Set(deletedTabs.map(String));
  const withLines = yield* goneWithLines(
    account,
    spreadsheet,
    losesLines
      ? placed.filter((entry) => isOnLine(entry) && !tabs.has(tabOf(entry)))
      : []
  );
  const gone = [
    ...placed.filter((entry) => tabs.has(tabOf(entry))),
    ...(withLines ?? []),
  ].filter(
    (entry) => !deleted.has(metadataId(entry)) && !known.has(metadataId(entry))
  );
  const missing = [
    ...(unknown.length === 0
      ? []
      : [
          `how the developer metadata ${unknown.join(", ")} was, for example because an earlier request of the batch made it or moved the cells it was found by`,
        ]),
    ...(withLines === undefined
      ? ["which developer metadata went with the deleted rows or columns"]
      : []),
  ];
  return { developer_metadata: [...changed, ...gone], missing };
});
