// Blocks, chat colour, emotes and the bio: one Helix request each, through connect. A function that needs a
// scope checks the sign-in has it first: Twitch answers a missing one with 401, which connect takes
// for a sign-in that ended.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  getChatColor,
  listBlocks,
  listEmotes,
  setBlocked,
  setChatColor,
  describeSetChatColor,
  describeSetProfile,
  setProfile,
} from "./contracts-account.ts";
import { send } from "./helix.ts";
import { service } from "./service.ts";
import { Page } from "./shapes.ts";
import { asAccount } from "./social.ts";
import { nextOf, requireScope, whoIs } from "./twitch.ts";

export const BLOCKS_SCOPE = "user:manage:blocked_users";
export const COLOR_SCOPE = "user:manage:chat_color";
export const EMOTES_SCOPE = "user:read:emotes";
export const PROFILE_SCOPE = "user:edit";

const BlockedAnswer = Schema.Struct({
  display_name: Schema.String,
  user_id: Schema.String,
  user_login: Schema.String,
});

export const listBlocksLive = implement(
  listBlocks,
  ({ account, cursor, limit }) =>
    Effect.gen(function* blocks() {
      const log = yield* EvlogLogger;
      const who = yield* whoIs(account);
      yield* requireScope(who, BLOCKS_SCOPE);
      const page = yield* send({
        account: who.account,
        method: "GET",
        path: "/helix/users/blocks",
        query: {
          after: cursor,
          broadcaster_id: who.userId,
          first: limit ?? 20,
        },
      }).pipe(service.as(Page(BlockedAnswer)));
      log.set({ twitch: { blocked: page.data.length } });
      return {
        next_cursor: page.data.length === 0 ? null : nextOf(page.pagination),
        users: page.data.map((user) => ({
          id: user.user_id,
          login: user.user_login,
          name: user.display_name,
        })),
      };
    })
);

export const setBlockedLive = implement(
  setBlocked,
  ({ account, blocked, user_id }) =>
    Effect.gen(function* block() {
      const log = yield* EvlogLogger;
      const who = yield* whoIs(account);
      yield* requireScope(who, BLOCKS_SCOPE);
      yield* send({
        account: who.account,
        method: blocked ? "PUT" : "DELETE",
        path: "/helix/users/blocks",
        query: { target_user_id: user_id },
      });
      // Whom the person blocks stays off the wide event: only that one was blocked or unblocked.
      log.set({ twitch: { blocked } });
      return {};
    })
);

const ColorAnswer = Schema.Struct({
  data: Schema.NullOr(Schema.Array(Schema.Struct({ color: Schema.String }))),
});

export const getChatColorLive = implement(getChatColor, ({ account }) =>
  Effect.gen(function* color() {
    const log = yield* EvlogLogger;
    const who = yield* whoIs(account);
    const answer = yield* send({
      account: who.account,
      method: "GET",
      path: "/helix/chat/color",
      query: { user_id: who.userId },
    }).pipe(service.as(ColorAnswer));
    const found = answer.data?.[0]?.color ?? "";
    log.set({ twitch: { color_set: found !== "" } });
    return { color: found };
  })
);

export const setChatColorLive = implement(setChatColor, ({ account, color }) =>
  Effect.gen(function* paint() {
    // Everyone in a chat the person writes in sees it: only on their approval of exactly this.
    yield* requirePersonApproval(setChatColor);
    const log = yield* EvlogLogger;
    const who = yield* whoIs(account);
    yield* requireScope(who, COLOR_SCOPE);
    // Connect encodes the query, so a hex colour's # arrives as Twitch asks: URL-encoded.
    yield* send({
      account: who.account,
      method: "PUT",
      path: "/helix/chat/color",
      query: { color, user_id: who.userId },
    });
    log.set({ twitch: { color } });
    return {};
  })
);

const EmoteAnswer = Schema.Struct({
  emote_type: Schema.String,
  format: Schema.Array(Schema.String),
  id: Schema.String,
  name: Schema.String,
  owner_id: Schema.String,
});

const EmotesAnswer = Schema.Struct({
  data: Schema.Array(EmoteAnswer),
  pagination: Schema.optionalKey(
    Schema.Struct({ cursor: Schema.optionalKey(Schema.String) })
  ),
  template: Schema.String,
});

/** An emote's picture from Twitch's template: static when there is one, dark theme, 1x. */
const imageOf = (template: string, emote: typeof EmoteAnswer.Type) =>
  template
    .replace("{{id}}", emote.id)
    .replace(
      "{{format}}",
      emote.format.includes("static") ? "static" : (emote.format[0] ?? "static")
    )
    .replace("{{theme_mode}}", "dark")
    .replace("{{scale}}", "1.0");

export const listEmotesLive = implement(
  listEmotes,
  ({ account, channel_id, cursor }) =>
    Effect.gen(function* emotes() {
      const log = yield* EvlogLogger;
      const who = yield* whoIs(account);
      yield* requireScope(who, EMOTES_SCOPE);
      const answer = yield* send({
        account: who.account,
        method: "GET",
        path: "/helix/chat/emotes/user",
        query: {
          after: cursor,
          broadcaster_id: channel_id,
          user_id: who.userId,
        },
      }).pipe(service.as(EmotesAnswer));
      log.set({ twitch: { emotes: answer.data.length } });
      return {
        emotes: answer.data.map((emote) => ({
          channel_id:
            emote.owner_id === "" || emote.owner_id === "0"
              ? null
              : emote.owner_id,
          id: emote.id,
          image: imageOf(answer.template, emote),
          name: emote.name,
          type: emote.emote_type,
        })),
        next_cursor:
          answer.data.length === 0 ? null : nextOf(answer.pagination),
      };
    })
);

const ProfileAnswer = Schema.Struct({
  data: Schema.Array(Schema.Struct({ description: Schema.String })),
});

export const setProfileLive = implement(
  setProfile,
  ({ account, description }) =>
    Effect.gen(function* profile() {
      // Anyone visiting the channel reads it: only on the person's approval of exactly this.
      yield* requirePersonApproval(setProfile);
      const log = yield* EvlogLogger;
      const who = yield* whoIs(account);
      yield* requireScope(who, PROFILE_SCOPE);
      const answer = yield* send({
        account: who.account,
        method: "PUT",
        path: "/helix/users",
        query: { description },
      }).pipe(service.as(ProfileAnswer));
      // What the bio says stays off the wide event.
      log.set({ twitch: { bio_set: description !== "" } });
      return { description: answer.data[0]?.description ?? description };
    })
);

/** What the person approving a new chat colour reads. */
export const describeSetChatColorLive = implementDescription(
  describeSetChatColor,
  ({ account, color }: typeof setChatColor.input.Type) =>
    `Show the name of ${asAccount(account)} in Twitch chat in ${color}, which everyone in a chat it writes in sees`
);

/** What the person approving a new bio reads. */
export const describeSetProfileLive = implementDescription(
  describeSetProfile,
  ({ account, description }: typeof setProfile.input.Type) =>
    description === ""
      ? `Clear the public bio of ${asAccount(account)} on Twitch`
      : `Set the public bio of ${asAccount(account)} on Twitch to ${JSON.stringify(description)}`
);

export const accountLive = [
  listBlocksLive,
  setBlockedLive,
  getChatColorLive,
  describeSetChatColorLive,
  listEmotesLive,
  describeSetProfileLive,
] as const;
