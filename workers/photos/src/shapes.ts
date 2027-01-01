/* oxlint-disable no-redeclare, max-classes-per-file -- schemas share names with their types; the failures a library answers live together. */
// What the layer and every library behind it agree on: a photo, an album, a file to add, and
// the failures a library answers with. The layer's own contracts (contracts.ts) and the backend
// contract (backend.ts) are built from these.
import { Schema } from "effect";

/** A library's name in the layer's settings, such as google-photos or family. */
export const LibraryName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u)
).annotate({
  description:
    "Which library, by its name in the photos settings, such as google-photos.",
});

/** A backend's own id for a photo or an album: what goes into its addresses, so no / or :. */
export const BackendId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,512}$/u)
);

/** A plain worker name, as a backend's is: lowercase letters, digits and -. */
export const WorkerName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,62}$/u)
);

/** An account as a backend names it, such as personal: lowercase letters, digits and -. */
export const AccountName = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9-]{0,31}$/u)
);

/**
 * A photo's or an album's id as the layer answers it:
 * `<library>:<backend>:<account, or - for the backend's default>:<the backend's own id>`. Two
 * accounts, two backends or two libraries never give the same id, and an id goes back only to
 * the library, backend and account that gave it out.
 */
export const LayerId = Schema.String.check(
  Schema.isPattern(
    /^[a-z0-9][a-z0-9-]{0,62}:[a-z0-9][a-z0-9-]{0,62}:(?:-|[a-z0-9][a-z0-9-]{0,31}):[A-Za-z0-9_-]{1,512}$/u
  )
);

/** The longest side of a picture photos::view answers, in pixels. */
export const PICTURE_SIDE = 1024;
/**
 * The most bytes of one. iii's harness keeps an answer twice, as what the model sees and as it came,
 * and drops both above 256 KiB: this many bytes are 117,336 characters of base64, twice.
 */
export const PICTURE_BYTES = 88_000;

/**
 * One picture, in the form iii's harness hands to a model as a picture and not as text: a `content`
 * of one image block.
 */
export const Shown = Schema.Struct({
  content: Schema.Tuple([
    Schema.Struct({
      data: Schema.String.check(
        Schema.isMaxLength(4 * Math.ceil(PICTURE_BYTES / 3))
      ).annotate({ description: "The picture's bytes as base64." }),
      mime: Schema.Literal("image/jpeg"),
      type: Schema.Literal("image"),
    }),
  ]),
});

/** A moment, RFC 3339 with its offset, such as 2026-07-14T18:02:11Z. */
export const Moment = Schema.String.check(
  Schema.isPattern(
    /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u
  )
).annotate({ description: "RFC 3339, such as 2026-07-14T18:02:11Z." });

export const Day = Schema.String.check(
  Schema.isPattern(/^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/u)
).annotate({
  description: "A day, such as 2026-07-14, in the library's own time zone.",
});

export const Location = Schema.Struct({
  latitude: Schema.Finite.check(
    Schema.isBetween({ maximum: 90, minimum: -90 })
  ),
  longitude: Schema.Finite.check(
    Schema.isBetween({ maximum: 180, minimum: -180 })
  ),
  name: Schema.optionalKey(Schema.String),
});

/** The bytes to add: inline as base64, or an object in iii's storage worker. */
export const FileInput = Schema.Union([
  Schema.Struct({
    base64: Schema.String.check(
      Schema.isMinLength(1),
      // 10 MiB of bytes is about 13.98 million base64 characters.
      Schema.isMaxLength(13_981_016)
    ).annotate({
      description: "The file itself, base64; up to 10 MiB.",
    }),
    content_type: Schema.String.check(
      Schema.isPattern(/^(?:image|video)\/[a-z0-9.+-]+$/u)
    ).annotate({ description: "Such as image/jpeg or video/mp4." }),
  }),
  Schema.Struct({
    bucket: Schema.String.check(Schema.isMinLength(1)),
    key: Schema.String.check(Schema.isMinLength(1)),
  }).annotate({
    description:
      "An object in iii's storage worker, for files larger than an inline call carries.",
  }),
]);
export type FileInput = typeof FileInput.Type;

const Text = Schema.NullOr(Schema.String);
const Size = Schema.NullOr(Schema.Int.check(Schema.isGreaterThan(0)));

/** A photo or video as a library describes it; `id` is the library's own. */
export const BackendPhoto = Schema.Struct({
  description: Text,
  filename: Text,
  height: Size,
  id: BackendId,
  link: Text.annotate({
    description: "Where a person opens it, signed in to the library.",
  }),
  mime_type: Text,
  taken_at: Text.annotate({ description: "When it was taken, RFC 3339." }),
  type: Schema.Literals(["PHOTO", "VIDEO", "UNKNOWN"]),
  width: Size,
});
export type BackendPhoto = typeof BackendPhoto.Type;

