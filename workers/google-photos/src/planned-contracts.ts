import { Id } from "connect/service";
// What a person can do in Google Photos that no route reaches yet. Each has its contract already,
// with the input and output it will keep, so a caller's code does not change the day its route
// is built; today it fails with NotOffered, naming what is missing and the route planned.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval";

import {
  Album,
  libraryAccount as account,
  LibraryFailure as Failure,
  LibraryItem,
  NextPage,
  PageToken,
} from "./library-shapes.ts";
import { service } from "./service.ts";

/** The function's route is not built: Google's API lacks it, or connect cannot carry it yet. */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  route: Schema.String,
  why: Schema.Literals(["not_in_api", "needs_connect"]),
}) {
  override get message() {
    return this.why === "not_in_api"
      ? `Google's API does not offer ${this.capability}; planned route: ${this.route}.`
      : `${this.capability} waits on connect: ${this.route}.`;
  }
}

const planned = (description: string) => ({
  description: `${description} Not built yet: fails with NotOffered, which names the planned route.`,
  error: Schema.Union([Failure, NotOffered]),
});

/** Why a write refuses today (person-approval's `refusing` logs it). */
const REFUSES =
  "No route reaches it yet: Google's API does not offer it, so it fails with NotOffered naming the planned route (Google Photos' own pages, through web-sessions).";

/** A write to the person's own library: it reaches nobody else, and refuses while no route reaches it. */
const ownWrite = (refuses = REFUSES) => ({
  ...writes,
  onBehalf: "nobody_else" as const,
  refuses,
});

/**
 * A write in the person's name that reaches other people (`sends`) or spends their money
 * (`spends`): it runs only on the person's approval of exactly that call, once, and refuses
 * before it would ask while no route reaches it.
 */
const inTheirName = (onBehalf: "sends" | "spends", id: string) => ({
  ...writes,
  approvalDescribe: describeId({ id }),
  error: Schema.Union([Failure, NotOffered, NeedsPersonApproval]),
  id,
  onBehalf,
  refuses: REFUSES,
});

const Limit = (most: number) =>
  Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: most, minimum: 1 }))
  );
// The person's own items and albums are named by the ids their own lists answer; the
// Library API's ids reach only what this app made, so the two are kept apart.
const OwnItemId = Id.annotate({
  description:
    "An item of the person's library, by Google Photos' own id, as photos.google.com lists it in a signed-in web session, the planned route (not a photos::* id, which starts with the library's name).",
});
const OwnItemIds = Schema.Array(OwnItemId).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(50)
);
const OwnAlbumId = Id.annotate({
  description:
    "An album of the person's, as google-photos::my-albums::list answers it; that list includes the albums this app made.",
});

/** At least one of `keys` is given. */
const someOf = (keys: readonly string[], expected: string) =>
  Schema.makeFilter(
    (input: object) => keys.some((key) => Object.hasOwn(input, key)),
    { expected }
  );
const Email = Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u));
const Count = Schema.Struct({ count: Schema.Int });

/** A file in iii's storage worker, where bytes go so media and other workers can read them. */
const StoredFile = Schema.Struct({
  bucket: Schema.String,
  bytes: Schema.Int,
  content_type: Schema.String,
  key: Schema.String,
});

export const trashLibrary = defineFunction({
  ...ownWrite(),
  ...planned(
    "Moves photos and videos of a person's library to the trash, or restores them from it."
  ),
  id: "google-photos::library::trash",
  input: Schema.Struct({
    account,
    item_ids: OwnItemIds,
    restore: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Restore instead of trashing." })
    ),
  }),
  output: Count,
});

export const updateLibrary = defineFunction({
  ...ownWrite(),
  ...planned(
    "Favourites or archives items of a person's library, or changes when or where they were taken. Only what is given changes."
  ),
  id: "google-photos::library::update",
  input: Schema.Struct({
    account,
    archived: Schema.optionalKey(Schema.Boolean),
    favorite: Schema.optionalKey(Schema.Boolean),
    item_ids: OwnItemIds,
    location: Schema.optionalKey(
      Schema.Struct({
        latitude: Schema.Finite.check(
          Schema.isBetween({ maximum: 90, minimum: -90 })
        ),
        longitude: Schema.Finite.check(
          Schema.isBetween({ maximum: 180, minimum: -180 })
        ),
        name: Schema.optionalKey(Schema.String),
      })
    ),
    taken_at: Schema.optionalKey(
      Schema.String.annotate({ description: "An RFC 3339 time." })
    ),
  }).check(
    someOf(
      ["archived", "favorite", "location", "taken_at"],
      "something to change"
    )
  ),
  output: Count,
});

const Fraction = Schema.Finite.check(
  Schema.isBetween({ maximum: 1, minimum: 0 })
);

