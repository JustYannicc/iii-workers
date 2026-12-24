// What a person tunes without a code change. Zoho takes and gives many dates in the organisation's
// own date format, which its API does not report, so the worker is told it.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const Format = Schema.String.check(
  Schema.isPattern(/^(?=.*yyyy)(?=.*dd)(?=.*MM)[dMy./ -]+$/u)
).annotate({
  title: "Date format",
  description:
    "The date format set in Zoho People under Settings > Company, such as dd-MMM-yyyy, which has to match or dates can be misread.",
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
        title: "Date formats by account",
        description:
          "The date format of each account whose organisation uses a different one, by the account's name.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
    page_wait_seconds: Schema.Int.check(
      Schema.isBetween({ maximum: 120, minimum: 1 })
    )
      .annotate({
        title: "Web page timeout (seconds)",
        description:
          "How long a Zoho People web page may take to open, and again to finish loading, before the call gives up.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(20))),
    sign_in_minutes: Schema.Int.check(
      Schema.isBetween({ maximum: 60, minimum: 1 })
    )
      .annotate({
        title: "Wait for your sign-in (minutes)",
        description:
          "How long to wait for you to sign in to Zoho People in the browser when a call does not say.",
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
