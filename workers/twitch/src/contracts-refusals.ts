/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a person can do in Twitch's own app that this worker does not do through Helix. Each has
// its function, with its name, input and output, so the gap is visible to a caller: it fails with
// NotOffered, saying why and naming the route that does it (refusals.ts). The writes among them
// are marked: following, a whisper and a poll vote send in the person's name; a prediction, a
// redemption, a cheer and a sub spend what is theirs. Each declares why it refuses.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  NeedsPersonApproval,
} from "person-approval/contract";
import { takesOnly } from "person-approval/line";
import { NotOffered } from "watching/backend";

import { asWrite, EVENTSUB, WEB_SESSION } from "./routes.ts";
import type { Gap } from "./routes.ts";
import { service } from "./service.ts";
import { Channel, first, Login, optional, TwitchId } from "./shapes.ts";

const { account, Failure } = service;

export const Refusal = Schema.Union([Failure, NotOffered]);

/**
 * What one that sends something to someone else in the person's name, or spends their money, can
 * fail with: it is marked onBehalf, so NeedsPersonApproval (person-approval) is among its failures,
 * though it refuses with NotOffered first.
 */
export const ApprovedRefusal = Schema.Union([
  Failure,
  NotOffered,
  NeedsPersonApproval,
]);

/** Text a person approves in full: approval-gate's card shows strings up to 256 characters. */
export const shownText = Schema.String.check(Schema.isMaxLength(256));

/**
 * A contract made from `make`, its gap attached for the handler that refuses. `refuses` is why, for
 * a send or a spend to declare (person-approval's `refusing` serves it).
 */
export const gapped = <C extends object>(
  does: string,
  gap: Gap,
  make: (
    parts: { description: string; error: typeof Refusal },
    refuses: string
  ) => C
) =>
  Object.assign(
    make(
      {
        description: `${does} It does not run here: ${gap.reason} It fails with NotOffered, whose route names what does it.`,
        error: Refusal,
      },
      `${gap.capability} is not offered here: ${gap.reason}`
    ),
    { gap }
  );

export const Done = Schema.Struct({});
const channel_id = TwitchId;
export const channel_login = Login.annotate({
  description:
    "The channel's login, which the person reads when approving; it must name the channel of channel_id.",
});

export const setFollowing = gapped(
  "Follows or unfollows a Twitch channel.",
  {
    capability: "following or unfollowing a channel",
    reason:
      "Twitch took following out of its API in 2021; only its own site and apps still follow.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Follow a channel (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::follows::set" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::follows::set",
      input: takesOnly(
        Schema.Struct({
          account,
          channel_id,
          channel_login,
          following: Schema.Boolean.annotate({
            description: "true to follow, false to unfollow.",
          }),
        })
      ),
      // The channel's owner sees a new follower: it tells someone else, in the person's name.
      onBehalf: "sends",
      output: Done,
    })
);
export const describeSetFollowing = describeContract(setFollowing);

const ChatMessage = Schema.Struct({
  id: Schema.String,
  sender: Channel,
  sent_at: Schema.String,
  text: Schema.String,
});

export const readChat = gapped(
  "The messages in a Twitch channel's chat as they are written.",
  {
    capability: "reading a channel's chat",
    reason:
      "Twitch keeps no chat history behind its API: chat comes live, over a connection held open as the person.",
    route: EVENTSUB,
  },
  (parts) =>
    defineFunction({
      title: "Read a channel's chat (not offered)",
      ...parts,
      id: "twitch::chat::read",
      input: Schema.Struct({ account, channel_id, limit: first(500, 100) }),
      output: Schema.Struct({ messages: Schema.Array(ChatMessage) }),
      readOnly: true,
    })
);

export const sendWhisper = gapped(
  "Whispers a Twitch user as the person.",
  {
    capability: "sending a whisper",
    reason:
      "Helix sends whispers, but answers a sender without a verified phone number with 401, which connect takes for a sign-in that ended: one whisper could sign the account out.",
    route:
      "this one Helix request (POST /helix/whispers, with the user:manage:whispers scope, so every account signs in again once), after connect tells a refused request from a refused token (see Needs from connect in the README).",
  },
  (parts, refuses) =>
    defineFunction({
      title: "Send a whisper (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::whispers::send" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::whispers::send",
      input: takesOnly(
        Schema.Struct({
          account,
          message: Schema.NonEmptyString.check(
            Schema.isMaxLength(256)
          ).annotate({
            description:
              "What to whisper, 256 characters at most (all the person's approval shows).",
          }),
          to_user_id: TwitchId,
          to_user_login: Login.annotate({
            description:
              "The user's login, which the person reads when approving; it must name the user of to_user_id.",
          }),
        })
      ),
      onBehalf: "sends",
      output: Done,
    })
);
export const describeSendWhisper = describeContract(sendWhisper);

export const listWhispers = gapped(
  "The whispers the person received.",
  {
    capability: "reading whispers",
    reason:
      "Twitch's API gives no whispers back; new ones come only as events, over a connection held open as the person.",
    route: `${EVENTSUB} Earlier ones: ${WEB_SESSION}`,
  },
  (parts) =>
    defineFunction({
      title: "Read whispers (not offered)",
      ...parts,
      id: "twitch::whispers::list",
      input: Schema.Struct({ account, limit: first(100, 20) }),
      output: Schema.Struct({ whispers: Schema.Array(ChatMessage) }),
      readOnly: true,
    })
);

