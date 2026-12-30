// That an account changed, inside connect: what is open as one looks at once whether it still may be.
import { Context, Effect, Layer, PubSub, Stream } from "effect";

type News = "account_changed";

export class AccountNews extends Context.Service<
  AccountNews,
  {
    readonly heard: Stream.Stream<News>;
    readonly tell: Effect.Effect<void>;
  }
>()("connect/AccountNews") {}

export const accountNewsLayer = Layer.effect(
  AccountNews,
  Effect.gen(function* accountNews() {
    const changed = yield* PubSub.unbounded<News>();
    return {
      heard: Stream.fromPubSub(changed),
      tell: PubSub.publish(changed, "account_changed").pipe(Effect.asVoid),
    };
  })
);
