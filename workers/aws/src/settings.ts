// What a person tunes while the worker runs. Which accounts are production and the default
// target are a person's choices about their own accounts, kept per sign-in in iii's state
// (choices.ts), not settings.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How the aws worker marks accounts as production, how long calls to AWS's MCP server last, and how often it looks for changed access.",
  schema: Schema.Struct({
    production_words: Schema.Array(
      Schema.String.check(Schema.isPattern(/^[a-z0-9]{2,32}$/u))
    )
      .annotate({
        description:
          "Mark an AWS account as production when its name has one of these as a separate word, unless you set the mark yourself.",
        title: "Words that mark production",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(["prod", "production"]))
      ),
    tool_call_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        description:
          "How long to wait for one of AWS's own tools before giving up, though it may still finish at AWS.",
        title: "AWS tool timeout (minutes)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
    check_every_hours: Schema.Int.check(
      Schema.isBetween({ maximum: 168, minimum: 1 })
    )
      .annotate({
        description:
          "How often to check AWS for changes to your accounts and roles.",
        title: "Check interval (hours)",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(6))),
  }),
});

/** The words of an account's name: split at anything but a letter or digit, and at camelCase. */
const wordsOf = (name: string) =>
  name
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .replaceAll(/(?<run>[A-Z]+)(?<word>[A-Z][a-z])/gu, "$<run> $<word>")
    .toLowerCase()
    .split(/[^a-z0-9]+/u);

/**
 * Whether an account's name has one of the words as a word of its own: `shop-prod`, `ShopProd`
 * and `PRODAccount` do; `acmeprod`, one word, does not.
 */
export const namedProduction = (name: string, words: readonly string[]) => {
  const own = new Set(wordsOf(name));
  return words.some((word) => own.has(word));
};
