// What a person can change in iii while the worker runs, with `configuration::set`.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "How many items an audible list returns, where copies of books go, how long the marketplaces an account reaches are remembered, and how often the account is checked for new books and wishlist sales.",
  schema: Schema.Struct({
    bucket: withDefault(
      Schema.NonEmptyString.annotate({
        description:
          "The storage worker's bucket audible::book::download puts copies into.",
      }),
      "media"
    ),
    checkEveryMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10_080, minimum: 0 })
      ).annotate({
        description:
          "How often the library, orders and wishlist are checked for audible::on-purchase, on-preorder-arrived and on-wishlist-sale; 0 checks never.",
      }),
      60
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          description:
            "How many times the check raises an event whose raise may have landed (it timed out) before it gives up on it and says gave_up; a raise the engine refused is raised again without bound.",
        }
      ),
      5
    ),
    maxDownloadMb: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 20_000, minimum: 1 })
      ).annotate({
        description:
          "The largest book audible::book::download copies, in megabytes.",
      }),
      4096
    ),
    pageSize: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })).annotate({
        description:
          "How many items one page of a list holds when the caller does not say.",
      }),
      20
    ),
    prefix: withDefault(
      Schema.NonEmptyString.check(
        Schema.isPattern(/^[A-Za-z0-9_-]+\/$/u)
      ).annotate({
        description:
          "Where in the bucket copies go: <prefix><account>/<marketplace>/<asin>/.",
      }),
      "audible/"
    ),
    reachHours: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 720, minimum: 1 })).annotate(
        {
          description:
            "How long the marketplaces an account reaches are remembered before audible::library::list and the check ask each marketplace again, in hours.",
          title: "Marketplaces remembered for (hours)",
        }
      ),
      24
    ),
    watchAccounts: withDefault(
      Schema.Array(Schema.String).annotate({
        description:
          "The accounts the check watches, by their names in connect; empty watches the default account.",
      }),
      []
    ),
    waitSeconds: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 600, minimum: 0 })).annotate(
        {
          description:
            "How long audible::book::download waits for a copy before answering working.",
        }
      ),
      20
    ),
  }),
});
