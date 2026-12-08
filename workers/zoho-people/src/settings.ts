// What a person tunes without a code change. Zoho takes and gives many dates in the organisation's
// own date format, which its API does not report, so the worker is told it.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const Format = Schema.String.check(
  Schema.isPattern(/^(?=.*yyyy)(?=.*dd)(?=.*MM)[dMy./ -]+$/u)
).annotate({
  description:
    "A date format as Zoho writes it in Settings > Company > Date format, such as dd-MMM-yyyy or MM/dd/yyyy.",
});

export const settings = defineSettings({
  description:
    "How zoho-people reads and writes dates for each Zoho account, and how long it waits on the web app.",
  schema: Schema.Struct({
    date_format: Format.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed("dd-MMM-yyyy"))
    ),
    date_formats: Schema.Record(Schema.String, Format)
      .annotate({
        description:
          'The date format of an account whose organisation uses another than date_format, by the account\'s name, such as { "work": "dd/MM/yyyy" }.',
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
    page_wait_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 120, minimum: 1 })
    )
      .annotate({
        description:
          "How long zoho-people::pages::read waits for a page of the web app to finish loading.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    sign_in_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        description:
          "How long zoho-people::pages::sign-in waits for the person to sign in in the browser.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(10))),
  }),
});

/** The organisation's date format for an account, by its name. */
export const dateFormatOf = (account: string | undefined) =>
  settings.get.pipe(
    Effect.map(
      (current) =>
        (account === undefined ? undefined : current.date_formats[account]) ??
        current.date_format
    )
  );
