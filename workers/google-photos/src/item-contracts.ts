import { Id } from "connect/service";
// Media items this app uploaded to a person's Google Photos, through the Library API (service
// google-photos-library). Since Google's 2025 change an app sees only the items it uploaded itself; a
// person's own photos are reached by picking (google-photos::sessions::create).
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { asked } from "person-approval/line";

import { updateItemLine } from "./change-lines.ts";
import {
  AlbumId,
  ItemId,
  libraryAccount as account,
  LibraryFailure as Failure,
  LibraryItem,
  NextPage,
  PageToken,
  NotAsApproved,
  theItem,
} from "./library-shapes.ts";

const Page = Schema.Struct({
  items: Schema.Array(LibraryItem),
  next_page_token: NextPage,
});

const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u)
).annotate({ description: "A day, such as 2026-07-14." });

/** Google's content categories, which search may include or exclude. */
export const CATEGORIES = [
  "ANIMALS",
  "ARTS",
  "BIRTHDAYS",
  "CITYSCAPES",
  "CRAFTS",
  "DOCUMENTS",
  "FASHION",
  "FLOWERS",
  "FOOD",
  "GARDENS",
  "HOLIDAYS",
  "HOUSES",
  "LANDMARKS",
  "LANDSCAPES",
  "NIGHT",
  "PEOPLE",
  "PERFORMANCES",
  "PETS",
  "RECEIPTS",
  "SCREENSHOTS",
  "SELFIES",
  "SPORT",
  "TRAVEL",
  "UTILITY",
  "WEDDINGS",
  "WHITEBOARDS",
] as const;
const Categories = Schema.optionalKey(
  Schema.Array(Schema.Literals(CATEGORIES)).check(Schema.isMaxLength(10))
);

export const getLibraryItem = defineFunction({
  title: "Show a photo added here",
  ...reads,
  description:
    "Reads one media item this app uploaded: type, file name, when taken, size and description; not the bytes nor where they are.",
  error: Failure,
  id: "google-photos::library-items::get",
  input: Schema.Struct({ account, id: ItemId }),
  output: LibraryItem,
});

export const batchGetLibraryItems = defineFunction({
  title: "Show several photos added here",
  ...reads,
  description:
    "Reads up to 50 media items this app uploaded at once; each answers its item, or why it could not be read.",
  error: Failure,
  id: "google-photos::library-items::batch-get",
  input: Schema.Struct({
    account,
    ids: Schema.Array(Id).check(Schema.isMinLength(1), Schema.isMaxLength(50)),
  }),
  output: Schema.Struct({
    results: Schema.Array(
      Schema.Struct({
        id: Schema.String,
        item: Schema.NullOr(LibraryItem),
        reason: Schema.NullOr(Schema.String).annotate({
          description: "Why the item could not be read; null when it was.",
        }),
      })
    ),
  }),
});

export const listLibraryItems = defineFunction({
  title: "List photos added here",
  ...reads,
  description:
    "Lists the media items this app uploaded to a person's Google Photos.",
  error: Failure,
  id: "google-photos::library-items::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        { description: "Most items to return, up to 100; 25 unless given." }
      )
    ),
    page_token: PageToken,
  }),
  output: Page,
});

export const searchLibraryItems = defineFunction({
  title: "Search photos added here",
  ...reads,
  description:
    "Finds media items this app uploaded: those in one of its albums, or by type, days taken and content such as FOOD or RECEIPTS. An album cannot be combined with the other filters.",
  error: Failure,
  id: "google-photos::library-items::search",
  input: Schema.Struct({
    account,
    album_id: Schema.optionalKey(AlbumId),
    categories: Categories.annotate({
      description: "Only items showing any of these, up to 10.",
    }),
    excluded_categories: Categories.annotate({
      description: "No items showing any of these, up to 10.",
    }),
    from: Schema.optionalKey(Day),
    include_archived: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        { description: "Most items to return, up to 100; 25 unless given." }
      )
    ),
    oldest_first: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Oldest first; newest first unless given. Only with from or to.",
      })
    ),
    page_token: PageToken,
    to: Schema.optionalKey(Day),
    type: Schema.optionalKey(Schema.Literals(["PHOTO", "VIDEO"])),
  }).check(
    // Google refuses an album together with filters.
    Schema.makeFilter(
      (input: {
        readonly album_id?: string;
        readonly categories?: readonly string[];
        readonly excluded_categories?: readonly string[];
        readonly from?: string;
        readonly include_archived?: boolean;
        readonly to?: string;
        readonly type?: string;
      }) =>
        input.album_id === undefined ||
        [
          input.categories,
          input.excluded_categories,
          input.from,
          input.include_archived,
          input.to,
          input.type,
        ].every((each) => each === undefined),
      {
        description: "Either album_id, or filters; not both.",
        expected: "either album_id or filters, not both",
      }
    )
  ),
  output: Page,
});

/** The input of updateLibraryItem, and the line the person reads. */
export const newDescription = asked(
  Schema.Struct({
    account,
    description: Schema.String.check(Schema.isMaxLength(999)),
    description_now: Schema.String.annotate({
      description: "Its description now; empty when it has none.",
    }),
    ...theItem.fields,
  }),
  updateItemLine
);

export const updateLibraryItem = defineFunction({
  title: "Describe a photo added here",
  ...writes,
  approvalDescribe: describeId({ id: "google-photos::library-items::update" }),
  description:
    "Sets the description of a media item this app uploaded, as shown in its info in Google Photos. Google does not say whether it is shared, so it runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise), and does nothing when the item's name or description is another now (NotAsApproved).",
  error: Schema.Union([...Failure.members, NeedsPersonApproval, NotAsApproved]),
  id: "google-photos::library-items::update",
  onBehalf: "sends",
  input: newDescription.input,
  output: LibraryItem,
});
export const describeUpdateLibraryItem = describeContract({
  ...updateLibraryItem,
  input: newDescription.described,
});
