import type { Sent } from "connect/testing";

// Answers in the shapes Spotify's Web API documents, cut down to what the tests read, with a few
// of the extra fields Spotify sends that the worker drops.
export const artist = {
  external_urls: { spotify: "https://open.spotify.com/artist/a1" },
  id: "a1",
  name: "Some Artist",
  type: "artist",
  uri: "spotify:artist:a1",
};

export const album = {
  album_type: "album",
  artists: [artist],
  id: "al1",
  images: [],
  name: "Some Album",
  release_date: "1997-05-21",
  type: "album",
  uri: "spotify:album:al1",
};

export const track = (id: string, name = `Track ${id}`) => ({
  album,
  artists: [artist],
  available_markets: ["CH"],
  duration_ms: 200_000,
  explicit: false,
  id,
  name,
  popularity: 50,
  type: "track",
  uri: `spotify:track:${id}`,
});

export const episode = {
  description: "An episode.",
  duration_ms: 1_800_000,
  id: "e1",
  name: "Episode One",
  release_date: "2026-11-30",
  show: { id: "s1", name: "A Show", publisher: "Someone" },
  type: "episode",
  uri: "spotify:episode:e1",
};

export const playlistAnswer = (
  id: string,
  given?: { readonly items?: number; readonly tracks?: number }
) => {
  const count = given ?? { items: 3 };
  return {
    collaborative: false,
    description: "",
    external_urls: { spotify: `https://open.spotify.com/playlist/${id}` },
    id,
    images: [],
    name: `Playlist ${id}`,
    owner: { display_name: null, id: "owner1", type: "user" },
    public: false,
    snapshot_id: "snap1",
    type: "playlist",
    uri: `spotify:playlist:${id}`,
    ...(count.items === undefined
      ? {}
      : { items: { href: "https://api.spotify.com/x", total: count.items } }),
    ...(count.tracks === undefined
      ? {}
      : { tracks: { href: "https://api.spotify.com/x", total: count.tracks } }),
  };
};

/** What Spotify calls each thing it is asked about at once, in that order: null for one it does not have. */
export const calledSo = (
  sent: Sent,
  nameOf: (id: string) => string | null
) => ({
  [sent.path.slice(sent.path.lastIndexOf("/") + 1)]: String(sent.query?.ids)
    .split(",")
    .map((id) => {
      const name = nameOf(id);
      return name === null ? null : { ...track(id), name };
    }),
});

export const page = <T>(
  items: readonly T[],
  {
    next,
    offset = 0,
    total = items.length,
  }: {
    readonly next?: string;
    readonly offset?: number;
    readonly total?: number;
  } = {}
) => ({
  href: "https://api.spotify.com/v1/x",
  items,
  limit: 20,
  next: next ?? null,
  offset,
  previous: null,
  total,
});

export const device = {
  id: "d1",
  is_active: true,
  is_private_session: false,
  is_restricted: false,
  name: "Office",
  supports_volume: true,
  type: "Speaker",
  volume_percent: 40,
};

/** A show as Spotify's reference has it (ShowBase), cut down as the rest. */
export const show = {
  description: "A show.",
  explicit: false,
  id: "s1",
  is_externally_hosted: false,
  languages: ["en"],
  media_type: "audio",
  name: "A Show",
  total_episodes: 12,
  type: "show",
  uri: "spotify:show:s1",
};
