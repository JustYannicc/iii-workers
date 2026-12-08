// Every function the worker serves, in one layer, for the worker and its tests.
import { serve } from "iii-effect";

import { fileHandlers } from "./files.ts";
import {
  batchUpdateLive,
  createFormLive,
  getFormLive,
  prefilledLinkLive,
  setPublishSettingsLive,
} from "./forms.ts";
import {
  createQuestionLive,
  deleteItemLive,
  moveItemLive,
  setSettingsLive,
  updateFormLive,
} from "./items.ts";
import { getResponseLive, listResponsesLive } from "./responses.ts";
import { routesLive } from "./routes.ts";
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
  setPublishSettingsLive,
  prefilledLinkLive,
  updateFormLive,
  setSettingsLive,
  createQuestionLive,
  moveItemLive,
  deleteItemLive,
  listResponsesLive,
  getResponseLive,
  createWatchLive,
  listWatchesLive,
  renewWatchLive,
  deleteWatchLive,
  ...fileHandlers,
  ...routesLive
);
