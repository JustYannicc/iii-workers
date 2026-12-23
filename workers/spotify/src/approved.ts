// What lets others in. It waits for the person's approval, then checks that the id still names the
// playlist they read about, since an id says nothing to a person; then acts.
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  describeOpenUpPlaylist,
  NotWhatWasApproved,
  openUpPlaylist,
} from "./contracts.ts";
import { sendPlaylistChange } from "./library.ts";
import { service } from "./service.ts";

export const openUpPlaylistLive = implement(
  openUpPlaylist,
  ({ account, id, name_now, to }) =>
    Effect.gen(function* opening() {
      yield* requirePersonApproval(openUpPlaylist);
      const { name } = yield* service
        .send({
          account,
          method: "GET",
          params: { playlist: id },
          path: "/v1/playlists/{playlist}",
          query: { fields: "name" },
        })
        .pipe(service.as(Schema.Struct({ name: Schema.String })));
      if (name !== name_now) {
        yield* new NotWhatWasApproved({ id });
      }
      return yield* sendPlaylistChange(
        account,
        id,
        to === "anyone" ? { public: true } : { collaborative: true }
      );
    })
);

/** Whom a playlist is opened to, as Spotify's own page on playlists says it. */
const OPENED = {
  anyone: "Make it public: anyone with the link can open it",
  collaborators: "Let the people you invite change it",
} as const;

export const describeOpenUpPlaylistLive = implementDescription(
  describeOpenUpPlaylist,
  ({ account, id, name_now, to }: typeof openUpPlaylist.input.Type) =>
    // Quoted, so a quote or a line break in the name cannot be misread.
    `Open up the Spotify playlist ${JSON.stringify(name_now)} (${id}), as ${account === undefined ? "the default account" : `account ${account}`}. ${OPENED[to]}`
);

export const approvedLive = [
  openUpPlaylistLive,
  describeOpenUpPlaylistLive,
] as const;
