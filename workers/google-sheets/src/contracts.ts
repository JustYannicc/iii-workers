// What the worker offers, as `google-sheets/contracts`: ids, typed input and output, typed failures,
// one module per resource. Every function takes `account`, the name of a connected Google
// account; without it the default account is used, except google-sheets::spreadsheets::read, which then
// asks every account with Sheets turned on.
export { ServiceRefused, UnexpectedAnswer } from "connect/service";
export { NotWhatWasApproved } from "google-suite/asking";
export { NeedsPersonApproval } from "person-approval/contract";

export { CellInfo, getCells } from "./contracts/cells.ts";
export {
  addComment,
  describeAddComment,
  copySpreadsheet,
  describeCopySpreadsheet,
  emailSpreadsheet,
  describeEmailSpreadsheet,
  importSpreadsheet,
  insertFileChip,
  listComments,
  listVersions,
  moveSpreadsheet,
  shareSpreadsheet,
  describeShareSpreadsheet,
  trashSpreadsheet,
} from "./contracts/files.ts";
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
  getStructure,
  readSpreadsheet,
} from "./contracts/spreadsheets.ts";
export {
  askGemini,
  describeAskGemini,
  cellHistory,
  createTimeline,
  getActivity,
  installAddOn,
  describeInstallAddOn,
  checkSpelling,
  createNamedFunction,
  createScript,
  exportSpreadsheet,
  extractChips,
  insertDrawing,
  insertImage,
  linkForm,
  describeLinkForm,
  listNamedFunctions,
  nameVersion,
  NotOffered,
  publishSpreadsheet,
  describePublishSpreadsheet,
  restoreVersion,
  describeRestoreVersion,
  setNotifications,
} from "./contracts/routes.ts";
export {
  changeProtection,
  describeChangeProtection,
} from "./contracts/protection.ts";
export {
  addTab,
  copyAnyTab,
  copyTab,
  deleteTab,
  describeCopyAnyTab,
  renameTab,
} from "./contracts/tabs.ts";
export {
  appendValues,
  batchClearValues,
  batchClearValuesByDataFilter,
  batchGetValues,
  batchGetValuesByDataFilter,
  batchUpdateValues,
  batchUpdateValuesByDataFilter,
  clearValues,
  describeAnyFormula,
  getValues,
  updateAnyFormula,
  updateValues,
} from "./contracts/values.ts";