export const buySubscription = gapped(
  "Subscribes to a Twitch channel, or gifts a sub to someone in it, paid with the person's saved payment method. It spends their money.",
  {
    capability: "subscribing or gifting a sub",
    reason:
      "Twitch's API cannot buy anything: a sub is a purchase on twitch.tv.",
    route: `${WEB_SESSION} Twitch's checkout stops for the person to confirm the payment.`,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Subscribe to a channel (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::subscriptions::buy" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::subscriptions::buy",
      onBehalf: "spends",
      input: takesOnly(
        Schema.Struct({
          account,
          channel_id,
          channel_login,
          gift_to_user_login: optional(
            Login,
            "Gift it to the user with this login; the person's own sub unless given."
          ),
          tier: Schema.Literals(["1000", "2000", "3000"]).annotate({
            description: "Tier 1, 2 or 3, as Twitch numbers them.",
          }),
        })
      ),
      output: Done,
    })
);
export const describeBuySubscription = describeContract(buySubscription);

const Outcome = Schema.Struct({
  id: Schema.String,
  points: Schema.Int,
  title: Schema.String,
  users: Schema.Int,
});

export const getPrediction = gapped(
  "The prediction open in a Twitch channel now, with its outcomes and what is on each.",
  {
    capability: "seeing a channel's prediction",
    reason:
      "Helix shows a channel's predictions only to its broadcaster and moderators; a viewer sees them on the channel's page.",
    route: WEB_SESSION,
  },
  (parts) =>
    defineFunction({
      title: "Show a prediction (not offered)",
      ...parts,
      id: "twitch::predictions::get",
      input: Schema.Struct({ account, channel_id }),
      output: Schema.Struct({
        prediction: Schema.NullOr(
          Schema.Struct({
            id: Schema.String,
            locks_at: Schema.String,
            outcomes: Schema.Array(Outcome),
            title: Schema.String,
          })
        ),
      }),
      readOnly: true,
    })
);

export const predict = gapped(
  "Puts some of the person's channel points on one outcome of a Twitch channel's prediction.",
  {
    capability: "predicting with channel points",
    reason: "Helix has no way for a viewer to predict; only the site does.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Take part in a prediction (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::predictions::predict" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::predictions::predict",
      input: takesOnly(
        Schema.Struct({
          account,
          channel_id,
          channel_login,
          outcome_id: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
          points: Schema.Int.check(Schema.isGreaterThan(0)),
          prediction_id: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
        })
      ),
      // It spends the person's channel points, earned by watching.
      onBehalf: "spends",
      output: Done,
    })
);
export const describePredict = describeContract(predict);

export const getChannelPoints = gapped(
  "How many channel points the person has in a Twitch channel, and the rewards they can spend them on.",
  {
    capability: "seeing channel points",
    reason:
      "Helix gives a viewer's channel points to nobody; the channel's page shows them.",
    route: WEB_SESSION,
  },
  (parts) =>
    defineFunction({
      title: "Show channel points (not offered)",
      ...parts,
      id: "twitch::channel-points::get",
      input: Schema.Struct({ account, channel_id }),
      output: Schema.Struct({
        balance: Schema.Int,
        rewards: Schema.Array(
          Schema.Struct({
            cost: Schema.Int,
            id: Schema.String,
            title: Schema.String,
          })
        ),
      }),
      readOnly: true,
    })
);

export const redeemReward = gapped(
  "Spends the person's channel points on one of a Twitch channel's rewards.",
  {
    capability: "redeeming a channel points reward",
    reason:
      "Helix lets a channel manage its own rewards, not a viewer redeem one.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Redeem channel points (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::channel-points::redeem" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::channel-points::redeem",
      input: takesOnly(
        Schema.Struct({
          account,
          channel_id,
          channel_login,
          cost: Schema.Int.check(Schema.isGreaterThan(0)).annotate({
            description:
              "What the reward costs, in channel points, as the channel lists it: the person approves the amount too.",
          }),
          reward_id: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
          text: optional(
            shownText,
            "What the reward asks the person to write, when it asks; 256 characters at most."
          ),
        })
      ),
      // It spends the person's channel points, earned by watching, as a prediction does.
      onBehalf: "spends",
      output: Done,
    })
);
export const describeRedeemReward = describeContract(redeemReward);

export const cheer = gapped(
  "Cheers in a Twitch channel's chat with some of the person's Bits. It spends Bits they paid for.",
  {
    capability: "cheering with Bits",
    reason:
      "Twitch's API cannot spend a viewer's Bits; only its site and apps cheer.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Cheer with Bits (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::bits::cheer" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::bits::cheer",
      input: takesOnly(
        Schema.Struct({
          account,
          bits: Schema.Int.check(Schema.isGreaterThan(0)),
          channel_id,
          channel_login,
          message: optional(
            shownText,
            "What to write with the cheer; 256 characters at most."
          ),
        })
      ),
      onBehalf: "spends",
      output: Done,
    })
);
export const describeCheer = describeContract(cheer);

export const votePoll = gapped(
  "Votes in the poll open in a Twitch channel.",
  {
    capability: "voting in a channel's poll",
    reason:
      "Helix shows and runs a channel's polls for its broadcaster only; a viewer votes on the channel's page.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Vote in a poll (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::polls::vote" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::polls::vote",
      input: takesOnly(
        Schema.Struct({
          account,
          channel_id,
          channel_login,
          choice_id: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
          poll_id: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
        })
      ),
      // The channel and everyone watching see the poll's count move: a reaction, in the
      // person's name.
      onBehalf: "sends",
      output: Done,
    })
);
export const describeVotePoll = describeContract(votePoll);
