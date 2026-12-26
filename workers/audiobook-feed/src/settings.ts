// What a person can change in iii while the worker runs, with `configuration::set`. The
// configuration worker checks every change against this schema.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

export const settings = defineSettings({
  description:
    "Where podcast apps reach the feeds, which Audible account and books are copied, and how often the library is checked.",
  schema: Schema.Struct({
    account: withDefault(
      Schema.String.annotate({
        title: "Audible account",
        description:
          "The Audible account whose books are copied, by its fixed name or the one Connections shows, or empty for the default account plus new books of every other account the Audible worker checks.",
      }),
      ""
    ),
    checkEveryMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10_080, minimum: 5 })
      ).annotate({
        title: "Check interval (minutes)",
        description:
          "How often to retry failed copies and, when you copy all books, to check Audible for ones that are missing.",
      }),
      60
    ),
    copy: withDefault(
      Schema.Literals(["new", "all", "none"]).annotate({
        title: "Books to copy",
        description:
          "Choose which books are copied without asking: new copies each book you buy from now on, all copies every book you own, a large download at first, and none copies only books you add.",
      }),
      "new"
    ),
    importBuckets: withDefault(
      Schema.Array(Schema.NonEmptyString).annotate({
        description:
          "The storage buckets whose files can be added as books, or empty to refuse adding any book from storage.",
        title: "Storage buckets for imports",
      }),
      ["media"]
    ),
    parallelCopies: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 8, minimum: 1 })).annotate({
        title: "Books copied at once",
        description:
          "How many books a check copies at the same time, while new purchases and books you add start right away.",
      }),
      2
    ),
    privateAddress: withDefault(
      Schema.String.annotate({
        title: "Private address for podcast apps",
        description:
          "The private network address where podcast apps reach your feeds, where a public address stops every feed and an empty one gives links that work only on iii's own machine.",
      }),
      ""
    ),
    title: withDefault(
      Schema.NonEmptyString.annotate({
        title: "Library feed title",
        description:
          "The name podcast apps show for the feed of your whole library.",
      }),
      "Audiobooks"
    ),
    waitSeconds: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 600, minimum: 0 })).annotate(
        {
          title: "Longest wait for a result (seconds)",
          description:
            "How long a call waits for a book you add to be copied before answering that it is still being worked on.",
        }
      ),
      20
    ),
  }),
});