export const editLibrary = defineFunction({
  ...ownWrite(),
  ...planned(
    "Edits one photo of a person's library: rotate, crop, a filter; Google keeps the original."
  ),
  id: "google-photos::library::edit",
  input: Schema.Struct({
    account,
    crop: Schema.optionalKey(
      Schema.Struct({
        bottom: Fraction,
        left: Fraction,
        right: Fraction,
        top: Fraction,
      }).annotate({
        description: "Edges as fractions of the width and height.",
      })
    ),
    filter: Schema.optionalKey(
      Schema.String.annotate({ description: "A filter's name, such as Vivid." })
    ),
    item_id: OwnItemId,
    rotate: Schema.optionalKey(Schema.Literals([90, 180, 270])),
  }),
  output: LibraryItem,
});

export const listMyAlbums = defineFunction({
  ...reads,
  ...planned(
    "Lists a person's own albums, or the albums shared with them, not only those this app made."
  ),
  id: "google-photos::my-albums::list",
  input: Schema.Struct({
    account,
    limit: Limit(50),
    page_token: PageToken,
    shared: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: "Albums shared with the person instead of their own.",
      })
    ),
  }),
  output: Schema.Struct({
    albums: Schema.Array(Album),
    next_page_token: NextPage,
  }),
});

export const updateMyAlbum = defineFunction({
  ...inTheirName("sends", "google-photos::my-albums::update"),
  description: planned(
    "Changes one of a person's own albums: renames it, adds or removes their photos. Only what is given changes. An album the person shares shows the change to its members: runs only on the person's approval of exactly this call."
  ).description,
  input: Schema.Struct({
    account,
    add_item_ids: Schema.optionalKey(OwnItemIds),
    id: OwnAlbumId,
    remove_item_ids: Schema.optionalKey(OwnItemIds),
    title: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(500))),
  }).check(
    someOf(["add_item_ids", "remove_item_ids", "title"], "something to change")
  ),
  output: Album,
});

export const deleteAlbum = defineFunction({
  ...inTheirName("sends", "google-photos::albums::delete"),
  description: planned(
    "Deletes an album of the person's, one this app made among them; its photos stay in the library. An album the person shares is gone for its members too: runs only on the person's approval of exactly this call."
  ).description,
  input: Schema.Struct({ account, id: OwnAlbumId }),
  output: Schema.Struct({ id: Schema.String }),
});

export const share = defineFunction({
  ...inTheirName("sends", "google-photos::sharing::share"),
  description: planned(
    "Shares photos or an album: by link, or with people by email. Reaches other people: runs only on the person's approval of exactly this call."
  ).description,
  input: Schema.Struct({
    account,
    album_id: Schema.optionalKey(OwnAlbumId),
    item_ids: Schema.optionalKey(OwnItemIds),
    link: Schema.optionalKey(
      Schema.Boolean.annotate({ description: "Make a link anyone can open." })
    ),
    with: Schema.optionalKey(Schema.Array(Email)),
  }).check(
    Schema.makeFilter(
      (input: {
        readonly album_id?: string;
        readonly item_ids?: readonly string[];
      }) => (input.album_id === undefined) !== (input.item_ids === undefined),
      { expected: "an album_id or item_ids, not both" }
    ),
    // Someone to share with: a link that is turned on, or at least one person.
    Schema.makeFilter(
      (input: { readonly link?: boolean; readonly with?: readonly string[] }) =>
        input.link === true || (input.with?.length ?? 0) > 0,
      { expected: "link: true, people to share with, or both" }
    )
  ),
  output: Schema.Struct({
    link: Schema.NullOr(Schema.String),
    shared_with: Schema.Array(Schema.String),
  }),
});

export const joinSharedAlbum = defineFunction({
  ...inTheirName("sends", "google-photos::shared-albums::join"),
  description: planned(
    "Joins an album shared with the person, by its share link. Its owner and members see the person join: runs only on the person's approval of exactly this call."
  ).description,
  input: Schema.Struct({
    account,
    link: Schema.String.check(Schema.isPattern(/^https:\/\//u)),
  }),
  output: Album,
});

export const leaveSharedAlbum = defineFunction({
  ...inTheirName("sends", "google-photos::shared-albums::leave"),
  description: planned(
    "Leaves an album shared with the person. Its owner and members see the person leave: runs only on the person's approval of exactly this call."
  ).description,
  input: Schema.Struct({ account, id: OwnAlbumId }),
  output: Schema.Struct({ id: Schema.String }),
});

export const listPeople = defineFunction({
  ...reads,
  ...planned(
    "Lists the people and pets Google Photos recognises in a person's library, with the names they gave."
  ),
  id: "google-photos::people::list",
  input: Schema.Struct({ account, limit: Limit(100), page_token: PageToken }),
  output: Schema.Struct({
    next_page_token: NextPage,
    people: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        kind: Schema.Literals(["person", "pet"]),
        name: Schema.NullOr(Schema.String),
      })
    ),
  }),
});

