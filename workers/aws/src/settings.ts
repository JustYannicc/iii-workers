// What a person tunes while the worker runs. Which accounts are production and the default
// target are a person's choices about their own accounts, kept per sign-in in iii's state
// (choices.ts), not settings.
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "How the aws worker marks accounts as production, how long approvals and calls to AWS's MCP server last, and how often it looks for changed access.",
  schema: Schema.Struct({
    production_words: Schema.Array(
      Schema.String.check(Schema.isPattern(/^[a-z0-9]{2,32}$/u))
    )
      .annotate({
        description:
          "An AWS account whose name has one of these words as a word of its own (set apart by anything but a letter or digit, or by a change of case, as in ShopProd) starts marked as production. A mark set by a person wins, whatever the name.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(["prod", "production"]))
      ),
    tool_call_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        description:
          "How long a call to AWS's MCP server (a script, a read) may take before the worker stops waiting. A call that runs out may still have run in AWS, and says so.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
    approval_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 1440, minimum: 1 })
    )
      .annotate({
        description:
          "How long a prepared script's approval may wait for a person before it must be prepared again.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(30))),
    check_every_hours: Schema.Int.check(
      Schema.isBetween({ maximum: 168, minimum: 1 })
    )
      .annotate({
        description:
          "How often each sign-in's accounts and roles are read again from AWS, raising aws::on-accounts-changed for what changed.",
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
