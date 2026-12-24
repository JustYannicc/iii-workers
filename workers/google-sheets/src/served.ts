// Every function of the worker, served; the worker (index.ts) and the tests provide settings.
import { serve } from "iii-effect";

import { describing } from "./describing.ts";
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
import { changeProtectionLive } from "./protection.ts";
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
  copyAnyTabLive,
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
  getValuesLive,
  updateAnyFormulaLive,
  updateValuesLive,
} from "./values.ts";

export const handlers = [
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
  copyAnyTabLive,
  copyTabLive,
  getValuesLive,
  batchGetValuesLive,
  batchGetValuesByDataFilterLive,
  updateValuesLive,
  updateAnyFormulaLive,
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
  ...transferHandlers,
  changeProtectionLive,
  ...describing,
] as const;

export const served = serve(...handlers);
