// What a person does on twitch.tv beyond watching and chatting that Helix gives this worker no
// request for: reporting someone, a channel's notification bell, following a category, a hype
// train, playing video, and what a moderator, a broadcaster, an extension or the account's own
// settings do. Each refuses with NotOffered, naming its route. Reporting, moderating, the person's
// own channel and the account's settings reach someone else in the person's name, and an
// extension can spend their Bits: each is marked for the person's approval of exactly that call
// (person-approval) and declares why it refuses.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import {
  ApprovedRefusal,
  channel_login,
  Done,
  gapped,
  shownText,
} from "./contracts-refusals.ts";
import { asWrite, WEB_SESSION } from "./routes.ts";
import { service } from "./service.ts";
import { Login, optional, TwitchId } from "./shapes.ts";

const { account } = service;

const user_login = Login.annotate({
  description:
    "The user's login, which the person reads when approving; it must name the user of user_id.",
});

export const sendReport = gapped(
  "Reports a Twitch user, their stream or their chat to Twitch, as the person.",
  {
    capability: "reporting a user or a stream",
    reason: "Twitch's API takes no reports; its site and apps do.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Report someone (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::reports::send" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::reports::send",
      input: takesOnly(
        Schema.Struct({
          about: Schema.Literals(["user", "stream", "chat"]).annotate({
            description:
              "What is reported: the user, their live stream, or what they wrote in chat.",
          }),
          account,
          reason: Schema.NonEmptyString.check(Schema.isMaxLength(256)).annotate(
            {
              description:
                "Why, in the person's words, 256 characters at most (all the person's approval shows).",
            }
          ),
          user_id: TwitchId,
          user_login,
        })
      ),
      // Twitch's staff act on it against someone else, on the person's word.
      onBehalf: "sends",
      output: Done,
    })
);
export const describeSendReport = describeContract(sendReport);

export const setNotifications = gapped(
  "Turns a followed channel's notification bell on or off: whether Twitch tells the person when it goes live.",
  {
    capability: "a channel's notification bell",
    reason:
      "Helix has no request for a viewer's notification settings; the channel's page sets the bell.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Change notifications (not offered)",
      ...parts,
      guard: asWrite,
      id: "twitch::notifications::set",
      // The person's own setting: nobody else is told.
      onBehalf: "nobody_else",
      refuses,
      input: takesOnly(
        Schema.Struct({
          account,
          channel_id: TwitchId,
          notify: Schema.Boolean.annotate({
            description: "true for the bell on, false for off.",
          }),
        })
      ),
      output: Done,
    })
);

export const followCategory = gapped(
  "Follows or unfollows a Twitch category, such as a game.",
  {
    capability: "following a category",
    reason:
      "Helix has no request for following a category; only Twitch's site and apps follow one.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Follow a category (not offered)",
      ...parts,
      guard: asWrite,
      id: "twitch::categories::follow",
      // A category has no owner to tell: only the person's own list changes.
      onBehalf: "nobody_else",
      refuses,
      input: takesOnly(
        Schema.Struct({
          account,
          category_id: TwitchId,
          following: Schema.Boolean.annotate({
            description: "true to follow, false to unfollow.",
          }),
        })
      ),
      output: Done,
    })
);

export const getHypeTrain = gapped(
  "The hype train running in a Twitch channel now: its level, and how far to the next.",
  {
    capability: "seeing a channel's hype train",
    reason:
      "Helix shows a channel's hype train to its broadcaster only; a viewer sees it on the channel's page.",
    route: WEB_SESSION,
  },
  (parts) =>
    defineFunction({
      title: "Show a Hype Train (not offered)",
      ...parts,
      id: "twitch::hype-train::get",
      input: Schema.Struct({ account, channel_id: TwitchId }),
      output: Schema.Struct({
        hype_train: Schema.NullOr(
          Schema.Struct({
            ends_at: Schema.String,
            goal: Schema.Int,
            level: Schema.Int,
            progress: Schema.Int,
          })
        ),
      }),
      readOnly: true,
    })
);

