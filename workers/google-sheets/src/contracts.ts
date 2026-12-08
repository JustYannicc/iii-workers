// What the worker offers, as `google-sheets/contracts`: ids, typed input and output, typed failures,
// one module per resource. Every function takes `account`, the name of a connected Google
// account; without it the default account is used, except google-sheets::spreadsheets::read, which then
// asks every account with Sheets turned on.
export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

export {
  DeveloperMetadata,
  getDeveloperMetadata,
  searchDeveloperMetadata,
} from "./contracts/metadata.ts";
export {
  About,
  account,
  Cell,
  Cleared,
  DataFilter,
  DataFilters,
  date_time_render_option,
  DimensionRange,
  Failure,
  GridRange,
  major_dimension,
  MetadataLocationType,
  MetadataLookup,
  MetadataVisibility,
  Range,
  Ranges,
  Rows,
  sheet_id,
  spreadsheet_id,
  Tab,
  Updated,
  UpdatedAll,
  value_input_option,
  value_render_option,
  Values,
  WrittenRows,
} from "./contracts/shared.ts";
export {
  batchUpdateSpreadsheet,
  createSpreadsheet,
  getSpreadsheet,
  getSpreadsheetByDataFilter,
  readSpreadsheet,
} from "./contracts/spreadsheets.ts";
export { addTab, copyTab, deleteTab, renameTab } from "./contracts/tabs.ts";
export {
  appendValues,
  batchClearValues,
  batchClearValuesByDataFilter,
  batchGetValues,
  batchGetValuesByDataFilter,
  batchUpdateValues,
  batchUpdateValuesByDataFilter,
  clearValues,
  getValues,
  updateValues,
} from "./contracts/values.ts";
