// What a person can change while the worker runs. Every field has a default and a description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const Fields = Schema.Struct({
  app_name: withDefault(
    Schema.NonEmptyString.annotate({
      description:
        "The name a person sees on a service's consent page when the worker registers itself there.",
    }),
    "Signalbox"
  ),
  check_every_hours: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "How often each account is checked against its service, so a revoked sign-in is noticed before something needs it.",
    }),
    24
  ),
  most_answer_megabytes: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "The largest answer connect hands on, in megabytes. Every answer travels through the engine as one message; a file larger than this fails with AnswerTooLarge.",
    }),
    10
  ),
  public_url: withDefault(
    Schema.String.annotate({
      description:
        "The address a person's browser reaches this engine's http worker at, for example https://engine.example.com (no trailing slash). Empty: the http worker's own address, which only works in a browser on the engine's machine.",
    }),
    ""
  ),
  renew_again_seconds: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "After a service could not be reached to renew a sign-in, how long calls for that account fail at once before it is asked again.",
    }),
    10
  ),
  renew_ahead_seconds: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "How long before an access token runs out it is renewed, so a request never goes out with one about to expire.",
    }),
    120
  ),
  sign_in_minutes: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "How long a person has to finish signing in after they click Connect.",
    }),
    10
  ),
});
export type Settings = typeof Fields.Type;

export const settings = defineSettings({
  description:
    "Where sign-in links point, how early sign-ins are renewed and how often accounts are checked.",
  schema: Fields,
  // Sign-in links and the address a service sends people back to come from public_url. A link
  // made from the default would point at this machine, and a sign-in started with it would
  // register a second client at the service. So nothing is served until the stored settings
  // have been read once, or the engine has not answered for this long.
  wait: "10 seconds",
});

/** Every setting at its default, for tests that change one. */
export const defaults: Settings = Schema.decodeUnknownSync(Fields)({});

/** What reading the settings requires. */
export type CurrentSettings = Effect.Services<typeof settings.get>;
