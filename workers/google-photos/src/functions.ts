// Every function the worker serves, in one layer the worker and its tests share: the Picker for
// a person's own photos, the Library for what this app made.
import { serve } from "iii-effect";

import {
  addAlbumItemsLive,
  addEnrichmentLive,
  albumLines,
  createAlbumLive,
  getAlbumLive,
  listAlbumsLive,
  removeAlbumItemsLive,
  updateAlbumLive,
} from "./albums.ts";
import { readExportLive } from "./export-read.ts";
import { listExportsLive } from "./exports.ts";
import { libraryBackend } from "./library-backend.ts";
import {
  batchGetLibraryItemsLive,
  describeUpdateLibraryItemLive,
  getLibraryItemLive,
  listLibraryItemsLive,
  searchLibraryItemsLive,
  updateLibraryItemLive,
} from "./library-items.ts";
import { downloadMediaLive } from "./media-download.ts";
import { viewMediaLive } from "./media-view.ts";
import {
  createSessionLive,
  deleteSessionLive,
  getSessionLive,
  listMediaLive,
} from "./picker.ts";
import { plannedLive } from "./planned.ts";

export const functions = serve(
  createSessionLive,
  getSessionLive,
  deleteSessionLive,
  listMediaLive,
  downloadMediaLive,
  viewMediaLive,
  createAlbumLive,
  getAlbumLive,
  listAlbumsLive,
  updateAlbumLive,
  addEnrichmentLive,
  addAlbumItemsLive,
  removeAlbumItemsLive,
  getLibraryItemLive,
  batchGetLibraryItemsLive,
  listLibraryItemsLive,
  searchLibraryItemsLive,
  updateLibraryItemLive,
  describeUpdateLibraryItemLive,
  ...albumLines,
  listExportsLive,
  readExportLive,
  // google-photos as a library behind the photos layer.
  ...libraryBackend,
  ...plannedLive
);
