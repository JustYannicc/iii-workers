// What a person can change while the worker runs. Every field has a default and a description.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

const withDefault = <S extends Schema.Top>(schema: S, value: S["Encoded"]) =>
  schema.pipe(Schema.withDecodingDefaultKey(Effect.succeed(value)));

const Fields = Schema.Struct({
  app_name: withDefault(
    Schema.NonEmptyString.annotate({
      description:
        "The name a person sees on a service's consent page when connect registers an app there itself.",
      title: "App name on consent pages",
    }),
    "iii"
  ),
  check_every_hours: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "How often each account is checked against its service, in hours, so a revoked sign-in is noticed before something needs it.",
      title: "Check accounts every (hours)",
    }),
    6
  ),
  most_answer_megabytes: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "The largest answer from a service connect passes on, in megabytes; a larger file fails as too large.",
      title: "Largest answer",
    }),
    10
  ),
  next_public_url: withDefault(
    Schema.String.annotate({
      description:
        "The address Connect will be reached at after a planned move, left empty when no move is planned.",
      title: "Next public address",
    }),
    ""
  ),
  tell_person: withDefault(
    Schema.Boolean.annotate({
      description:
        "Send you a message, through iii's notify worker, when a connection ends soon or has stopped working and only you can renew it.",
      title: "Tell me when a connection needs me",
    }),
    true
  ),
  public_url: withDefault(
    Schema.String.annotate({
      description:
        "The https address your browser reaches this engine at, with no trailing slash; sign-in links and the address services send you back to are made from it. Empty works only in a browser on the engine's own machine.",
      title: "Public address",
    }),
    ""
  ),
  renew_again_seconds: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "After a service could not be reached to renew a sign-in, how long, in seconds, calls for that account fail at once before it is asked again.",
      title: "Wait before asking again",
    }),
    10
  ),
  renew_ahead_seconds: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "How long before a sign-in's token runs out it is renewed, in seconds, so a request never goes out with one about to expire.",
      title: "Renew ahead by",
    }),
    120
  ),
  site_icon_every_days: withDefault(
    Schema.Int.check(Schema.isGreaterThan(0)).annotate({
      title: "Site icon refresh interval (days)",
      description:
        "How often Connect looks for new site icons after registration.",
    }),
    7
  ),
  site_icon_requests: withDefault(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 5 })).annotate({
      title: "Site icon request limit (requests)",
      description:
        "How many requests to make per service, including redirects, up to five.",
    }),
    5
  ),
  site_icon_html_bytes: withDefault(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 5_242_880 })
    ).annotate({
      title: "Largest site page (bytes)",
      description: "How much HTML to read when looking for icon links.",
    }),
    524_288
  ),
  site_icon_manifest_bytes: withDefault(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 5_242_880 })
    ).annotate({
      title: "Largest site manifest (bytes)",
      description: "Skip a web app manifest larger than this.",
    }),
    65_536
  ),
  site_icon_image_bytes: withDefault(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: 5_242_880 })
    ).annotate({
      title: "Largest site icon download (bytes)",
      description: "Skip an image larger than this before resizing it.",
    }),
    1_048_576
  ),
  sign_in_minutes: withDefault(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "How long you have to finish signing in after you press Connect, in minutes.",
      title: "Time to finish a sign-in",
    }),
    10
  ),
  tailnet_url: withDefault(
    Schema.String.annotate({
      description:
        "This engine's https address on its tailnet (https://<host>.<tailnet>.ts.net, with a port if it has one, no path); when set, devices of that tailnet may be given as sites with a port whatever the public address is, and empty takes the tailnet from the public address.",
      title: "Tailnet address",
    }),
    ""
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
