// Every function the worker serves, with the warm-up memory its searches share.
import { Layer } from "effect";
import { serve } from "iii-effect";

import {
  createPeopleLive,
  createPersonLive,
  deletePeopleLive,
  deletePersonLive,
  describeDeletePeopleLive,
  describeDeletePersonLive,
  updatePeopleLive,
  updatePersonLive,
} from "./changes.ts";
import { listDirectoryLive, searchDirectoryLive } from "./directory.ts";
import { findDuplicatesLive } from "./duplicates.ts";
import { exportPeopleLive, importPeopleLive } from "./files.ts";
import {
  createGroupLive,
  deleteGroupLive,
  describeDeleteGroupLive,
  getGroupLive,
  getGroupsLive,
  listGroupsLive,
  modifyMembersLive,
  updateGroupLive,
} from "./groups.ts";
import { describeMergePeopleLive, mergePeopleLive } from "./merge.ts";
import { copyOtherContactLive, listOtherContactsLive } from "./others.ts";
import {
  getPeopleLive,
  getPersonLive,
  listPeopleLive,
  searchPeopleLive,
} from "./people.ts";
import {
  deletePhotoLive,
  describeDeletePhotoLive,
  describeReplacePhotoLive,
  replacePhotoLive,
  updatePhotoLive,
} from "./photos.ts";
import { plannedLive } from "./planned.ts";
import { SearchCache } from "./search-cache.ts";
import { WarmedUp } from "./warm-up.ts";

export const implementations = [
  searchPeopleLive,
  getPersonLive,
  getPeopleLive,
  listPeopleLive,
  createPersonLive,
  createPeopleLive,
  updatePersonLive,
  updatePeopleLive,
  deletePersonLive,
  describeDeletePersonLive,
  deletePeopleLive,
  describeDeletePeopleLive,
  updatePhotoLive,
  replacePhotoLive,
  describeReplacePhotoLive,
  deletePhotoLive,
  describeDeletePhotoLive,
  listGroupsLive,
  getGroupLive,
  getGroupsLive,
  createGroupLive,
  updateGroupLive,
  deleteGroupLive,
  describeDeleteGroupLive,
  modifyMembersLive,
  listOtherContactsLive,
  copyOtherContactLive,
  searchDirectoryLive,
  listDirectoryLive,
  findDuplicatesLive,
  mergePeopleLive,
  describeMergePeopleLive,
  exportPeopleLive,
  importPeopleLive,
  ...plannedLive,
] as const;

/** The functions on a worker, each process with its own warm-up memory. */
export const served = serve(...implementations).pipe(
  Layer.provide(WarmedUp.layer),
  Layer.provide(SearchCache.layer)
);
