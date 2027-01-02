/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Plex's answers, read as JSON (connect asks for it), and turned into the watching layer's
// shapes. Plex wraps everything in MediaContainer; times are seconds since 1970, positions and
// lengths milliseconds.
import { Schema } from "effect";
import type { Types } from "effect";
import type { Item } from "watching/backend";

const maybe = <S extends Schema.Top>(schema: S) => Schema.optionalKey(schema);

export const Metadata = Schema.Struct({
  Guid: maybe(Schema.Array(Schema.Struct({ id: Schema.String }))),
  Player: maybe(
    Schema.Struct({
      product: maybe(Schema.String),
      state: maybe(Schema.String),
      title: maybe(Schema.String),
    })
  ),
  Session: maybe(Schema.Struct({ id: maybe(Schema.String) })),
  User: maybe(
    Schema.Struct({ id: maybe(Schema.String), title: maybe(Schema.String) })
  ),
  accountID: maybe(Schema.Finite),
  addedAt: maybe(Schema.Finite),
  deviceID: maybe(Schema.Finite),
  duration: maybe(Schema.Finite),
  grandparentTitle: maybe(Schema.String),
  guid: maybe(Schema.String),
  historyKey: maybe(Schema.String),
  index: maybe(Schema.Finite),
  key: maybe(Schema.String),
  lastViewedAt: maybe(Schema.Finite),
  librarySectionTitle: maybe(Schema.String),
  originallyAvailableAt: maybe(Schema.String),
  parentIndex: maybe(Schema.Finite),
  playlistItemID: maybe(Schema.Finite),
  ratingKey: maybe(Schema.String),
  sessionKey: maybe(Schema.String),
  summary: maybe(Schema.String),
  thumb: maybe(Schema.String),
  title: maybe(Schema.String),
  type: maybe(Schema.String),
  viewCount: maybe(Schema.Finite),
  viewOffset: maybe(Schema.Finite),
  viewedAt: maybe(Schema.Finite),
  year: maybe(Schema.Finite),
});
export type Metadata = typeof Metadata.Type;

export const Directory = Schema.Struct({
  key: Schema.String,
  title: Schema.String,
  type: Schema.String,
});

export const Playlist = Schema.Struct({
  leafCount: maybe(Schema.Finite),
  playlistType: maybe(Schema.String),
  ratingKey: Schema.String,
  smart: maybe(Schema.Boolean),
  title: Schema.String,
});

/** `{ MediaContainer: { …fields, Metadata?: [...] } }`, with what Plex leaves out as empty. */
export const container = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.Struct({ MediaContainer: Schema.Struct(fields) });

/** A search's answer: what was found, in one group for each kind of thing. */
export const Hubs = container({
  Hub: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        Metadata: Schema.optionalKey(Schema.Array(Metadata)),
        // True, or 1, when Plex cut the group. Taken as it comes, so that no search fails for it.
        more: Schema.optionalKey(Schema.Unknown),
      })
    )
  ),
});
type Hub = NonNullable<(typeof Hubs.Type)["MediaContainer"]["Hub"]>[number];

/**
 * Whether a search may have more of what is wanted: a group with some of it that Plex says it cut,
 * or that is as long as was asked for.
 */
export const mayHaveMore = (
  groups: readonly Hub[],
  most: number,
  wanted: (row: Metadata) => boolean
) =>
  groups.some(
    ({ Metadata: rows = [], more }) =>
      (more === true || more === 1 || rows.length >= most) && rows.some(wanted)
  );

export const Page = container({
  Metadata: maybe(Schema.Array(Metadata)),
  size: maybe(Schema.Finite),
  totalSize: maybe(Schema.Finite),
});

const iso = (seconds: number | undefined) =>
  seconds === undefined ? undefined : new Date(seconds * 1000).toISOString();

const KINDS: Record<string, Item["kind"]> = {
  clip: "clip",
  episode: "episode",
  movie: "movie",
  season: "season",
  show: "show",
};

