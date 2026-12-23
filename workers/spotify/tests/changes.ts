// The changes that ask the person first, one row each, for approved.test.ts and
// request-paths.test.ts.
import { describeOpenUpPlaylist, openUpPlaylist } from "../src/contracts.ts";
import { change } from "./change.ts";
import type { Change } from "./change.ts";

const PLAYLIST = "37i9dQZF1DXcBWIGoYBM5M";
const playlist = { account: "personal", id: PLAYLIST, name_now: "Pitbull" };
const paths = [
  `GET /v1/playlists/${PLAYLIST}?fields=name`,
  `PUT /v1/playlists/${PLAYLIST}`,
];

export const changes: readonly Change[] = [
  change({
    contract: openUpPlaylist,
    describe: describeOpenUpPlaylist,
    expected: {
      answer: { id: PLAYLIST },
      body: { public: true },
      line: `Open up the Spotify playlist "Pitbull" (${PLAYLIST}), as account personal. Make it public: anyone with the link can open it`,
      paths,
    },
    input: { ...playlist, to: "anyone" },
    name: "making a playlist public",
  }),
  change({
    contract: openUpPlaylist,
    describe: describeOpenUpPlaylist,
    expected: {
      answer: { id: PLAYLIST },
      body: { collaborative: true },
      line: `Open up the Spotify playlist "Pitbull" (${PLAYLIST}), as account personal. Let the people you invite change it`,
      paths,
    },
    input: { ...playlist, to: "collaborators" },
    name: "making a playlist collaborative",
  }),
];
