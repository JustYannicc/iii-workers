/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What a patron changes about their own Patreon account: notification settings, and which saved
// payment method pays. Choosing a payment method is money, so it is of the one class writes.ts
// describes; changing notification settings is a write the rules hold, and reaches no one else.
// Card details never pass through a function: a person adds a card on patreon.com themselves.
// Patreon's API offers none of this: each fails with NotOffered, naming the route.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";
import { takesOnly } from "person-approval/line";

import { REFUSALS } from "./refusals.ts";
import { service } from "./service.ts";
import {
  campaignId,
  inTheirName,
  optional,
  PatreonId,
  Refusal,
  refusing,
  write,
} from "./shapes.ts";

const { account } = service;

/** How the person hears about one kind of thing, for all creators or one. */
export const NotificationSetting = Schema.Struct({
  campaign_id: optional(
    PatreonId,
    "Only for this creator; every creator when left out."
  ),
  email: Schema.Boolean,
  push: Schema.Boolean,
  topic: Schema.String.annotate({
    description: "Patreon's name for what it is about, such as new posts.",
  }),
});
export type NotificationSetting = typeof NotificationSetting.Type;

export const getNotificationSettings = defineFunction({
  title: "Show notification settings (not offered)",
  description: refusing(
    "How the person hears from Patreon, by topic and creator.",
    REFUSALS.notificationSettings
  ),
  error: Refusal,
  id: "patreon::notification-settings::get",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ settings: Schema.Array(NotificationSetting) }),
  readOnly: true,
});

export const updateNotificationSettings = defineFunction({
  title: "Change notifications (not offered)",
  ...write,
  description: refusing(
    "Turns email or push notifications on or off for one topic, for every creator or one.",
    REFUSALS.notificationSettings
  ),
  error: Refusal,
  id: "patreon::notification-settings::update",
  // The person's own notification settings: it reaches nobody else.
  onBehalf: "nobody_else",
  refuses: REFUSALS.notificationSettings.reason,
  input: takesOnly(
    Schema.Struct({
      account,
      campaign_id: optional(PatreonId, "Only for this creator."),
      email: optional(
        Schema.Boolean,
        "Email on or off; unchanged unless given."
      ),
      push: optional(Schema.Boolean, "Push on or off; unchanged unless given."),
      topic: Schema.NonEmptyString.annotate({
        description: "The topic, from patreon::notification-settings::get.",
      }),
    })
  ),
  output: NotificationSetting,
});

/** A payment method the person saved on Patreon, without its numbers. */
export const PaymentMethod = Schema.Struct({
  default: Schema.Boolean.annotate({
    description: "True when it pays for memberships that name none.",
  }),
  expires: optional(Schema.String, "Its expiry, as Patreon shows it."),
  id: PatreonId,
  kind: Schema.String.annotate({ description: "Such as card or PayPal." }),
  last4: optional(
    Schema.String,
    "The last four digits Patreon shows, for a card."
  ),
});
export type PaymentMethod = typeof PaymentMethod.Type;

export const listPaymentMethods = defineFunction({
  title: "List payment methods (not offered)",
  description: refusing(
    "The payment methods the person saved on Patreon, without their numbers.",
    REFUSALS.paymentMethods
  ),
  error: Refusal,
  id: "patreon::payment-methods::list",
  input: Schema.Struct({ account }),
  output: Schema.Struct({ methods: Schema.Array(PaymentMethod) }),
  readOnly: true,
});

export const choosePaymentMethod = defineFunction({
  title: "Change what pays (not offered)",
  ...inTheirName("spends", "patreon::payment-methods::update"),
  refuses: REFUSALS.paymentMethod.reason,
  description: refusing(
    "Makes a saved payment method the one that pays, for every membership or for one. Moves money.",
    REFUSALS.paymentMethod
  ),
  input: takesOnly(
    Schema.Struct({
      account,
      campaign_id: optional(
        campaignId,
        "Only this membership; every membership when left out."
      ),
      payment_method_id: PatreonId.annotate({
        description: "The method, from patreon::payment-methods::list.",
      }),
    })
  ),
  output: PaymentMethod,
});
