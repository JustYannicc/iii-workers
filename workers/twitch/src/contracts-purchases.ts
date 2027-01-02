// What the person buys, holds and claims on Twitch beyond a sub: Bits, Turbo, the monthly Prime
// sub, a donation to a channel's charity, drops and Prime Gaming loot. Helix sells nothing to a
// viewer and keeps none of these for one, so each refuses with NotOffered, naming its route; those
// that spend are marked for the person's approval of exactly that call (person-approval).
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";
import { takesOnly } from "person-approval/line";

import {
  ApprovedRefusal,
  channel_login,
  Done,
  gapped,
} from "./contracts-refusals.ts";
import { asWrite, WEB_SESSION } from "./routes.ts";
import { service } from "./service.ts";
import { TwitchId } from "./shapes.ts";

const { account } = service;

/** A purchase on twitch.tv, stopping for the person to confirm the payment. */
const CHECKOUT = `${WEB_SESSION} Twitch's checkout stops for the person to confirm the payment.`;

export const getBits = gapped(
  "How many Bits the person holds.",
  {
    capability: "seeing their Bits",
    reason:
      "Helix tells a channel who cheered there, never a viewer how many Bits they hold.",
    route: WEB_SESSION,
  },
  (parts) =>
    defineFunction({
      title: "Show your Bits (not offered)",
      ...parts,
      id: "twitch::bits::get",
      input: Schema.Struct({ account }),
      output: Schema.Struct({ balance: Schema.Int }),
      readOnly: true,
    })
);

export const buyBits = gapped(
  "Buys Bits with the person's saved payment method. It spends their money.",
  {
    capability: "buying Bits",
    reason:
      "Twitch's API cannot buy anything: Bits are a purchase on twitch.tv.",
    route: CHECKOUT,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Buy Bits (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::bits::buy" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::bits::buy",
      input: takesOnly(
        Schema.Struct({
          account,
          bits: Schema.Int.check(Schema.isGreaterThan(0)).annotate({
            description: "How many Bits, as one of Twitch's bundles.",
          }),
        })
      ),
      onBehalf: "spends",
      output: Done,
    })
);
export const describeBuyBits = describeContract(buyBits);

export const buyTurbo = gapped(
  "Buys Twitch Turbo, renewed monthly, with the person's saved payment method. It spends their money.",
  {
    capability: "buying Turbo",
    reason:
      "Twitch's API cannot buy anything: Turbo is a purchase on twitch.tv.",
    route: CHECKOUT,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Buy Turbo (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::turbo::buy" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::turbo::buy",
      input: takesOnly(Schema.Struct({ account })),
      onBehalf: "spends",
      output: Done,
    })
);
export const describeBuyTurbo = describeContract(buyTurbo);

export const primeSubscribe = gapped(
  "Subscribes to a Twitch channel with the person's Prime sub, which Amazon Prime gives once a month. It spends that month's sub.",
  {
    capability: "subscribing with Prime",
    reason:
      "Twitch's API cannot subscribe: a Prime sub is spent on the channel's page.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Subscribe with Prime (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::subscriptions::prime" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::subscriptions::prime",
      input: takesOnly(
        Schema.Struct({ account, channel_id: TwitchId, channel_login })
      ),
      // One Prime sub a month, worth a tier 1 sub: spending it is spending what is the person's.
      onBehalf: "spends",
      output: Done,
    })
);
export const describePrimeSubscribe = describeContract(primeSubscribe);