/**
 * imdb://tt123 → { imdb: "tt123" }, plex://movie/5d77… → { plex: "5d77…" }. local://8 is left out: a
 * server gives it to what no catalogue knows, and another server's 8 is something else.
 */
export const externalIds = (metadata: Metadata) => {
  const ids: Record<string, string> = {};
  for (const { id } of [
    ...(metadata.Guid ?? []),
    ...(metadata.guid === undefined ? [] : [{ id: metadata.guid }]),
  ]) {
    const { scheme, value } =
      /^(?<scheme>[a-z]+):\/\/(?:[a-z]+\/)?(?<value>.+)$/u.exec(id)?.groups ??
      {};
    if (scheme !== undefined && scheme !== "local" && value !== undefined) {
      ids[scheme] = value;
    }
  }
  return ids;
};

/** A link that opens a server item in Plex's web app, which hands off to the apps. */
export const serverLink = (machine: string, ratingKey: string) =>
  `https://app.plex.tv/desktop/#!/server/${machine}/details?key=${encodeURIComponent(`/library/metadata/${ratingKey}`)}`;

/** A link that opens a plex.tv catalogue item, as watchlist entries are. */
export const discoverLink = (id: string) =>
  `https://app.plex.tv/desktop/#!/provider/tv.plex.provider.discover/details?key=${encodeURIComponent(`/library/metadata/${id}`)}`;

/** The day a thing came out, as Plex's catalogue gives it. */
const releasedOf = ({ originallyAvailableAt: day }: Metadata) => {
  const ms = Date.parse(day ?? "");
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
};

/** When it was added or came out, and when it came out, each only where Plex says so. */
const daysOf = (published?: string, released?: string) => {
  const days: Types.Mutable<Pick<Item, "published_at" | "released_at">> = {};
  if (published !== undefined) {
    days.published_at = published;
  }
  if (released !== undefined) {
    days.released_at = released;
  }
  return days;
};

/** A server item in the watching layer's shape. */
export const toItem = (metadata: Metadata, machine: string): Item => {
  const ratingKey = metadata.ratingKey ?? "";
  const ids = externalIds(metadata);
  return {
    ...(metadata.librarySectionTitle === undefined
      ? {}
      : { channel: { name: metadata.librarySectionTitle } }),
    ...(metadata.duration === undefined
      ? {}
      : { duration_seconds: Math.round(metadata.duration / 1000) }),
    ...(Object.keys(ids).length === 0 ? {} : { external_ids: ids }),
    id: ratingKey,
    kind: KINDS[metadata.type ?? ""] ?? "other",
    plays_in: "Plex, from the person's own server",
    ...daysOf(iso(metadata.addedAt), releasedOf(metadata)),
    service: "plex",
    ...(metadata.type === "episode" && metadata.grandparentTitle !== undefined
      ? {
          show: {
            ...(metadata.index === undefined
              ? {}
              : { episode: metadata.index }),
            ...(metadata.parentIndex === undefined
              ? {}
              : { season: metadata.parentIndex }),
            title: metadata.grandparentTitle,
          },
        }
      : {}),
    title: metadata.title ?? ratingKey,
    url: serverLink(machine, ratingKey),
  };
};

/** A plex.tv watchlist item: its id is plex.tv's, not the server's. */
export const toDiscoverItem = (metadata: Metadata): Item => {
  const id = metadata.ratingKey ?? "";
  const released = releasedOf(metadata);
  const ids = externalIds(metadata);
  return {
    ...(Object.keys(ids).length === 0 ? {} : { external_ids: ids }),
    id,
    kind: KINDS[metadata.type ?? ""] ?? "other",
    plays_in:
      "Plex: on the person's server if it has it, else where plex.tv says it streams",
    ...daysOf(released, released),
    service: "plex",
    title: metadata.title ?? id,
    url: discoverLink(id),
  };
};

export { iso };
