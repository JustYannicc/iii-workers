// Moving a video within a playlist, after the channel check (api.ts), and the reasons to report a
// video for; reporting one is held. https://developers.google.com/youtube/v3/docs/playlistItems/update
// https://developers.google.com/youtube/v3/docs/videos/reportAbuse
import { ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, refusing } from "person-approval";

import { playlistItems, read, requireChannel, write } from "./api.ts";
import {
  describeReport,
  movePlaylistItem,
  reportReasons,
  reportVideo,
} from "./contracts.ts";
import { accountWords } from "./elsewhere.ts";
import { notOffered } from "./failures.ts";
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

/**
 * A report is made in the person's name against someone else's video (onBehalf "sends"): it is
 * marked for the person's approval of exactly this report (person-approval), and refuses with
 * NotOffered first, before any approval is asked for or used, so nothing is sent.
 */
const REPORTING = {
  capability: "reporting a video",
  reason:
    "This worker sends no reports: a report is a judgement about someone else's video, which the person makes themselves.",
  route:
    "YouTube's own app: the video's Report menu, where the person reports it themselves.",
};

export const reportVideoLive = implement(
  reportVideo,
  refusing(reportVideo, () => notOffered(REPORTING))
);

/** What the person approving a report reads: which video, why, from which account. */
export const describeReportLive = implementDescription(
  describeReport,
  ({
    account,
    comments,
    id,
    reason_id,
    secondary_reason_id,
  }: typeof reportVideo.input.Type) =>
    `Report YouTube video ${id} for reason ${reason_id}${secondary_reason_id === undefined ? "" : ` (${secondary_reason_id})`} from ${accountWords(account)}${comments === undefined ? "" : `, adding: ${comments}`}`
);

export const moves = [movePlaylistItemLive, reportReasonsLive] as const;