/** An album as a library describes it; `id` is the library's own. */
export const BackendAlbum = Schema.Struct({
  id: BackendId,
  item_count: Schema.NullOr(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  link: Text,
  title: Text,
});
export type BackendAlbum = typeof BackendAlbum.Type;

/** Said when an answer covers only part of the library, and how the rest would be reached. */
export const Partial = Schema.NullOr(
  Schema.Struct({ reason: Schema.String, route: Schema.String })
).annotate({
  description:
    "null when the answer covers the whole library; else what it leaves out and the route planned for the rest.",
});

/** Where a page starts: the `next_cursor` of the page before. Opaque: pass it back as it is. */
export const Cursor = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096)
).annotate({
  description:
    "next_cursor of the page before, as it was, to read the next one; with the same other arguments.",
});
export const NextCursor = Schema.NullOr(Schema.String).annotate({
  description: "Pass as cursor to read the next page; null on the last page.",
});
export const Limit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate({
    description: "Most to return, up to 100.",
  })
);

// ── What a library may answer instead ────────────────────────────────────────────────────────

/**
 * Not done here yet: what is missing, the route planned, and why. not_in_api: the library's API
 * does not offer it; needs_connect: it waits on connect; not_in_contract: the photos backend
 * contract does not carry it, and a library's own function may do it.
 */
export class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  capability: Schema.String,
  route: Schema.String,
  why: Schema.Literals(["not_in_api", "needs_connect", "not_in_contract"]),
}) {
  override get message() {
    if (this.why === "not_in_contract") {
      return `The photos layer does not offer ${this.capability}: ${this.route}.`;
    }
    return this.why === "not_in_api"
      ? `The library's API does not offer ${this.capability}; planned route: ${this.route}.`
      : `${this.capability} waits on connect: ${this.route}.`;
  }
}

/** A person has to act first: sign in, connect the account, turn the library on. */
export class NeedsPerson extends Schema.TaggedError<NeedsPerson>()(
  "NeedsPerson",
  { reason: Schema.String, sign_in_url: Schema.optionalKey(Schema.String) }
) {
  override get message() {
    return `A person has to act first: ${this.reason}`;
  }
}

/** No such photo or album in the library, or not one the library lets this caller see. */
export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  id: Schema.String,
  what: Schema.Literals(["photo", "album"]),
}) {
  override get message() {
    return `No ${this.what} ${this.id} in the library.`;
  }
}

/** The library refused the request: it said no, and nothing changed. */
export class LibraryRefused extends Schema.TaggedError<LibraryRefused>()(
  "LibraryRefused",
  { reason: Schema.String }
) {
  override get message() {
    return `The library refused: ${this.reason}`;
  }
}

/** The library, or what it reaches its service through, did not answer. Nothing changed. */
export class LibraryUnavailable extends Schema.TaggedError<LibraryUnavailable>()(
  "LibraryUnavailable",
  { reason: Schema.String }
) {
  override get message() {
    return `The library could not be reached: ${this.reason}`;
  }
}

/**
 * A change whose outcome is unknown: the library may have made it (no answer in time, a crash,
 * an answer that did not fit). Look before sending it again.
 */
export class OutcomeUnknown extends Schema.TaggedError<OutcomeUnknown>()(
  "OutcomeUnknown",
  { reason: Schema.String }
) {
  override get message() {
    return `The change may or may not have happened; look before sending it again: ${this.reason}`;
  }
}

/** A failure code: snake_case, such as quota_exceeded. */
export const FailureCode = Schema.String.check(
  Schema.isPattern(/^[a-z][a-z0-9_]{0,63}$/u)
);

/**
 * A backend failing for a reason of its own that the failures above do not name, such as
 * quota_exceeded; the layer passes it on as it came. After a change, look before sending it
 * again: the backend may have acted.
 */
export class BackendFailed extends Schema.TaggedError<BackendFailed>()(
  "BackendFailed",
  {
    code: FailureCode,
    reason: Schema.String,
    sign_in_url: Schema.optionalKey(Schema.String),
  }
) {
  override get message() {
    return `The library failed (${this.code}): ${this.reason}`;
  }
}

/** The album or a photo is called otherwise than the person read, so the library changed nothing. */
export class NotAsApproved extends Schema.TaggedError<NotAsApproved>()(
  "NotAsApproved",
  { id: Schema.String, what: Schema.Literals(["album", "photo"]) }
) {
  override get message() {
    return `Nothing was changed: the ${this.what} ${this.id} is not called what the call says. Read it again and ask with what it says now.`;
  }
}

/** Every failure a library answers with, and the layer passes on. */
export const LibraryFailure = Schema.Union([
  NotOffered,
  NeedsPerson,
  NotFound,
  LibraryRefused,
  LibraryUnavailable,
  OutcomeUnknown,
  BackendFailed,
]);
export type LibraryFailure = typeof LibraryFailure.Type;
