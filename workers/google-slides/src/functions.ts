// Every function the worker serves, in one layer, for the worker and its tests.
import { serve } from "iii-effect";

import {
  batchUpdateLive,
  createImageLive,
  createPresentationLive,
  createShapeLive,
  createSlideLive,
  createTableLive,
  deleteObjectLive,
  duplicateObjectLive,
  moveSlidesLive,
  transformObjectLive,
} from "./editing.ts";
import { fileHandlers } from "./files.ts";
import {
  alignTextLive,
  createLineLive,
  createVideoLive,
  groupObjectsLive,
  orderObjectsLive,
  setAltTextLive,
  setBackgroundLive,
  setBulletsLive,
  skipSlideLive,
  ungroupObjectsLive,
} from "./layout.ts";
import {
  getPageLive,
  getPresentationLive,
  getThumbnailLive,
  readPresentationLive,
} from "./reading.ts";
import { describingRoutes, routesLive } from "./routes.ts";
import {
  deleteTextLive,
  insertTextLive,
  replaceTextLive,
  styleTextLive,
  updateNotesLive,
} from "./text.ts";

export const handlers = [
  getPresentationLive,
  readPresentationLive,
  getPageLive,
  getThumbnailLive,
  createPresentationLive,
  batchUpdateLive,
  createSlideLive,
  moveSlidesLive,
  deleteObjectLive,
  duplicateObjectLive,
  transformObjectLive,
  createImageLive,
  createShapeLive,
  createTableLive,
  insertTextLive,
  deleteTextLive,
  replaceTextLive,
  styleTextLive,
  updateNotesLive,
  skipSlideLive,
  setBackgroundLive,
  groupObjectsLive,
  ungroupObjectsLive,
  setAltTextLive,
  orderObjectsLive,
  setBulletsLive,
  alignTextLive,
  createLineLive,
  createVideoLive,
  ...fileHandlers,
  ...routesLive,
  ...describingRoutes,
] as const;

export const functions = serve(...handlers);
