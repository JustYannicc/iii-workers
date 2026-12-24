// What a person can change in iii while the worker runs: the language and region answers come in,
// the units of route instructions and weather, and how large a matrix may be. A call's own language or region wins over these.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "The language and region google-maps answers in unless a call names its own, the units it uses, and how large a matrix may be.",
  schema: Schema.Struct({
    language: Schema.String.annotate({
      title: "Language",
      description:
        "The language of names, addresses, directions and weather when a call does not say, as a code such as en or fr-FR, or empty to leave it to Google.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("en"))),
    matrixTripsMost: Schema.Int.check(
      Schema.isBetween({ maximum: 250, minimum: 1 })
    )
      .annotate({
        description:
          "Refuse a travel-time matrix with more trips than this, counted as origins times destinations, since Google charges for each trip.",
        title: "Most trips per matrix",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(100))),
    region: Schema.String.annotate({
      title: "Region",
      description:
        "The country results lean towards and addresses are written for when a call does not say, as a two-letter code such as fr, or empty for none.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    units: Schema.Literals(["METRIC", "IMPERIAL"])
      .annotate({
        title: "Units",
        description:
          "Choose METRIC for kilometers and degrees Celsius, or IMPERIAL for miles and degrees Fahrenheit, in route instructions and weather.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("METRIC" as const))),
  }),
  // A call in the worker's first seconds must not run on a limit a person lowered.
  wait: "10 seconds",
});

// A setting left empty means "not given".
const orUnset = (value: string) => (value === "" ? undefined : value);

/** The language, region and units a call answers in: its own, else the settings'. */
export const localeFor = (input: {
  readonly language?: string | undefined;
  readonly region?: string | undefined;
}) =>
  settings.get.pipe(
    Effect.map((current) => ({
      language: input.language ?? orUnset(current.language),
      region: input.region ?? orUnset(current.region),
      units: current.units,
    }))
  );
