// What runs only on the person's approval of exactly that call (person-approval), and does run
// once it holds: rating a video, an opinion in the person's name that others are shown, and
// subscribing, which the channel's owner sees. Each asks first, with nothing before it; then
// checks that the id still names what the person read when approving (the video's title, the
// channel's name), and changes nothing when it does not; then acts. A stock approval-gate keeps no
// receipt of a person's decision, so on an engine without a receipt-issuing gate each refuses.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import { rate as rateVideo, read, requireChannel, write } from "./api.ts";
import {
  describeRate,
  describeSubscribe,
  rate,
  subscribe,
} from "./contracts.ts";
import type { Rating } from "./contracts.ts";
import { accountWords } from "./elsewhere.ts";
import { NotWhatWasApproved } from "./errors.ts";
import { manage } from "./service.ts";
import { pageOf, SubscriptionAnswer, subscriptionOf } from "./shapes.ts";

const Titled = pageOf(
  Schema.Struct({
    id: Schema.String,
    snippet: Schema.Struct({ title: Schema.String }),
  })
);

/** What a rating or a subscription puts on the wide event. */
interface Noted {
  readonly rating?: Rating;
  readonly units: number;
}

const note = (fields: Noted) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ youtube: fields });
  });

/**
 * Fails with NotWhatWasApproved unless the video or channel `id` is called `approved` on YouTube.
 * 1 unit.
 */
const calledSo = (
  account: string | undefined,
  resource: "videos" | "channels",
  id: string,
  approved: string
) =>
  read(account, resource, { id, part: "snippet" }, Titled).pipe(
    Effect.flatMap(({ items }) => {
      const found = items.find((item) => item.id === id)?.snippet.title ?? "";
      return found === approved
        ? Effect.void
        : Effect.fail(new NotWhatWasApproved({ approved, found, id }));
    })
  );

/** Rate a video, on the person's approval of exactly this rating. 51 units. */
export const rateLive = implement(rate, ({ account, id, rating, title }) =>
  Effect.gen(function* rateOne() {
    yield* requirePersonApproval(rate);
    yield* calledSo(account, "videos", id, title);
    yield* rateVideo(account, id, rating);
    yield* note({ rating, units: 51 });
    return {};
  })
);

const RATINGS = {
  dislike: "Dislike",
  like: "Like",
  none: "Take back the rating of",
} as const;

/** What the person approving a rating reads: which video, by its title, how, from which account. */
export const describeRateLive = implementDescription(
  describeRate,
  ({ account, id, rating, title }: typeof rate.input.Type) =>
    `${RATINGS[rating]} the YouTube video "${title}" (${id}) from ${accountWords(account)}, as others are shown`
);

/** Subscribe to a channel, on the person's approval of exactly this subscription. 52 units. */
export const subscribeLive = implement(
  subscribe,
  ({ account, channel_id, name }) =>
    Effect.gen(function* subscribing() {
      yield* requirePersonApproval(subscribe);
      yield* requireChannel(account);
      yield* calledSo(account, "channels", channel_id, name);
      const answer = yield* write(
        account,
        "POST",
        "subscriptions",
        { part: "snippet" },
        {
          snippet: {
            resourceId: { channelId: channel_id, kind: "youtube#channel" },
          },
        }
      ).pipe(manage.as(SubscriptionAnswer));
      yield* note({ units: 52 });
      return subscriptionOf(answer);
    })
);

/** What the person approving a subscription reads: which channel, by its name, from which account. */
export const describeSubscribeLive = implementDescription(
  describeSubscribe,
  ({ account, channel_id, name }: typeof subscribe.input.Type) =>
    `Subscribe ${accountWords(account)} to the YouTube channel ${name} (${channel_id}); its owner sees a new subscriber`
);

/** Rating and subscribing, with what the person reads deciding. */
export const approved = [
  rateLive,
  describeRateLive,
  subscribeLive,
  describeSubscribeLive,
] as const;