export const donateToCharity = gapped(
  "Donates to the charity a Twitch channel is raising for, with the person's saved payment method. It spends their money.",
  {
    capability: "donating to a channel's charity",
    reason:
      "Helix shows a charity campaign to its broadcaster only and takes no donations: a donation is a purchase on twitch.tv.",
    route: CHECKOUT,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Donate to charity (not offered)",
      ...parts,
      refuses,
      approvalDescribe: describeId({ id: "twitch::charity::donate" }),
      error: ApprovedRefusal,
      guard: asWrite,
      id: "twitch::charity::donate",
      input: takesOnly(
        Schema.Struct({
          account,
          amount: Schema.String.check(
            Schema.isPattern(/^[1-9]\d{0,5}(?:\.\d{1,2})?$/u)
          ).annotate({
            description:
              "How much, in the currency, as the person reads it, such as 5 or 12.50.",
          }),
          channel_id: TwitchId,
          channel_login,
          currency: Schema.String.check(
            Schema.isPattern(/^[A-Z]{3}$/u)
          ).annotate({
            description: "The currency's code, such as USD or EUR.",
          }),
        })
      ),
      onBehalf: "spends",
      output: Done,
    })
);
export const describeDonateToCharity = describeContract(donateToCharity);

const Drop = Schema.Struct({
  claimed: Schema.Boolean,
  game: Schema.String,
  id: Schema.String,
  title: Schema.String,
});

export const listDrops = gapped(
  "The person's drops: rewards in games for watching streams, earned and claimed.",
  {
    capability: "seeing drops and the inventory",
    reason:
      "Helix gives drops only to the game's own organisation; a viewer's inventory is on twitch.tv/drops/inventory.",
    route: WEB_SESSION,
  },
  (parts) =>
    defineFunction({
      title: "List Drops (not offered)",
      ...parts,
      id: "twitch::drops::list",
      input: Schema.Struct({ account }),
      output: Schema.Struct({ drops: Schema.Array(Drop) }),
      readOnly: true,
    })
);

export const claimDrop = gapped(
  "Claims a drop the person earned, for the game account linked to their Twitch.",
  {
    capability: "claiming a drop",
    reason:
      "Helix lets a game's organisation mark drops fulfilled, not a viewer claim one.",
    route: WEB_SESSION,
  },
  (parts, refuses) =>
    defineFunction({
      title: "Claim a Drop (not offered)",
      ...parts,
      guard: asWrite,
      id: "twitch::drops::claim",
      // A reward of the person's own, to their own game account.
      onBehalf: "nobody_else",
      refuses,
      input: takesOnly(
        Schema.Struct({
          account,
          drop_id: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
        })
      ),
      output: Done,
    })
);

export const listPrimeLoot = gapped(
  "The in-game loot Prime Gaming offers the person, and what they claimed.",
  {
    capability: "seeing Prime Gaming loot",
    reason:
      "Prime Gaming is Amazon's: its loot is offered and claimed on Amazon's site, signed in with Amazon, and Twitch's API has none of it.",
    route:
      "Amazon's Prime Gaming site (gaming.amazon.com), signed in as the person with their Amazon account.",
  },
  (parts) =>
    defineFunction({
      title: "List Prime loot (not offered)",
      ...parts,
      id: "twitch::prime-loot::list",
      input: Schema.Struct({ account }),
      output: Schema.Struct({
        offers: Schema.Array(
          Schema.Struct({
            claimed: Schema.Boolean,
            game: Schema.String,
            id: Schema.String,
            title: Schema.String,
          })
        ),
      }),
      readOnly: true,
    })
);

export const claimPrimeLoot = gapped(
  "Claims an in-game reward Prime Gaming offers the person, for the game account linked to their Amazon.",
  {
    capability: "claiming Prime Gaming loot",
    reason:
      "Prime Gaming is Amazon's: its loot is claimed on Amazon's site, signed in with Amazon, and Twitch's API has none of it.",
    route:
      "Amazon's Prime Gaming site (gaming.amazon.com), signed in as the person with their Amazon account.",
  },
  (parts, refuses) =>
    defineFunction({
      title: "Claim Prime loot (not offered)",
      ...parts,
      guard: asWrite,
      id: "twitch::prime-loot::claim",
      // A reward of the person's own, to their own game account.
      onBehalf: "nobody_else",
      refuses,
      input: takesOnly(
        Schema.Struct({
          account,
          offer_id: Schema.NonEmptyString.check(Schema.isMaxLength(256)),
        })
      ),
      output: Done,
    })
);
