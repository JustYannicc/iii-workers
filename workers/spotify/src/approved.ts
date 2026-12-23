// Who can open and change a playlist. It waits for the person's approval, then checks that the
// playlist is the one they read about and open to whom they read; then acts, and looks whether it held.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { accessOf, fieldsOf } from "./access.ts";
import {
  describeSetPlaylistAccess,
  NotWhatWasApproved,
  setPlaylistAccess,
} from "./contracts.ts";
import { accessAfter, readPlaylist, sendPlaylistChange } from "./library.ts";
import { OtherAccess } from "./other-access.ts";
import { fitted, quoted } from "./words.ts";

export const setPlaylistAccessLive = implement(
  setPlaylistAccess,
  ({ access, access_now, account, id, name_now }) =>
    Effect.gen(function* setting() {
      yield* requirePersonApproval(setPlaylistAccess);
      const before = yield* readPlaylist(account, id);
      if (before.name !== name_now || accessOf(before) !== access_now) {
        return yield* new NotWhatWasApproved({ id, what: "playlist" });
      }
      // Spotify refuses to make a public playlist collaborative, or a collaborative one public: such a
      // one is made private first.
      const through = access_now !== "private" && access !== "private";
      yield* sendPlaylistChange(
        account,
        id,
        fieldsOf(through ? "private" : access)
      );
      if (through) {
        const log = yield* EvlogLogger;
        yield* sendPlaylistChange(account, id, fieldsOf(access)).pipe(
          Effect.tapError(({ _tag }) =>
            Effect.sync(() => {
              log.set({ spotify: { after_private: _tag } });
            })
          ),
          // The first change is out, so the look below says what it is now.
          Effect.ignore
        );
      }
      // The change is out: not being able to look is no reason to send it again.
      const now = yield* accessAfter(account, id);
      if (now !== access) {
        return yield* new OtherAccess({ access: now, id, made: false });
      }
      return { access, id };
    })
);

/**
 * Who can open and change it afterwards, as Spotify's own pages say it:
 * https://developer.spotify.com/documentation/web-api/concepts/playlists and
 * https://support.spotify.com/us/article/playlist-privacy-and-access/
 */
const THEN = {
  collaborative:
    "Let everyone who can open it add, remove and reorder its songs",
  private: "Make private: only you and people you invite can open it",
  public:
    "Make PUBLIC: anyone with the link can open it, search finds it, it may show on your profile",
} as const;

/** What others lose by it. */
const NO_LONGER = {
  collaborative: "; others can no longer change it",
  private: "",
  public: "; others with only the link no longer can open it",
} as const;

export const describeSetPlaylistAccessLive = implementDescription(
  describeSetPlaylistAccess,
  ({
    access,
    access_now,
    account,
    id,
    name_now,
  }: typeof setPlaylistAccess.input.Type) =>
    fitted(
      (most) =>
        `${THEN[access]}${NO_LONGER[access_now]}. Spotify playlist ${quoted(name_now, most)}`,
      account,
      id
    )
);

export const approvedLive = [
  setPlaylistAccessLive,
  describeSetPlaylistAccessLive,
] as const;
