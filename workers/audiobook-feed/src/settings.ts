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
        description:
          "The Audible account whose books are copied, by its name in connect; empty for the default account.",
      }),
      ""
    ),
    checkEveryMinutes: withDefault(
      Schema.Int.check(
        Schema.isBetween({ maximum: 10_080, minimum: 5 })
      ).annotate({
        description: "How often the library is checked for books to copy.",
      }),
      60
    ),
    copy: withDefault(
      Schema.Literals(["new", "all", "none"]).annotate({
        description:
          "Which books the check copies: new (bought after the worker first saw the library), all (every book, a large download the first time) or none (only those added by hand).",
      }),
      "new"
    ),
    importBuckets: withDefault(
      Schema.Array(Schema.NonEmptyString).annotate({
        description:
          "The storage buckets audiobook-feed::books::import may take a book's files from; any other is refused. Empty: nothing can be imported. media is the one audible::book::download puts copies into, unless its own setting names another.",
        title: "Buckets books are imported from",
      }),
      ["media"]
    ),
    parallelCopies: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 8, minimum: 1 })).annotate({
        description:
          "How many books are copied at a time; the rest wait for the next sync.",
      }),
      2
    ),
    privateAddress: withDefault(
      Schema.String.annotate({
        description:
          "The address podcast apps reach the engine's http worker at on a private network: an HTTPS tailnet name (one ending in .ts.net), a local name or a private address, or a name of your own domain that the worker's environment says is private. Any other public name is refused: the feeds are never published. Empty: the http worker's own address, which works only on its machine.",
      }),
      ""
    ),
    title: withDefault(
      Schema.NonEmptyString.annotate({
        description: "The whole library feed's title.",
      }),
      "Audiobooks"
    ),
    waitSeconds: withDefault(
      Schema.Int.check(Schema.isBetween({ maximum: 600, minimum: 0 })).annotate(
        {
          description:
            "How long audiobook-feed::books::add waits for a copy before answering copying.",
        }
      ),
      20
    ),
  }),
});
