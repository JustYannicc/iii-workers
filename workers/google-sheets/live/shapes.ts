// The fake's tabs and developer metadata in the shapes Google answers them, leaving out what is
// 0 as Google does.
import type { Metadata, Tab } from "./book.ts";

/** A tab's SheetProperties, leaving out what is 0, as Google does. */
export const propertiesOf = (found: Tab, index: number) => ({
  gridProperties: { columnCount: found.columns, rowCount: found.rows },
  sheetType: "GRID",
  title: found.title,
  ...(index === 0 ? {} : { index }),
  ...(found.sheetId === 0 ? {} : { sheetId: found.sheetId }),
});

const locationOf = (entry: Metadata) => {
  if (entry.sheetId === undefined) {
    return { locationType: "SPREADSHEET", spreadsheet: true };
  }
  const sheet = entry.sheetId === 0 ? {} : { sheetId: entry.sheetId };
  if (entry.dimension === undefined) {
    return { locationType: "SHEET", ...sheet };
  }
  return {
    dimensionRange: {
      dimension: entry.dimension,
      endIndex: (entry.index ?? 0) + 1,
      ...sheet,
      ...(entry.index === 0 ? {} : { startIndex: entry.index }),
    },
    locationType: entry.dimension === "ROWS" ? "ROW" : "COLUMN",
  };
};

/** A DeveloperMetadata as Google answers it. */
export const metadataOf = (entry: Metadata) => ({
  location: locationOf(entry),
  metadataId: entry.metadataId,
  metadataKey: entry.metadataKey,
  ...(entry.metadataValue === undefined
    ? {}
    : { metadataValue: entry.metadataValue }),
  visibility: entry.visibility,
});
