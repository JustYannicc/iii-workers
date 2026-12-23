// What others can see. Each waits for the person's approval, then checks that the id still names
// the artist or playlist they read about, since an id says nothing to a person; then acts.
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  describeFollowArtist,
  describeUnfollowArtist,
  describeUpdatePlaylist,
  followArtist,
  NotWhatWasApproved,
  unfollowArtist,
  updatePlaylist,
} from "./contracts.ts";
import { changeLibrary } from "./saved.ts";
import { service } from "./service.ts";

const Named = Schema.Struct({ name: Schema.String });

/** Whose thing a call names, and the name the person read. */
interface Approved {
  readonly account?: string | undefined;
  readonly id: string;
  readonly name_now: string;
}

const heldTo =
  (what: "artist" | "playlist", { id, name_now }: Approved) =>
  ({ name }: typeof Named.Type) =>
    name === name_now
      ? Effect.void
      : Effect.fail(new NotWhatWasApproved({ id, what }));

const isArtist = (approved: Approved) =>
  service
    .send({
      account: approved.account,
      method: "GET",
      params: { artist: approved.id },
      path: "/v1/artists/{artist}",
    })
    .pipe(service.as(Named), Effect.flatMap(heldTo("artist", approved)));

const isPlaylist = (approved: Approved) =>
  service
    .send({
      account: approved.account,
      method: "GET",
      params: { playlist: approved.id },
      path: "/v1/playlists/{playlist}",
      query: { fields: "name" },
    })
    .pipe(service.as(Named), Effect.flatMap(heldTo("playlist", approved)));

export const followArtistLive = implement(followArtist, (artist) =>
  Effect.gen(function* following() {
    yield* requirePersonApproval(followArtist);
    yield* isArtist(artist);
    yield* changeLibrary(artist.account, "PUT", [
      `spotify:artist:${artist.id}`,
    ]);
    return { id: artist.id };
  })
);

export const unfollowArtistLive = implement(unfollowArtist, (artist) =>
  Effect.gen(function* unfollowing() {
    yield* requirePersonApproval(unfollowArtist);
    yield* isArtist(artist);
    yield* changeLibrary(artist.account, "DELETE", [
      `spotify:artist:${artist.id}`,
    ]);
    return { id: artist.id };
  })
);

export const updatePlaylistLive = implement(
  updatePlaylist,
  ({ account, id, name_now, ...fields }) =>
    Effect.gen(function* updating() {
      yield* requirePersonApproval(updatePlaylist);
      yield* isPlaylist({ account, id, name_now });
      // Spotify answers with nothing.
      yield* service.send({
        account,
        body: given(fields),
        method: "PUT",
        params: { playlist: id },
        path: "/v1/playlists/{playlist}",
      });
      return { id };
    })
);

/** Words as they are: quoted, so a quote or a line break in them cannot be misread. */
const quoted = (text: string) => JSON.stringify(text);

/** Which account a call acts for, as the person approving it reads it. */
const asAccount = (account: string | undefined) =>
  account === undefined ? "the default account" : `account ${account}`;

export const describeFollowArtistLive = implementDescription(
  describeFollowArtist,
  ({ account, id, name_now }: typeof followArtist.input.Type) =>
    `Follow ${quoted(name_now)} (${id}) on Spotify, as ${asAccount(account)}, which your profile shows`
);

export const describeUnfollowArtistLive = implementDescription(
  describeUnfollowArtist,
  ({ account, id, name_now }: typeof unfollowArtist.input.Type) =>
    `Stop following ${quoted(name_now)} (${id}) on Spotify, as ${asAccount(account)}`
);

/** Who can open a playlist, as Spotify's own page on playlists says it. */
const OPENED = {
  private: "make it private: only you and people you invite can open it",
  public: "make it public: anyone with the link can open it",
} as const;

export const describeUpdatePlaylistLive = implementDescription(
  describeUpdatePlaylist,
  ({
    account,
    collaborative,
    description,
    id,
    name,
    name_now,
    public: shown,
  }: typeof updatePlaylist.input.Type) =>
    `Change the Spotify playlist ${quoted(name_now)} (${id}), as ${asAccount(account)}: ${[
      name === undefined ? [] : `rename it to ${quoted(name)}`,
      description === undefined ? [] : `describe it as ${quoted(description)}`,
      shown === undefined ? [] : OPENED[shown ? "public" : "private"],
      collaborative === undefined
        ? []
        : `${collaborative ? "let others" : "no longer let others"} change it`,
    ]
      .flat()
      .join(", ")}`
);

export const approvedLive = [
  followArtistLive,
  unfollowArtistLive,
  updatePlaylistLive,
  describeFollowArtistLive,
  describeUnfollowArtistLive,
  describeUpdatePlaylistLive,
] as const;