export const playVideo = gapped(
  "Plays a live stream or a video for the person.",
  {
    capability: "watching a stream or a video",
    reason:
      "Helix gives each stream's and video's address (url on every stream and video here), never the video itself: it plays only in Twitch's player.",
    route:
      "Twitch's player: the url, opened on twitch.tv or in Twitch's apps, signed in as the person.",
  },
  (parts) =>
    defineFunction({
      title: "Play a video (not offered)",
      ...parts,
      id: "twitch::videos::play",
      input: Schema.Struct({
        account,
        url: Schema.String.check(
          Schema.isPattern(/^https:\/\/www\.twitch\.tv\//u)
        ).annotate({
          description: "The stream's or video's url, as listed here.",
        }),
      }),
      output: Done,
      readOnly: true,
    })
);

export const moderate = gapped(
  "Times out, bans or unbans a user in the chat of a Twitch channel the person moderates.",
  {
    capability: "moderating a channel's chat",
    reason:
      "This worker is a viewer's and asks for no moderator scopes, so Twitch refuses it a moderator's requests.",
    route:
      "Helix, signed in with moderator:manage:banned_users: POST /helix/moderation/bans for a timeout or a ban, DELETE /helix/moderation/bans to unban; or the channel's chat on twitch.tv.",
  },
  (parts, refuses) =>
    defineFunction({
      title: "Moderate a chat (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::moderation::act" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::moderation::act",
      input: takesOnly(
        Schema.Struct({
          account,
          action: Schema.Literals(["timeout", "ban", "unban"]),
          channel_id: TwitchId,
          channel_login,
          duration_seconds: optional(
            Schema.Int.check(
              Schema.isBetween({ maximum: 1_209_600, minimum: 1 })
            ),
            "How long a timeout lasts, up to two weeks; 600 unless given."
          ),
          reason: optional(
            shownText,
            "Why, as the user is told; 256 characters at most."
          ),
          user_id: TwitchId,
          user_login,
        })
      ),
      // It acts on someone else, in a channel others read, in the person's name.
      onBehalf: "sends",
      output: Done,
    })
);
export const describeModerate = describeContract(moderate);

export const updateChannel = gapped(
  "Changes the person's own channel: its title and category. Going live, raids, and running polls and predictions belong to the same broadcaster's tools.",
  {
    capability: "running their own channel",
    reason:
      "This worker is a viewer's and asks for no broadcaster scopes; a stream itself is sent by a broadcasting program, not a request.",
    route:
      "Helix, signed in with channel:manage:broadcast (PATCH /helix/channels) and the other channel:manage scopes, or Twitch's creator dashboard; a stream is sent from a broadcasting program such as OBS or Twitch Studio.",
  },
  (parts, refuses) =>
    defineFunction({
      title: "Change your channel (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::channel::update" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::channel::update",
      input: takesOnly(
        Schema.Struct({
          account,
          category_id: optional(TwitchId, "The category to stream in."),
          title: optional(shownText, "The stream's title."),
        })
      ),
      // Every viewer and follower sees the channel's title and category.
      onBehalf: "sends",
      output: Done,
    })
);
export const describeUpdateChannel = describeContract(updateChannel);

export const useExtension = gapped(
  "Uses one of a Twitch channel's extensions, such as a poll, a leaderboard or a game overlay.",
  {
    capability: "using a channel's extensions",
    reason:
      "An extension is its developer's own page, run in a frame inside Twitch's player; no request reaches what a person does in it.",
    route: "Twitch's player on twitch.tv, signed in as the person.",
  },
  (parts, refuses) =>
    defineFunction({
      title: "Use an extension (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::extensions::use" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::extensions::use",
      input: takesOnly(
        Schema.Struct({
          account,
          channel_id: TwitchId,
          channel_login,
          extension_id: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
        })
      ),
      // An extension can take the person's Bits, and shows what they do to the channel.
      onBehalf: "spends",
      output: Done,
    })
);
export const describeUseExtension = describeContract(useExtension);

export const changeAccountSettings = gapped(
  "Changes one of the account's own settings: its display name, picture or banner, its email, password or two-factor sign-in. The bio is twitch::profile::set.",
  {
    capability: "changing the account's settings and security",
    reason:
      "Helix changes only a user's bio; the rest is changed by the person on Twitch's settings page, and the account's security only there.",
    route: "twitch.tv/settings, by the person.",
  },
  (parts, refuses) =>
    defineFunction({
      title: "Change account settings (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::account-settings::change" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::account-settings::change",
      input: takesOnly(
        Schema.Struct({
          account,
          setting: Schema.Literals([
            "display_name",
            "picture",
            "banner",
            "email",
            "password",
            "two_factor",
          ]),
        })
      ),
      // Others see the display name, picture and banner; the rest is the account's security.
      onBehalf: "sends",
      output: Done,
    })
);
export const describeChangeAccountSettings = describeContract(
  changeAccountSettings
);
