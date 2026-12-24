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
        title: "Storage bucket",
        description:
          "The storage bucket copies of books go into, which must already exist.",
      }),
      "media"
    ),
    checkEveryMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10_080, minimum: 0 })
      ).annotate({
        title: "Check interval (minutes)",
        description:
          "How often to check Audible for new books, released pre-orders and wishlist sales, with 0 stopping the checks.",
      }),
      60
    ),
    eventAttempts: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 100, minimum: 1 })).annotate(
        {
          title: "Delivery attempts",
          description:
            "Stop retrying a change after this many attempts with an uncertain result.",
        }
      ),
      5
    ),
    maxDownloadMb: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 20_000, minimum: 1 })
      ).annotate({
        title: "Largest book (MiB)",
        description: "Refuse to copy books larger than this.",
      }),
      4096
    ),
    pageSize: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 50, minimum: 1 })).annotate({
        title: "Results per page",
        description:
          "How many books a list returns from each marketplace when a call does not say.",
      }),
      20
    ),
    prefix: withDefault(
      Schema.NonEmptyString.check(
        Schema.isPattern(/^[A-Za-z0-9_-]+\/$/u)
      ).annotate({
        title: "Folder in the bucket",
        description: "Where in the storage bucket copies of books go.",
      }),
      "audible/"
    ),
    reachHours: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 720, minimum: 1 })).annotate(
        {
          description:
            "How long the marketplaces an account can use are remembered before Audible is asked about each one again.",
          title: "Marketplaces remembered for (hours)",
        }
      ),
      24
    ),
    watchAccounts: withDefault(
      Schema.Array(Schema.String).annotate({
        title: "Accounts to watch",
        description:
          "The accounts whose library, pre-orders and wishlist are checked for changes, or empty for the default account.",
      }),
      []
    ),
    waitSeconds: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 600, minimum: 0 })).annotate(
        {
          title: "Longest wait for a result (seconds)",
          description:
            "How long a call waits for a book to be copied before answering that it is still being worked on.",
        }
      ),
      20
    ),
  }),
});
