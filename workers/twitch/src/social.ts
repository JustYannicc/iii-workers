// Chat and clips: one Helix request each, through connect. A write first checks the sign-in has
// its scope, since Twitch answers a missing one with 401 and connect would sign the account out.
import { UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  createClip,
  describeCreateClip,
  describeSendChat,
  listClips,
  sendChat,
} from "./contracts-social.ts";
import type { Clip } from "./contracts-social.ts";
import { send } from "./helix.ts";
import { service } from "./service.ts";
import { Page } from "./shapes.ts";
import { nextOf, requireChannel, requireScope, whoIs } from "./twitch.ts";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

export const CHAT_SCOPE = "user:write:chat";
export const CLIPS_SCOPE = "clips:edit";

const SentAnswer = Schema.Struct({
  drop_reason: Schema.NullOr(
    Schema.Struct({ code: Schema.String, message: Schema.String })
  ),
  is_sent: Schema.Boolean,
  message_id: Schema.String,
});

export const sendChatLive = implement(
  sendChat,
  ({ account, channel_id, channel_login, message, reply_to }) =>
    Effect.gen(function* writing() {
      // It goes to other people in the person's name: only on their approval of exactly this.
      yield* requirePersonApproval(sendChat);
      const log = yield* EvlogLogger;
      const who = yield* whoIs(account);
      yield* requireScope(who, CHAT_SCOPE);
      // The person approved the channel by its login: what is sent goes to the id, so they match.
      yield* requireChannel(who.account, channel_id, channel_login);
      const body =
        reply_to === undefined
          ? { broadcaster_id: channel_id, message, sender_id: who.userId }
          : {
              broadcaster_id: channel_id,
              message,
              reply_parent_message_id: reply_to,
              sender_id: who.userId,
            };
      const answer = yield* send({
        account: who.account,
        body,
        method: "POST",
        path: "/helix/chat/messages",
      }).pipe(service.as(Page(SentAnswer)));
      const [sent] = answer.data;
      if (sent === undefined) {
        return yield* new UnexpectedAnswer({
          reason: "Twitch answered a chat message with nothing",
          service: "Twitch",
        });
      }
      log.set({
        twitch: {
          dropped: sent.drop_reason?.code,
          sent: sent.is_sent,
        },
      });
      const posted: Types.Mutable<typeof sendChat.output.Type> = {
        message_id: sent.message_id,
        sent: sent.is_sent,
      };
      if (sent.drop_reason !== null) {
        posted.dropped = sent.drop_reason;
      }
      return posted;
    })
);

const ClipAnswer = Schema.Struct({
  broadcaster_id: Schema.String,
  broadcaster_name: Schema.String,
  created_at: Schema.String,
  creator_id: Schema.String,
  creator_name: Schema.String,
  duration: Schema.Finite,
  id: Schema.String,
  is_featured: Schema.optionalKey(Schema.Boolean),
  thumbnail_url: Schema.String,
  title: Schema.String,
  url: Schema.String,
  video_id: Schema.String,
  view_count: Schema.Int,
});

const toClip = (clip: typeof ClipAnswer.Type): Clip => ({
  channel: { id: clip.broadcaster_id, name: clip.broadcaster_name },
  created_at: clip.created_at,
  creator: { id: clip.creator_id, name: clip.creator_name },
  duration_seconds: clip.duration,
  featured: clip.is_featured ?? false,
  id: clip.id,
  thumbnail: clip.thumbnail_url,
  title: clip.title,
  url: clip.url,
  video_id: clip.video_id === "" ? null : clip.video_id,
  views: clip.view_count,
});

export const listClipsLive = implement(
  listClips,
  ({ account, channel_id, cursor, featured, limit, since, until }) =>
    Effect.gen(function* clips() {
      const log = yield* EvlogLogger;
      const page = yield* send({
        account,
        method: "GET",
        path: "/helix/clips",
        query: {
          after: cursor,
          broadcaster_id: channel_id,
          ended_at: until,
          first: limit ?? 20,
          is_featured: featured,
          // Twitch reads ended_at only with started_at, a week before it unless given.
          started_at:
            since ??
            (until === undefined
              ? undefined
              : new Date(Date.parse(until) - WEEK_MS).toISOString()),
        },
      }).pipe(service.as(Page(ClipAnswer)));
      log.set({ twitch: { clips: page.data.length } });
      return {
        clips: page.data.map(toClip),
        next_cursor: page.data.length === 0 ? null : nextOf(page.pagination),
      };
    })
);

const CreatedAnswer = Schema.Struct({
  edit_url: Schema.String,
  id: Schema.String,
});

export const createClipLive = implement(
  createClip,
  ({ account, channel_id, channel_login, duration_seconds, title }) =>
    Effect.gen(function* create() {
      // A clip is published under the person's name: only on their approval of exactly this.
      yield* requirePersonApproval(createClip);
      const log = yield* EvlogLogger;
      const who = yield* whoIs(account);
      yield* requireScope(who, CLIPS_SCOPE);
      yield* requireChannel(who.account, channel_id, channel_login);
      const answer = yield* send({
        account: who.account,
        method: "POST",
        path: "/helix/clips",
        query: {
          broadcaster_id: channel_id,
          duration: duration_seconds,
          title,
        },
      }).pipe(service.as(Page(CreatedAnswer)));
      const [created] = answer.data;
      if (created === undefined) {
        return yield* new UnexpectedAnswer({
          reason:
            "Twitch answered a new clip with nothing; it may have been made",
          service: "Twitch",
        });
      }
      log.set({ twitch: { clip_made: true } });
      return created;
    })
);

/** Which account a call acts for, as the person approving it reads it. */
export const asAccount = (account: string | undefined) =>
  account === undefined ? "the default account" : `account ${account}`;

/** What the person approving a chat message reads: the text JSON-quoted, so its quotes cannot be misread. */
export const describeSendChatLive = implementDescription(
  describeSendChat,
  ({ account, channel_login, message, reply_to }: typeof sendChat.input.Type) =>
    `Write ${JSON.stringify(message)} in the chat of twitch.tv/${channel_login}${reply_to === undefined ? "" : `, as a reply to message ${reply_to}, which mentions that message's writer`}, from ${asAccount(account)}`
);

/** What the person approving a clip reads. */
export const describeCreateClipLive = implementDescription(
  describeCreateClip,
  ({
    account,
    channel_login,
    duration_seconds,
    title,
  }: typeof createClip.input.Type) =>
    `Publish a public clip, under your name, of the last ${duration_seconds ?? 30} seconds of ${channel_login}'s stream${title === undefined ? "" : `, titled ${JSON.stringify(title)}`}, from ${asAccount(account)}`
);

export const socialLive = [
  listClipsLive,
  describeSendChatLive,
  describeCreateClipLive,
] as const;

/** Those that send or publish something in the person's name: served behind the guard. */
export const sendsLive = [sendChatLive, createClipLive] as const;
