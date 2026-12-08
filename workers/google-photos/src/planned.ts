// The handlers of what no route reaches yet: each fails with NotOffered, naming what is missing
// and the route planned, so a caller learns of the gap instead of meeting silence. When a route
// is built, the contract stays and only its handler here changes.
import { Effect } from "effect";
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect";

import type { LibraryFailure } from "./library-shapes.ts";
import { note } from "./note.ts";
import {
  createCreation,
  deleteAlbum,
  downloadMedia,
  editLibrary,
  joinSharedAlbum,
  leaveSharedAlbum,
  listLibrary,
  listMemories,
  listMyAlbums,
  listPeople,
  NotOffered,
  orderPrints,
  searchLibrary,
  share,
  trashLibrary,
  updateLibrary,
  updateMyAlbum,
  updateSettings,
  uploadItems,
} from "./planned-contracts.ts";

const BROWSER =
  "iii's browser worker on photos.google.com, with the account signed in to Google in its profile (a person signs in there once; nothing here signs in)";

const refuse = <I, O>(
  contract: FunctionSpec<I, O, NotOffered | typeof LibraryFailure.Type>,
  capability: string,
  route = BROWSER,
  why: "not_in_api" | "needs_connect" = "not_in_api"
) =>
  implement(contract, () =>
    note({ planned: contract.id }).pipe(
      Effect.andThen(Effect.fail(new NotOffered({ capability, route, why })))
    )
  );

export const plannedLive = [
  refuse(
    listLibrary,
    "browsing a person's whole library",
    `${BROWSER}; or a Google Takeout export the person starts`
  ),
  refuse(
    searchLibrary,
    "searching a person's library by people, places, things or text"
  ),
  refuse(
    trashLibrary,
    "moving a person's photos to the trash or restoring them"
  ),
  refuse(
    updateLibrary,
    "favouriting or archiving a person's photos, or changing their date, time or location"
  ),
  refuse(
    editLibrary,
    "editing a photo or video (crop, rotate, filters, Magic Eraser)"
  ),
  refuse(
    listMyAlbums,
    "seeing a person's own albums and the albums shared with them"
  ),
  refuse(
    updateMyAlbum,
    "changing a person's own albums (the Library API changes only albums this app made)"
  ),
  refuse(
    deleteAlbum,
    "deleting an album (the Library API deletes none, not even this app's)"
  ),
  refuse(
    share,
    "sharing photos or albums (Google took sharing out of the Library API on 31 March 2025)"
  ),
  refuse(
    joinSharedAlbum,
    "joining a shared album (taken out of the Library API on 31 March 2025)"
  ),
  refuse(
    leaveSharedAlbum,
    "leaving a shared album (taken out of the Library API on 31 March 2025)"
  ),
  refuse(listPeople, "the people and pets Google Photos recognises"),
  refuse(listMemories, "memories and highlights"),
  refuse(createCreation, "making collages, animations and highlight videos"),
  refuse(orderPrints, "ordering prints and photo books"),
  refuse(
    updateSettings,
    "Google Photos settings such as partner sharing, face groups and memories"
  ),
  refuse(
    downloadMedia,
    "downloading a photo or video",
    "bytes from base_url on lh3.googleusercontent.com, an origin of its own; connect's files change carries bytes from a service's one origin only",
    "needs_connect"
  ),
  refuse(
    uploadItems,
    "uploading photos or videos",
    "a raw-bytes upload with X-Goog-Upload headers, then mediaItems.batchCreate; connect's files change carries bytes but not per-request headers",
    "needs_connect"
  ),
];
