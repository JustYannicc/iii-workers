// Moving a video within a playlist, and reporting a video: two changes the Data API makes, each
// after the channel check (api.ts). https://developers.google.com/youtube/v3/docs/playlistItems/update
// https://developers.google.com/youtube/v3/docs/videos/reportAbuse
import { given, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { playlistItems, read, requireChannel, write } from "./api.ts";
import { movePlaylistItem, reportReasons, reportVideo } from "./contracts.ts";
import { service } from "./service.ts";
import { pageOf } from "./shapes.ts";

const note = (fields: Record<string, unknown>) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ youtube: fields });
  });

/** Find the video's entry on the playlist, then put it at the position. 52 units. */
export const movePlaylistItemLive = implement(
  movePlaylistItem,
  ({ account, item_id, list, position }) =>
    Effect.gen(function* moving() {
      yield* requireChannel(account);
      const found = yield* playlistItems(account, list, {
        maxResults: 1,
        videoId: item_id,
      });
      const [entry] = found.items;
      if (entry === undefined) {
        return yield* new ServiceRefused({
          reason: `The video ${item_id} is not on the playlist ${list}.`,
          service: service.service.name,
          status: 404,
        });
      }
      yield* write(
        account,
        "PUT",
        "playlistItems",
        { part: "snippet" },
        {
          id: entry.id,
          snippet: {
            playlistId: list,
            position,
            resourceId: { kind: "youtube#video", videoId: item_id },
          },
        }
      );
      yield* note({ moved: position, units: 52 });
      return {};
    })
);

const ReasonAnswer = Schema.Struct({
  id: Schema.String,
  snippet: Schema.Struct({
    label: Schema.String,
    secondaryReasons: Schema.optionalKey(
      Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String }))
    ),
  }),
});

/** The reasons to report a video for. 1 unit. */
export const reportReasonsLive = implement(
  reportReasons,
  ({ account, language }) =>
    read(
      account,
      "videoAbuseReportReasons",
      { hl: language, part: "snippet" },
      pageOf(ReasonAnswer)
    ).pipe(
      Effect.map(({ items }) => ({
        reasons: items.map(({ id, snippet }) => ({
          id,
          label: snippet.label,
          secondary: snippet.secondaryReasons ?? [],
        })),
      })),
      Effect.tap(note({ units: 1 }))
    )
);

/** Report the video. 51 units with the channel check. */
export const reportVideoLive = implement(reportVideo, (input) =>
  Effect.gen(function* reporting() {
    yield* requireChannel(input.account);
    yield* write(
      input.account,
      "POST",
      "videos/reportAbuse",
      {},
      given({
        comments: input.comments,
        language: input.language,
        reasonId: input.reason_id,
        secondaryReasonId: input.secondary_reason_id,
        videoId: input.id,
      })
    );
    yield* note({ reported: input.reason_id, units: 51 });
    return {};
  })
);

export const moves = [
  movePlaylistItemLive,
  reportReasonsLive,
  reportVideoLive,
] as const;
