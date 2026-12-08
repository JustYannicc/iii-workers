// A fake of the Google Photos Library API for the stand-in (packages/google-suite/live/stand-in.ts):
// in memory, per account, in the shapes Google documents. Each account starts with two media
// items this app uploaded and no albums. Made-up data only.
import { Predicate } from "effect";

import type { Fake } from "../../../packages/google-suite/live/fake.ts";

type Json = Record<string, unknown>;

const json = (value: unknown): Json => (Predicate.isObject(value) ? value : {});
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((each): each is string => typeof each === "string")
    : [];
const text = (value: unknown): string =>
  typeof value === "string" ? value : "";

interface Album {
  id: string;
  title: string;
  cover?: string;
  items: string[];
  enrichments: number;
}

interface State {
  albums: Map<string, Album>;
  items: Map<string, Json>;
}

const states = new Map<string, State>();
let next = 1;

const seeded = (account: string): State => ({
  albums: new Map(),
  items: new Map(
    [
      ["PHOTO", "image/jpeg", "IMG_0001.jpg"],
      ["VIDEO", "video/mp4", "VID_0002.mp4"],
    ].map(([kind, mime, filename], index) => {
      const id = `${account}-uploaded-${index + 1}`;
      return [
        id,
        {
          baseUrl: `https://lh3.googleusercontent.com/${id}`,
          filename,
          id,
          mediaMetadata: {
            creationTime: `2026-07-1${index + 4}T18:02:11Z`,
            height: "1080",
            width: "1920",
            ...(kind === "PHOTO" ? { photo: {} } : { video: { fps: 30 } }),
          },
          mimeType: mime,
          productUrl: `https://photos.google.com/lr/photo/${id}`,
        },
      ];
    })
  ),
});

const stateOf = (account: string) => {
  const state = states.get(account) ?? seeded(account);
  states.set(account, state);
  return state;
};

const ok = (body: unknown) => ({ body, status: 200 });
const missing = {
  body: {
    error: {
      code: 404,
      message: "Requested entity was not found.",
      status: "NOT_FOUND",
    },
  },
  status: 404,
};

const shown = (album: Album) => ({
  id: album.id,
  isWriteable: true,
  mediaItemsCount: String(album.items.length),
  productUrl: `https://photos.google.com/lr/album/${album.id}`,
  title: album.title,
  ...(album.cover === undefined ? {} : { coverPhotoMediaItemId: album.cover }),
});

const albumAnswer = (
  state: State,
  method: string,
  id: string,
  verb: string | undefined,
  body: Json
) => {
  const album = state.albums.get(id);
  if (album === undefined) {
    return missing;
  }
  const ids = strings(body.mediaItemIds);
  switch (verb ?? "") {
    case ":addEnrichment": {
      album.enrichments += 1;
      return ok({
        enrichmentItem: { id: `${id}-enrichment-${album.enrichments}` },
      });
    }
    case ":batchAddMediaItems": {
      if (ids.some((each) => !state.items.has(each))) {
        return {
          body: {
            error: {
              code: 400,
              message: "Request contains an invalid media item id.",
              status: "INVALID_ARGUMENT",
            },
          },
          status: 400,
        };
      }
      album.items.push(...ids.filter((each) => !album.items.includes(each)));
      return ok({});
    }
    case ":batchRemoveMediaItems": {
      album.items = album.items.filter((each) => !ids.includes(each));
      return ok({});
    }
    default: {
      if (method === "PATCH") {
        album.title = typeof body.title === "string" ? body.title : album.title;
        if (typeof body.coverPhotoMediaItemId === "string") {
          album.cover = body.coverPhotoMediaItemId;
        }
      }
      return ok(shown(album));
    }
  }
};

const itemAnswer = (state: State, method: string, path: string, body: Json) => {
  if (path === "/v1/mediaItems") {
    return ok({ mediaItems: [...state.items.values()] });
  }
  if (path === "/v1/mediaItems:search") {
    const album = state.albums.get(text(body.albumId));
    const [wanted] = strings(
      json(json(body.filters).mediaTypeFilter).mediaTypes
    );
    const items = [...state.items.values()].filter(
      (item) =>
        (album === undefined || album.items.includes(text(item.id))) &&
        (wanted === undefined ||
          (wanted === "PHOTO") === "photo" in json(item.mediaMetadata))
    );
    return ok(items.length === 0 ? {} : { mediaItems: items });
  }
  const item = state.items.get(path.slice("/v1/mediaItems/".length));
  if (item === undefined) {
    return missing;
  }
  if (method === "PATCH") {
    item.description = body.description;
  }
  return ok(item);
};

const fake: Fake = {
  answer: ({ account, body, method, path }) => {
    const state = stateOf(account);
    const given = json(body);
    if (path === "/v1/albums") {
      if (method === "POST") {
        const album = {
          enrichments: 0,
          id: `album-${next}`,
          items: [],
          title: text(json(given.album).title),
        };
        next += 1;
        state.albums.set(album.id, album);
        return ok(shown(album));
      }
      return ok({ albums: [...state.albums.values()].map(shown) });
    }
    const match = /^\/v1\/albums\/(?<id>[^/:]+)(?<verb>:[A-Za-z]+)?$/u.exec(
      path
    );
    if (match?.groups?.id !== undefined) {
      return albumAnswer(
        state,
        method,
        match.groups.id,
        match.groups.verb,
        given
      );
    }
    return path.startsWith("/v1/mediaItems")
      ? itemAnswer(state, method, path, given)
      : undefined;
  },
  service: "google-photos-library",
};

export default fake;
