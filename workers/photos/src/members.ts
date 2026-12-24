// Putting photos into an album and taking them out: the person's approval of exactly that call
// first, then the library, which compares what the album and the photos are called before it
// changes anything. The wide event has counts, never titles or file names.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { oneLibrary } from "./ids.ts";
import {
  addition,
  addToAlbum,
  describeAddToAlbum,
  describeRemoveFromAlbum,
  removal,
  removeFromAlbum,
} from "./member-contracts.ts";
import { ask, idOf } from "./route.ts";
import { NotAsApproved } from "./shapes.ts";

const change = (
  verb: "addToAlbum" | "removeFromAlbum",
  input: typeof addToAlbum.input.Type
) =>
  Effect.gen(function* changing() {
    const log = yield* EvlogLogger;
    log.set({ photos: { count: input.photos.length } });
    const { album, photos, route } = yield* oneLibrary(
      input.album_id,
      input.photos.map(({ id }) => id)
    );
    return yield* ask(route, route.functions[verb], {
      account: route.account,
      album_id: album,
      album_title: input.album_title,
      photos: input.photos.map(({ filename }, index) => ({
        filename,
        id: photos[index] ?? "",
      })),
    }).pipe(
      // The library names it by its own id; the caller knows the layer's.
      Effect.catchTag("NotAsApproved", ({ id, what }) =>
        Effect.fail(new NotAsApproved({ id: idOf(route, id), what }))
      )
    );
  });

export const membersLive = [
  implement(addToAlbum, (input) =>
    Effect.gen(function* adding() {
      yield* requirePersonApproval(addToAlbum);
      return yield* change("addToAlbum", input);
    })
  ),
  implement(removeFromAlbum, (input) =>
    Effect.gen(function* removing() {
      yield* requirePersonApproval(removeFromAlbum);
      return yield* change("removeFromAlbum", input);
    })
  ),
  implementDescription(describeAddToAlbum, addition.line),
  implementDescription(describeRemoveFromAlbum, removal.line),
] as const;
