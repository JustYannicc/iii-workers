// Every function of the worker, served; the worker (index.ts) and the tests provide settings.
import { serve } from "iii-effect";

import { fileRoutes } from "./files.ts";
import {
  batchClearValuesByDataFilterLive,
  batchGetValuesByDataFilterLive,
  batchUpdateValuesByDataFilterLive,
} from "./filters.ts";
import { getCellsLive, getStructureLive } from "./inspect.ts";
import {
  getDeveloperMetadataLive,
  searchDeveloperMetadataLive,
} from "./metadata.ts";
import { routes } from "./routes.ts";
import {
  createSpreadsheetLive,
  getSpreadsheetByDataFilterLive,
  getSpreadsheetLive,
  readSpreadsheetLive,
} from "./spreadsheets.ts";
import {
  addTabLive,
  batchUpdateSpreadsheetLive,
  copyTabLive,
  deleteTabLive,
  renameTabLive,
} from "./structure.ts";
import { transferHandlers } from "./transfer.ts";
import {
  appendValuesLive,
  batchClearValuesLive,
  batchGetValuesLive,
  batchUpdateValuesLive,
  clearValuesLive,
  describeAnyFormulaLive,
  getValuesLive,
  updateAnyFormulaLive,
  updateValuesLive,
} from "./values.ts";

export const served = serve(
  readSpreadsheetLive,
  getSpreadsheetLive,
  getSpreadsheetByDataFilterLive,
  getStructureLive,
  getCellsLive,
  createSpreadsheetLive,
  batchUpdateSpreadsheetLive,
  addTabLive,
  renameTabLive,
  deleteTabLive,
  copyTabLive,
  getValuesLive,
  batchGetValuesLive,
  batchGetValuesByDataFilterLive,
  updateValuesLive,
  updateAnyFormulaLive,
  describeAnyFormulaLive,
  batchUpdateValuesLive,
  batchUpdateValuesByDataFilterLive,
  appendValuesLive,
  clearValuesLive,
  batchClearValuesLive,
  batchClearValuesByDataFilterLive,
  getDeveloperMetadataLive,
  searchDeveloperMetadataLive,
  ...routes,
  ...fileRoutes,
  ...transferHandlers
);
