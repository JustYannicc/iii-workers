/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Chat and clips through Helix: writing in a channel's chat, a channel's clips, and making one.
// Reading chat as it happens needs a socket and is in contracts-refusals.ts.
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
  bare,
  cutSized,
  exact,
  line,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import { Instant } from "watching/backend";

import { asWrite } from "./routes.ts";
import { service } from "./service.ts";
import {
  cursor,
  first,
  Login,
  NextCursor,
  optional,
  TwitchId,
} from "./shapes.ts";

const { account, Failure } = service;

/**
 * The login given does not name the channel of the id given: the person approved a call naming one
 * channel, and the id is another's. Nothing was sent.
 */
export class WrongChannel extends Schema.TaggedError<WrongChannel>()(
  "WrongChannel",
  {
    channel_id: Schema.String,
    channel_login: Schema.String,
    reason: Schema.String,
  }
) {
  override get message() {
    return `twitch.tv/${this.channel_login} is not the channel with id ${this.channel_id}: ${this.reason} Nothing was sent.`;
  }
}

/** What a function that writes to other people can fail with. */
export const SendFailure = Schema.Union([
  Failure,
  NeedsPersonApproval,
  WrongChannel,
]);

/**
 * The longest text a person approves: approval-gate's card shows strings up to 256 characters, and
 * a call holding more than it shows is refused (person-approval).
 */
const SHOWN = 256;

const TOO_LONG =
  "leave out what makes it long, or let them do it on Twitch themselves";

/** The input of a chat message, held to the line the person reads. */
export const chatMessage = asked(
  Schema.Struct({
    account,
    channel_id: TwitchId,
    channel_login: Login.annotate({
      description:
        "The channel's login, which the person reads when approving; it must name the channel of channel_id.",
    }),
    message: Schema.NonEmptyString.check(Schema.isMaxLength(SHOWN)).annotate({
      description:
        "What to write, 256 characters at most (all the person's approval shows; Twitch takes 500); emote names become emotes.",
    }),
    reply_to: optional(
      Schema.NonEmptyString.check(Schema.isMaxLength(SHOWN)),
      "The id of the chat message this answers."
    ),
  }),
  ({ account: named, channel_id, channel_login, message, reply_to }) =>
    approvalLine(
      line`Write ${cutSized(message)} in the chat of ${bare(`twitch.tv/${channel_login}`)}${reply_to === undefined ? nothing : line`, as a reply to message ${exact(reply_to)}, ${shorter(own("which mentions that message's writer"), own("mentioning its writer"))}`}`,
      { account: named, id: channel_id }
    ),
  undefined,
  TOO_LONG
);

/**
 * Writes to other people in the person's name (`onBehalf: "sends"`): it runs only after the
 * person approves exactly this call in approval-gate (person-approval), so it belongs in the
 * deployment's `always_ask`.
 */
export const sendChat = defineFunction({
  title: "Write in a channel's chat",
  approvalDescribe: describeId({ id: "twitch::chat::send" }),
  description:
    "Writes a message in a Twitch channel's chat as the person, or replies to one message there, only once the person approved exactly this call: otherwise NeedsPersonApproval, and nothing is sent. Twitch may drop it (slow mode, followers-only, a ban); dropped says why.",
  error: SendFailure,
  guard: asWrite,
  id: "twitch::chat::send",
  onBehalf: "sends",
  input: chatMessage.input,
  output: Schema.Struct({
    dropped: optional(
      Schema.Struct({ code: Schema.String, message: Schema.String }),
      "Why Twitch did not post it, such as slow_mode or followers_only_mode."
    ),
    message_id: Schema.String,
    sent: Schema.Boolean,
  }),
});

export const Clip = Schema.Struct({
  channel: Schema.Struct({ id: Schema.String, name: Schema.String }),
  created_at: Schema.String,
  creator: Schema.Struct({ id: Schema.String, name: Schema.String }),
  duration_seconds: Schema.Finite,
  featured: Schema.Boolean,
  id: Schema.String,
  thumbnail: Schema.String,
  title: Schema.String,
  url: Schema.String,
  video_id: Schema.NullOr(Schema.String).annotate({
    description: "The VOD it was cut from, when Twitch still has it.",
  }),
  views: Schema.Int,
});
export type Clip = typeof Clip.Type;

export const listClips = defineFunction({
  title: "List a channel's clips",
  description:
    "A Twitch channel's clips, most viewed first, optionally only those made in a time window or only featured ones.",
  error: Failure,
  id: "twitch::clips::list",
  input: Schema.Struct({
    account,
    channel_id: TwitchId,
    cursor,
    featured: optional(
      Schema.Boolean,
      "Only featured clips, or only the others."
    ),
    limit: first(100, 20),
    since: optional(Instant, "Only clips made at or after this time."),
    until: optional(
      Instant,
      "Only clips made before this time; a week after since unless given, and a week before this when since is not given."
    ),
  }),
  output: Schema.Struct({ clips: Schema.Array(Clip), next_cursor: NextCursor }),
  readOnly: true,
});

/** What the person approving a chat message reads; approval-gate calls it. It changes nothing. */
export const describeSendChat = describeContract({
  ...sendChat,
  input: chatMessage.described,
});

/** How long a clip is that names no length. */
const CLIP_SECONDS = 30;

/** The input of a new clip, held to the line the person reads. */
export const newClip = asked(
  Schema.Struct({
    account,
    channel_id: TwitchId,
    channel_login: Login.annotate({
      description:
        "The channel's login, which the person reads when approving; it must name the channel of channel_id.",
    }),
    duration_seconds: optional(
      Schema.Finite.check(Schema.isBetween({ maximum: 60, minimum: 5 })),
      "How long, 5 to 60 seconds; 30 unless given."
    ),
    title: optional(
      Schema.NonEmptyString.check(Schema.isMaxLength(SHOWN)),
      "The clip's title, 256 characters at most (all the person's approval shows); Twitch's unless given."
    ),
  }),
  ({ account: named, channel_id, channel_login, duration_seconds, title }) =>
    approvalLine(
      line`Publish a public clip, under your name, of the last ${duration_seconds ?? CLIP_SECONDS} seconds of the stream of ${bare(`twitch.tv/${channel_login}`)}${title === undefined ? nothing : line`, titled ${cutSized(title)}`}`,
      { account: named, id: channel_id }
    ),
  undefined,
  TOO_LONG
);

/** Publishes a clip under the person's name (`onBehalf: "sends"`), on their approval of exactly it. */
export const createClip = defineFunction({
  title: "Clip a live stream",
  approvalDescribe: describeId({ id: "twitch::clips::create" }),
  description:
    "Clips the last seconds of a live Twitch channel as the person, only once the person approved exactly this call: otherwise NeedsPersonApproval, and nothing is made. Twitch makes it in the background; edit_url trims and titles it within a day.",
  error: SendFailure,
  guard: asWrite,
  id: "twitch::clips::create",
  onBehalf: "sends",
  input: newClip.input,
  output: Schema.Struct({
    edit_url: Schema.String.annotate({
      description:
        "Where the person trims, titles and publishes it, for 24 hours.",
    }),
    id: Schema.String,
  }),
});

/** What the person approving a clip reads; approval-gate calls it. It changes nothing. */
export const describeCreateClip = describeContract({
  ...createClip,
  input: newClip.described,
});
