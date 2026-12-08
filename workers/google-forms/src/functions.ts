// Every function the worker serves, in one layer, for the worker and its tests.
import { serve } from "iii-effect";

import {
  batchUpdateLive,
  createFormLive,
  getFormLive,
  setPublishSettingsLive,
} from "./forms.ts";
import { getResponseLive, listResponsesLive } from "./responses.ts";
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
  listResponsesLive,
  getResponseLive,
  createWatchLive,
  listWatchesLive,
  renewWatchLive,
  deleteWatchLive
);
