// Every function the worker serves, in one layer, for the worker and its tests.
import { serve } from "iii-effect";

import { createFormLive } from "./create.ts";
import { fileHandlers } from "./files.ts";
import {
  batchUpdateAnyLive,
  batchUpdateLive,
  describeBatchUpdateAnyLive,
  describePublishLive,
  getFormLive,
  prefilledLinkLive,
  setPublishSettingsLive,
} from "./forms.ts";
import {
  createQuestionLive,
  deleteItemLive,
  describeDeleteItemLive,
  moveItemLive,
  setSettingsLive,
  updateFormLive,
} from "./items.ts";
import { getResponseLive, listResponsesLive } from "./responses.ts";
import { plannedLines, routesLive } from "./routes.ts";
import {
  createWatchLive,
  deleteWatchLive,
  listWatchesLive,
  renewWatchLive,
} from "./watches.ts";

export const functions = serve(
  getFormLive,
  createFormLive,
  batchUpdateLive,
  batchUpdateAnyLive,
  describeBatchUpdateAnyLive,
  setPublishSettingsLive,
  describePublishLive,
  prefilledLinkLive,
  updateFormLive,
  setSettingsLive,
  createQuestionLive,
  moveItemLive,
  deleteItemLive,
  describeDeleteItemLive,
  listResponsesLive,
  getResponseLive,
  createWatchLive,
  listWatchesLive,
  renewWatchLive,
  deleteWatchLive,
  ...fileHandlers,
  ...routesLive,
  ...plannedLines
);
