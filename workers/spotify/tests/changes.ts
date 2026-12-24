// The changes that ask the person first, one row each, for approved.test.ts and
// request-paths.test.ts.
import {
  describeSetPlaylistAccess,
  setPlaylistAccess,
} from "../src/contracts.ts";
import { change } from "./change.ts";
import type { Change } from "./change.ts";

const PLAYLIST = "37i9dQZF1DXcBWIGoYBM5M";
const playlist = { account: "personal", id: PLAYLIST, name_now: "Pitbull" };
const WHICH = `Spotify playlist "Pitbull". As account "personal" (${PLAYLIST})`;

/** What Spotify says of a playlist's access. */
const says = {
  collaborative: { collaborative: true, public: false },
  private: { collaborative: false, public: false },
  public: { collaborative: false, public: true },
} as const;
type Access = keyof typeof says;

/** Spotify takes public to collaborative, and back, only by way of private. */
const setting = (access_now: Access, access: Access, line: string): Change => {
  const through = access_now !== "private" && access !== "private";
  return change({
    after: says[access],
    before: says[access_now],
    contract: setPlaylistAccess,
    describe: describeSetPlaylistAccess,
    expected: {
      answer: { access, id: PLAYLIST },
      body: says[access],
      line: `${line}. ${WHICH}`,
      paths: [
        `GET /v1/playlists/${PLAYLIST}`,
        ...(through ? [`PUT /v1/playlists/${PLAYLIST}`] : []),
        `PUT /v1/playlists/${PLAYLIST}`,
        `GET /v1/playlists/${PLAYLIST}`,
      ],
    },
    input: { ...playlist, access, access_now },
    name: `making a ${access_now} playlist ${access}`,
  });
};

const PUBLIC =
  "Make PUBLIC: anyone with the link can open it, search finds it, it may show on your profile";
const PRIVATE = "Make private: only you and people you invite can open it";
const SHARED = "Let everyone who can open it add, remove and reorder its songs";

export const changes: readonly Change[] = [
  setting("private", "public", PUBLIC),
  setting("private", "collaborative", SHARED),
  setting(
    "public",
    "private",
    `${PRIVATE}; others no longer can open it, by its link or from their library`
  ),
  setting(
    "public",
    "collaborative",
    `${SHARED}; others no longer can open it, by its link or from their library`
  ),
  setting(
    "collaborative",
    "private",
    `${PRIVATE}; others can no longer change it`
  ),
  setting(
    "collaborative",
    "public",
    `${PUBLIC}; others can no longer change it`
  ),
];
