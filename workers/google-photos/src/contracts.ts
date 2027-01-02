/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used.
//
// A person's photos are reached by picking: google-photos::sessions::create gives a link, the person
// opens it and picks in Google's own page, google-photos::sessions::get says when they are done, and
// google-photos::media::list reads what they picked.
import { Id } from "connect/service";
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { contracts as asLibrary } from "./library-contracts.ts";
import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "connect/service";

/** What any Photos function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

const SessionId = Id.annotate({
  description:
    "A picking session's id, as google-photos::sessions::create answers it.",
});

const Seconds = Schema.NullOr(Schema.Finite);

/** A picking session: the link a person opens, and whether they have picked. */
export const Session = Schema.Struct({
  expires_at: Schema.NullOr(Schema.String).annotate({
    description: "When the session, and access to what was picked in it, ends.",
  }),
  id: Schema.String,
  picked: Schema.Boolean.annotate({
    description:
      "The person has picked and pressed Done: google-photos::media::list reads what they picked.",
  }),
  picker_link: Schema.String.annotate({
    description:
      "The page the person opens, signed in to the same Google account, to pick. It cannot be shown in a frame. Adding /autoclose closes the page once they are done.",
  }),
  poll_every_seconds: Seconds.annotate({
    description:
      "How often Google asks to be polled with google-photos::sessions::get until picked; null once picked.",
  }),
  stop_polling_after_seconds: Seconds.annotate({
    description: "When to give up polling; null once picked. 0 means stop now.",
  }),
});
export type Session = typeof Session.Type;

/**
 * One photo or video the person picked. Google's base URL for its bytes is left out: whoever holds
 * one may be able to fetch them, so it is treated as a credential, never handed on.
 */
export const PickedItem = Schema.Struct({
  created_at: Schema.NullOr(Schema.String).annotate({
    description: "When the photo or video was taken, not uploaded.",
  }),
  filename: Schema.NullOr(Schema.String),
  height: Schema.NullOr(Schema.Int),
  id: Schema.String.annotate({
    description: "The item's id, the same across sessions.",
  }),
  mime_type: Schema.NullOr(Schema.String),
  type: Schema.String.annotate({ description: "PHOTO or VIDEO." }),
  width: Schema.NullOr(Schema.Int),
});
export type PickedItem = typeof PickedItem.Type;

export const createSession = defineFunction({
  title: "Start picking photos",
  // Nothing in the library changes and nothing is shared until the person picks in Google's own
  // page. But it makes a session on Google's side, and Google limits how many a person may have,
  // so it is not read-only: a view or a loop must not make them unattended.
  ...writes,
  description:
    "Starts picking photos or videos from a Google Photos account: answers a link for the person to open and pick in. Poll google-photos::sessions::get until picked, then read them with google-photos::media::list.",
  error: Failure,
  id: "google-photos::sessions::create",
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      max_items: Schema.optionalKey(
        Schema.Int.check(
          Schema.isBetween({ maximum: 2000, minimum: 1 })
        ).annotate({
          description: "Most items the person may pick, 2000 unless given.",
        })
      ),
    })
  ),
  output: Session,
});

export const getSession = defineFunction({
  title: "Check whether photos were picked",
  ...reads,
  description:
    "Reads a picking session: whether the person has picked yet, and how often to ask again.",
  error: Failure,
  id: "google-photos::sessions::get",
  input: Schema.Struct({ account, id: SessionId }),
  output: Session,
});

export const deleteSession = defineFunction({
  title: "End picking photos",
  // It deletes, so it is marked as a write; what it ends is only this app's access to what the
  // person picked, and nothing in their library.
  ...writes,
  description:
    "Ends a picking session, and with it access to what was picked in it. Google asks apps to end each session once they have read it.",
  error: Failure,
  id: "google-photos::sessions::delete",
  keeps:
    "The person's photos stay as they are, and they can pick them again in a new session.",
  onBehalf: "nobody_else",
  input: takesOnly(Schema.Struct({ account, id: SessionId })),
  output: Schema.Struct({ id: Schema.String }),
});

export const listMedia = defineFunction({
  title: "List the photos picked",
  ...reads,
  description:
    "Lists the photos and videos a person picked in a session: kind, type, file name, when taken and size; not the bytes nor where they are (google-photos::media::download). Fails with ServiceRefused (400, code FAILED_PRECONDITION) while they are still picking.",
  error: Failure,
  id: "google-photos::media::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        { description: "Most items to return, 50 unless given." }
      )
    ),
    page_token: Schema.optionalKey(Schema.String),
    session_id: SessionId,
  }),
  output: Schema.Struct({
    items: Schema.Array(PickedItem),
    next_page_token: Schema.NullOr(Schema.String).annotate({
      description:
        "Pass as page_token to read the next page; null on the last page.",
    }),
  }),
});

export {
  addAlbumItems,
  addEnrichment,
  createAlbum,
  describeAddAlbumItems,
  describeAddEnrichment,
  describeRemoveAlbumItems,
  describeUpdateAlbum,
  Enrichment,
  getAlbum,
  listAlbums,
  removeAlbumItems,
  updateAlbum,
} from "./album-contracts.ts";
export {
  batchGetLibraryItems,
  describeUpdateLibraryItem,
  getLibraryItem,
  listLibraryItems,
  searchLibraryItems,
  updateLibraryItem,
} from "./item-contracts.ts";
export {
  Album,
  LibraryFailure,
  LibraryItem,
  NotAsApproved,
} from "./library-shapes.ts";
export {
  createCreation,
  deleteAlbum,
  describeDeleteAlbum,
  describeJoinSharedAlbum,
  describeLeaveSharedAlbum,
  describeOrderPrints,
  describeShare,
  describeUpdateMyAlbum,
  describeUpdateSettings,
  editLibrary,
  joinSharedAlbum,
  leaveSharedAlbum,
  listMemories,
  listMyAlbums,
  listPeople,
  NotOffered,
  orderPrints,
  share,
  trashLibrary,
  updateLibrary,
  updateMyAlbum,
  updateSettings,
} from "./planned-contracts.ts";
export {
  downloadMedia,
  MediaUnavailable,
  viewMedia,
} from "./media-contract.ts";
export { listExports, readExport } from "./export-contracts.ts";
export { UnreadableArchive } from "./unreadable-archive.ts";

// google-photos as a library behind the photos layer: the backend contract's functions, under
// google-photos::photos::*. Internal: callers use photos::*.

export const {
  add: libraryAdd,
  addToAlbum: libraryAddToAlbum,
  createAlbum: libraryCreateAlbum,
  get: libraryGet,
  list: libraryList,
  listAlbums: libraryListAlbums,
  removeFromAlbum: libraryRemoveFromAlbum,
  search: librarySearch,
  version: libraryVersion,
  view: libraryView,
} = asLibrary;
