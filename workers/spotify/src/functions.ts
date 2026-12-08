// Every function this worker offers, served together: the worker, its tests and the live proof
// serve the same list.
import { serve } from "iii-effect";

import {
  addPlaylistItemsLive,
  createPlaylistLive,
  getPlaylistLive,
  listPlaylistItemsLive,
  listPlaylistsLive,
  removePlaylistItemsLive,
  removePlaylistLive,
  reorderPlaylistItemsLive,
  replacePlaylistItemsLive,
  searchLive,
} from "./library.ts";
import {
  addToQueueLive,
  getPlaybackLive,
  getQueueLive,
  listDevicesLive,
  nextLive,
  pauseLive,
  playLive,
  previousLive,
  repeatLive,
  shuffleLive,
  transferLive,
  volumeLive,
} from "./playback.ts";

export const functions = serve(
  searchLive,
  listPlaylistsLive,
  getPlaylistLive,
  createPlaylistLive,
  removePlaylistLive,
  listPlaylistItemsLive,
  addPlaylistItemsLive,
  reorderPlaylistItemsLive,
  replacePlaylistItemsLive,
  removePlaylistItemsLive,
  listDevicesLive,
  getPlaybackLive,
  playLive,
  pauseLive,
  nextLive,
  previousLive,
  shuffleLive,
  repeatLive,
  volumeLive,
  transferLive,
  getQueueLive,
  addToQueueLive
);
