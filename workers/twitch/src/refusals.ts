// The functions whose route is not Helix: each fails with NotOffered, saying why and naming the
// route that does it, before it sends anything or asks anything of the person.
import { implement } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import { refusing } from "person-approval";
import { NotOffered } from "watching/backend";

import { describedLive } from "./approval-lines.ts";
import {
  buyBits,
  buyTurbo,
  claimDrop,
  claimPrimeLoot,
  donateToCharity,
  getBits,
  listDrops,
  listPrimeLoot,
  primeSubscribe,
} from "./contracts-purchases.ts";
import {
  buySubscription,
  cheer,
  getChannelPoints,
  getPrediction,
  listWhispers,
  predict,
  readChat,
  redeemReward,
  sendWhisper,
  setFollowing,
  votePoll,
} from "./contracts-refusals.ts";
import type { Refusal } from "./contracts-refusals.ts";
import {
  changeAccountSettings,
  followCategory,
  getHypeTrain,
  moderate,
  playVideo,
  sendReport,
  setNotifications,
  updateChannel,
  useExtension,
} from "./contracts-site.ts";
import { notOffered } from "./routes.ts";
import type { Gap } from "./routes.ts";

/** A read, which takes no `refuses`, refused with its route. */
const refuse = <I, O>(
  contract: FunctionSpec<I, O, typeof Refusal.Type> & { readonly gap: Gap }
) => implement(contract, () => notOffered(contract.gap));

/** The person's own writes that refuse: nobody else is reached, and nothing is asked. */
const ownWritesLive = [
  implement(
    claimDrop,
    refusing(
      claimDrop,
      () => new NotOffered({ ...claimDrop.gap, service: "twitch" })
    )
  ),
  implement(
    claimPrimeLoot,
    refusing(
      claimPrimeLoot,
      () => new NotOffered({ ...claimPrimeLoot.gap, service: "twitch" })
    )
  ),
  implement(
    setNotifications,
    refusing(
      setNotifications,
      () => new NotOffered({ ...setNotifications.gap, service: "twitch" })
    )
  ),
  implement(
    followCategory,
    refusing(
      followCategory,
      () => new NotOffered({ ...followCategory.gap, service: "twitch" })
    )
  ),
] as const;

export const refusingLive = [
  ...describedLive,
  ...ownWritesLive,
  refuse(readChat),
  refuse(listWhispers),
  refuse(getPrediction),
  refuse(getChannelPoints),
  refuse(getBits),
  refuse(listDrops),
  refuse(listPrimeLoot),
  refuse(getHypeTrain),
  refuse(playVideo),
] as const;

// Each write that refuses, a send or spend or the person's own, says why in its contract (refuses)
// and is served by person-approval's refusing: the refusal, with its route, and nothing else.
// Nothing is asked of approval-gate, and no allow is spent.

const setFollowingLive = implement(
  setFollowing,
  refusing(
    setFollowing,
    () => new NotOffered({ ...setFollowing.gap, service: "twitch" })
  )
);

const predictLive = implement(
  predict,
  refusing(predict, () => new NotOffered({ ...predict.gap, service: "twitch" }))
);

const sendWhisperLive = implement(
  sendWhisper,
  refusing(
    sendWhisper,
    () => new NotOffered({ ...sendWhisper.gap, service: "twitch" })
  )
);

const redeemRewardLive = implement(
  redeemReward,
  refusing(
    redeemReward,
    () => new NotOffered({ ...redeemReward.gap, service: "twitch" })
  )
);

const cheerLive = implement(
  cheer,
  refusing(cheer, () => new NotOffered({ ...cheer.gap, service: "twitch" }))
);

const buySubscriptionLive = implement(
  buySubscription,
  refusing(
    buySubscription,
    () => new NotOffered({ ...buySubscription.gap, service: "twitch" })
  )
);

const votePollLive = implement(
  votePoll,
  refusing(
    votePoll,
    () => new NotOffered({ ...votePoll.gap, service: "twitch" })
  )
);

const buyBitsLive = implement(
  buyBits,
  refusing(buyBits, () => new NotOffered({ ...buyBits.gap, service: "twitch" }))
);

const buyTurboLive = implement(
  buyTurbo,
  refusing(
    buyTurbo,
    () => new NotOffered({ ...buyTurbo.gap, service: "twitch" })
  )
);

const primeSubscribeLive = implement(
  primeSubscribe,
  refusing(
    primeSubscribe,
    () => new NotOffered({ ...primeSubscribe.gap, service: "twitch" })
  )
);

const donateToCharityLive = implement(
  donateToCharity,
  refusing(
    donateToCharity,
    () => new NotOffered({ ...donateToCharity.gap, service: "twitch" })
  )
);

const sendReportLive = implement(
  sendReport,
  refusing(
    sendReport,
    () => new NotOffered({ ...sendReport.gap, service: "twitch" })
  )
);

const moderateLive = implement(
  moderate,
  refusing(
    moderate,
    () => new NotOffered({ ...moderate.gap, service: "twitch" })
  )
);

const updateChannelLive = implement(
  updateChannel,
  refusing(
    updateChannel,
    () => new NotOffered({ ...updateChannel.gap, service: "twitch" })
  )
);

const useExtensionLive = implement(
  useExtension,
  refusing(
    useExtension,
    () => new NotOffered({ ...useExtension.gap, service: "twitch" })
  )
);

const changeAccountSettingsLive = implement(
  changeAccountSettings,
  refusing(
    changeAccountSettings,
    () => new NotOffered({ ...changeAccountSettings.gap, service: "twitch" })
  )
);

/**
 * What would send something to someone else in the person's name or spend what is theirs,
 * refused: served without the guard, since it sends nothing.
 */
export const refusingWritesLive = [
  setFollowingLive,
  predictLive,
  sendWhisperLive,
  redeemRewardLive,
  cheerLive,
  buySubscriptionLive,
  votePollLive,
  buyBitsLive,
  buyTurboLive,
  primeSubscribeLive,
  donateToCharityLive,
  sendReportLive,
  moderateLive,
  updateChannelLive,
  useExtensionLive,
  changeAccountSettingsLive,
] as const;
