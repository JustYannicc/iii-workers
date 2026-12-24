// Putting photos into an album and taking them out. A library does not say whether an album is
// shared, so whoever is in it may see the change: each asks the person first. The call carries what
// the album and the photos are called, for the line the person reads, and the library compares it
// before anything changes.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import {
  approvalLine,
  asked,
  count,
  cut,
  exact,
  joined,
  line,
  nothing,
  own,
  shown,
} from "person-approval/line";
import type { Said } from "person-approval/line";

import { AlbumId, Failure, PhotoId, writes } from "./parts.ts";
import { NotAsApproved } from "./shapes.ts";

const AlbumChange = Schema.Struct({
  album_id: AlbumId,
  album_title: Schema.String.annotate({
    description:
      "The album's title now, from photos::albums::list; empty when it has none.",
  }),
  photos: Schema.Array(
    Schema.Struct({
      filename: Schema.String.annotate({
        description:
          "Its file name now, from photos::list; empty when it has none.",
      }),
      id: PhotoId,
    })
  )
    .check(
      Schema.isMinLength(1),
      Schema.isMaxLength(50),
      Schema.makeFilter(
        (photos: readonly { readonly id: string }[]) =>
          new Set(photos.map(({ id }) => id)).size === photos.length,
        { expected: "each photo once" }
      )
    )
    .annotate({ description: "Up to 50 photos, all of the album's library." }),
});
type Members = typeof AlbumChange.Type;

/** `<library>:<backend>:<account, or - for the default>:<its own id>`, as `LayerId` has it. */
const parts = (id: string) => {
  const [library = "", backend = "", account = "", album = ""] = id.split(":");
  return { account, album, backend, library };
};

const elsewhere = ({ album_id, photos }: Members) => {
  const home = album_id.slice(0, album_id.lastIndexOf(":") + 1);
  return photos.every(({ id }) => id.startsWith(home))
    ? undefined
    : "a photo is not of the album's library and account: add it to that library first, with photos::add";
};

/** A title up to this long is never shortened: file names are left out first. */
const TITLE = 60;

/**
 * The line of a change, with how many photos there are and as many of their names as it takes, each
 * whole. Their ids are in the call. With one name it may still not fit: then the call is refused.
 */
const lineOf = (
  { album_id, album_title, photos }: Members,
  says: (photos: Said, album: Said) => Said
): Said => {
  const { account, album: id, backend, library } = parts(album_id);
  const title =
    album_title.length > TITLE ? cut(album_title) : exact(album_title);
  const album = line`the album ${title} in your library ${exact(library)} (${exact(backend)})`;
  const names = photos.map(({ filename }) =>
    filename === "" ? own("one without a name") : exact(filename)
  );
  const naming = (many: number) => {
    const more = names.length - many;
    return approvalLine(
      says(
        line`${count(photos.length, "photo")} (${joined(names.slice(0, many))}${more === 0 ? nothing : line` and ${more} more`})`,
        album
      ),
      { account: account === "-" ? undefined : account, id }
    );
  };
  let many = names.length;
  while (many > 1 && shown(naming(many)) === undefined) {
    many -= 1;
  }
  return naming(many);
};

/** The inputs, and the lines the person reads. */
export const addition = asked(
  AlbumChange,
  (input) =>
    lineOf(
      input,
      (photos, album) =>
        line`Put ${photos} into ${album}. If the album is shared, its members see them`
    ),
  elsewhere
);
export const removal = asked(
  AlbumChange,
  (input) =>
    lineOf(
      input,
      (photos, album) =>
        line`Take ${photos} out of ${album}; they stay in the library. If the album is shared, its members lose them`
    ),
  elsewhere
);

const ASKS =
  "A library does not say whether the album is shared, so it runs only on the person's approval of exactly this call (NeedsPersonApproval otherwise), and does nothing when the album or a photo is called otherwise now (NotAsApproved).";

const asks = (id: string) => ({
  ...writes,
  approvalDescribe: describeId({ id }),
  error: Schema.Union([...Failure.members, NeedsPersonApproval, NotAsApproved]),
  id,
  onBehalf: "sends" as const,
  output: Schema.Struct({
    count: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
});

export const addToAlbum = defineFunction({
  ...asks("photos::albums::add"),
  description: `Puts photos into an album. ${ASKS}`,
  input: addition.input,
});
export const describeAddToAlbum = describeContract({
  ...addToAlbum,
  input: addition.described,
});

export const removeFromAlbum = defineFunction({
  ...asks("photos::albums::remove"),
  description: `Takes photos out of an album; they stay in the library. ${ASKS}`,
  input: removal.input,
});
export const describeRemoveFromAlbum = describeContract({
  ...removeFromAlbum,
  input: removal.described,
});
