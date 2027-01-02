/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The person's own Twitch settings that Helix reaches: who they block, the colour of their name in
// chat, the emotes they can use, and their bio.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import {
  approvalLine,
  asked,
  cutSized,
  line,
  takesOnly,
} from "person-approval/line";

import { asWrite } from "./routes.ts";
import { service } from "./service.ts";
import {
  Channel,
  cursor,
  first,
  NextCursor,
  optional,
  TwitchId,
} from "./shapes.ts";

const { account, Failure } = service;

export const listBlocks = defineFunction({
  title: "List users you blocked",
  description:
    "The Twitch users the person blocks, the most recently blocked first.",
  error: Failure,
  id: "twitch::blocks::list",
  input: Schema.Struct({ account, cursor, limit: first(100, 20) }),
  output: Schema.Struct({
    next_cursor: NextCursor,
    users: Schema.Array(Channel),
  }),
  readOnly: true,
});

export const setBlocked = defineFunction({
  title: "Block or unblock a user",
  description:
    "Blocks a Twitch user for the person, or unblocks them: a blocked user cannot whisper them or gift them subs, and the person no longer sees their messages in chat.",
  error: Failure,
  guard: asWrite,
  id: "twitch::blocks::set",
  // Twitch tells the blocked user nothing: only the person's own settings change.
  onBehalf: "nobody_else",
  input: takesOnly(
    Schema.Struct({
      account,
      blocked: Schema.Boolean.annotate({
        description: "true to block, false to unblock.",
      }),
      user_id: TwitchId,
    })
  ),
  output: Schema.Struct({}),
});

export const ChatColor = Schema.String.check(
  Schema.isPattern(
    /^(?:#[0-9A-Fa-f]{6}|blue|blue_violet|cadet_blue|chocolate|coral|dodger_blue|firebrick|golden_rod|green|hot_pink|orange_red|red|sea_green|spring_green|yellow_green)$/u
  )
).annotate({
  description:
    "One of Twitch's named colours (blue, blue_violet, cadet_blue, chocolate, coral, dodger_blue, firebrick, golden_rod, green, hot_pink, orange_red, red, sea_green, spring_green, yellow_green), or a hex colour such as #9146FF for Turbo and Prime members.",
});

export const getChatColor = defineFunction({
  title: "Show your chat colour",
  description:
    "The colour of the person's name in Twitch chat, as a hex code; empty when they never chose one.",
  error: Failure,
  id: "twitch::chat-color::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ color: Schema.String }),
  readOnly: true,
});

export const setChatColor = defineFunction({
  title: "Set your chat colour",
  approvalDescribe: describeId({ id: "twitch::chat-color::set" }),
  description:
    "Sets the colour of the person's name in Twitch chat, which everyone in a chat they write in sees, only once the person approved exactly this call: otherwise NeedsPersonApproval, and nothing changes.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  guard: asWrite,
  id: "twitch::chat-color::set",
  input: takesOnly(Schema.Struct({ account, color: ChatColor })),
  // Everyone in a chat the person writes in sees their name in it, wherever they write.
  onBehalf: "sends",
  output: Schema.Struct({}),
});
export const describeSetChatColor = describeContract(setChatColor);

export const Emote = Schema.Struct({
  channel_id: Schema.NullOr(Schema.String).annotate({
    description: "The channel whose emote it is; null for Twitch's own.",
  }),
  id: Schema.String,
  image: Schema.String.annotate({
    description: "A picture of it, as an address.",
  }),
  name: Schema.String.annotate({
    description: "What to type in chat to use it.",
  }),
  type: Schema.String.annotate({
    description:
      "Where it comes from, such as subscriptions, follower, bitstier or globals.",
  }),
});

export const listEmotes = defineFunction({
  title: "List your emotes",
  description:
    "The emotes the person can use in Twitch chat, everywhere or in one channel: Twitch's own, and those their subs, follows and Bits unlock.",
  error: Failure,
  id: "twitch::emotes::list",
  input: Schema.Struct({
    account,
    channel_id: optional(
      TwitchId,
      "Also this channel's follower emotes, which the person can use there when they follow it."
    ),
    cursor,
  }),
  output: Schema.Struct({
    emotes: Schema.Array(Emote),
    next_cursor: NextCursor,
  }),
  readOnly: true,
});

/** The input of a new bio, held to the line the person reads. */
export const bio = asked(
  Schema.Struct({
    account,
    description: Schema.String.check(Schema.isMaxLength(256)).annotate({
      description:
        "The bio, 256 characters at most (all the person's approval shows); empty clears it.",
    }),
  }),
  ({ account: named, description }) =>
    approvalLine(
      description === ""
        ? line`Clear the public bio on Twitch`
        : line`Set the public bio on Twitch, which anyone can read, to ${cutSized(description)}`,
      { account: named }
    )
);

export const setProfile = defineFunction({
  title: "Change your bio",
  approvalDescribe: describeId({ id: "twitch::profile::set" }),
  description:
    "Sets the bio on the person's Twitch profile, which anyone visiting their channel reads, only once the person approved exactly this call: otherwise NeedsPersonApproval, and nothing changes.",
  error: Schema.Union([Failure, NeedsPersonApproval]),
  guard: asWrite,
  id: "twitch::profile::set",
  input: bio.input,
  // Anyone visiting the channel reads it: it tells others something in the person's name.
  onBehalf: "sends",
  output: Schema.Struct({ description: Schema.String }),
});
export const describeSetProfile = describeContract({
  ...setProfile,
  input: bio.described,
});
