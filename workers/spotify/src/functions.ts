// Every function this worker offers, served together: the worker, its tests and the live proof
// serve the same list.
import { serve } from "iii-effect";

import { approvedLive } from "./approved.ts";
import {
  addPlaylistItemsLive,
  createPlaylistLive,
  describeReplacePlaylistItemsLive,
  getPlaylistLive,
  listPlaylistItemsLive,
  listPlaylistsLive,
  removePlaylistItemsLive,
  removePlaylistLive,
  reorderPlaylistItemsLive,
  replacePlaylistItemsLive,
  searchLive,
  updatePlaylistLive,
} from "./library.ts";
import { listeningLive } from "./listening.ts";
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
  seekLive,
  shuffleLive,
  transferLive,
  volumeLive,
} from "./playback.ts";
import { savedLive } from "./saved.ts";

export const functions = serve(
  searchLive,
  listPlaylistsLive,
  getPlaylistLive,
  createPlaylistLive,
  updatePlaylistLive,
  removePlaylistLive,
  listPlaylistItemsLive,
  addPlaylistItemsLive,
  reorderPlaylistItemsLive,
  replacePlaylistItemsLive,
  describeReplacePlaylistItemsLive,
  removePlaylistItemsLive,
  listDevicesLive,
  getPlaybackLive,
  playLive,
  pauseLive,
  nextLive,
  previousLive,
  seekLive,
  shuffleLive,
  repeatLive,
  volumeLive,
  transferLive,
  getQueueLive,
  addToQueueLive,
  ...savedLive,
  ...listeningLive,
  ...approvedLive
);