export const listMemories = defineFunction({
  ...reads,
  ...planned("Lists a person's memories and highlights, with their items."),
  id: "google-photos::memories::list",
  input: Schema.Struct({ account, limit: Limit(50), page_token: PageToken }),
  output: Schema.Struct({
    memories: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        item_ids: Schema.Array(Schema.String),
        title: Schema.NullOr(Schema.String),
      })
    ),
    next_page_token: NextPage,
  }),
});

export const createCreation = defineFunction({
  ...ownWrite(),
  ...planned(
    "Makes a collage, an animation or a highlight video from items of a person's library."
  ),
  id: "google-photos::creations::create",
  input: Schema.Struct({
    account,
    item_ids: Schema.Array(OwnItemId).check(
      Schema.isMinLength(2),
      Schema.isMaxLength(50)
    ),
    kind: Schema.Literals(["collage", "animation", "highlight_video"]),
  }),
  output: LibraryItem,
});

export const orderPrints = defineFunction({
  ...inTheirName("spends", "google-photos::prints::order"),
  description: planned(
    "Orders prints, a photo book or a canvas of items of a person's library, paid by their Google account. Spends money: runs only on the person's approval of exactly this call, at most max_total."
  ).description,
  input: Schema.Struct({
    account,
    item_ids: OwnItemIds,
    max_total: Schema.Struct({
      amount: Schema.Int.check(Schema.isGreaterThan(0)).annotate({
        description: "In the currency's smallest unit, such as cents.",
      }),
      currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/u)).annotate({
        description: "ISO 4217, such as EUR.",
      }),
    }).annotate({
      description:
        "The most the person agrees to pay, shipping and tax included; an order that would cost more is refused.",
    }),
    product: Schema.Literals(["prints", "photo_book", "canvas"]),
    size: Schema.optionalKey(
      Schema.String.annotate({
        description: "As the store names it, such as 4x6.",
      })
    ),
  }),
  output: Schema.Struct({ order_id: Schema.String }),
});

export const updateSettings = defineFunction({
  ...inTheirName("sends", "google-photos::settings::update"),
  description: planned(
    "Changes a person's Google Photos settings: partner sharing, face groups, memories. Only what is given changes. As a call can invite a partner, who is another person, every call runs only on the person's approval of exactly that call."
  ).description,
  input: Schema.Struct({
    account,
    face_groups: Schema.optionalKey(Schema.Boolean),
    memories: Schema.optionalKey(Schema.Boolean),
    partner: Schema.optionalKey(
      Schema.NullOr(Email).annotate({
        description: "Share the library with this partner; null stops sharing.",
      })
    ),
  }).check(
    someOf(["face_groups", "memories", "partner"], "a setting to change")
  ),
  output: Schema.Struct({ done: Schema.Boolean }),
});

export const downloadMedia = defineFunction({
  // Writes a copy of the person's own photo into iii's storage: it reaches nobody else.
  ...ownWrite(
    "Its bytes are on lh3.googleusercontent.com, an origin of its own, and connect carries files only to and from a service's one origin, so it fails with NotOffered naming what it waits on."
  ),
  ...planned(
    "Puts the bytes of a picked photo or video into iii's storage worker, for media or any other worker to read."
  ),
  id: "google-photos::media::download",
  input: Schema.Struct({
    // The Picker's own account field: a picked item's bytes answer the Picker's token.
    account: service.account,
    id: Schema.String.check(Schema.isMinLength(1)).annotate({
      description:
        "The item's id, as google-photos::media::list answers it, or google-photos::library-items::* for an item this app uploaded.",
    }),
    session_id: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "The picking session a picked item came from; its bytes are reached through it.",
      })
    ),
    source: Schema.Literals(["picked", "library"]).annotate({
      description:
        "picked for an item from google-photos::media::list, library for one this app uploaded: each answers to its own service's token.",
    }),
    type: Schema.Literals(["PHOTO", "VIDEO"]).annotate({
      description: "Google sends a video's bytes only when asked for a video.",
    }),
    height: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
    width: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  }),
  output: StoredFile,
});

/** What approval-gate shows the person for a held call of each write in their name. */
export const describeShare = describeContract(share);
export const describeOrderPrints = describeContract(orderPrints);
export const describeUpdateSettings = describeContract(updateSettings);
export const describeJoinSharedAlbum = describeContract(joinSharedAlbum);
export const describeUpdateMyAlbum = describeContract(updateMyAlbum);
export const describeDeleteAlbum = describeContract(deleteAlbum);
export const describeLeaveSharedAlbum = describeContract(leaveSharedAlbum);
