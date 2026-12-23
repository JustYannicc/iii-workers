// The three changes others can see, one row each, for approved.test.ts and request-paths.test.ts.
import {
  describeFollowArtist,
  describeUnfollowArtist,
  describeUpdatePlaylist,
  followArtist,
  unfollowArtist,
  updatePlaylist,
} from "../src/contracts.ts";
import { change } from "./change.ts";
import type { Change } from "./change.ts";

const ARTIST = "0TnOYISbd1XYRBk9myaseg";
const PLAYLIST = "37i9dQZF1DXcBWIGoYBM5M";
const artist = { account: "personal", id: ARTIST, name_now: "Pitbull" };

export const changes: readonly Change[] = [
  change({
    contract: followArtist,
    describe: describeFollowArtist,
    expected: {
      answer: { id: ARTIST },
      line: `Follow "Pitbull" (${ARTIST}) on Spotify, as account personal, which your profile shows`,
      paths: [
        `GET /v1/artists/${ARTIST}`,
        `PUT /v1/me/library?uris=spotify%3Aartist%3A${ARTIST}`,
      ],
    },
    input: artist,
  }),
  change({
    contract: unfollowArtist,
    describe: describeUnfollowArtist,
    expected: {
      answer: { id: ARTIST },
      line: `Stop following "Pitbull" (${ARTIST}) on Spotify, as account personal`,
      paths: [
        `GET /v1/artists/${ARTIST}`,
        `DELETE /v1/me/library?uris=spotify%3Aartist%3A${ARTIST}`,
      ],
    },
    input: artist,
  }),
  change({
    contract: updatePlaylist,
    describe: describeUpdatePlaylist,
    expected: {
      answer: { id: PLAYLIST },
      body: {
        collaborative: false,
        description: "Updated playlist description",
        name: "Updated Playlist Name",
        public: false,
      },
      line: `Change the Spotify playlist "Pitbull" (${PLAYLIST}), as account personal: rename it to "Updated Playlist Name", describe it as "Updated playlist description", make it private: only you and people you invite can open it, no longer let others change it`,
      paths: [
        `GET /v1/playlists/${PLAYLIST}?fields=name`,
        `PUT /v1/playlists/${PLAYLIST}`,
      ],
    },
    input: {
      account: "personal",
      collaborative: false,
      description: "Updated playlist description",
      id: PLAYLIST,
      name: "Updated Playlist Name",
      name_now: "Pitbull",
      public: false,
    },
  }),
];
