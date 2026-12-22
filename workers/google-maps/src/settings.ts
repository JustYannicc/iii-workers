// What a person can change in iii while the worker runs: the language and region answers come in,
// the units of route instructions and weather, and how large a matrix may be. A call's own language or region wins over these.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

export const settings = defineSettings({
  description:
    "The language, region and units google-maps answers in unless a call names its own, and how large a matrix may be.",
  schema: Schema.Struct({
    language: Schema.String.annotate({
      description:
        "The language of names, addresses and directions, as a language code such as en or fr-FR. Empty leaves it to Google.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed("en"))),
    matrixTripsMost: Schema.Int.check(
      Schema.isBetween({ maximum: 250, minimum: 1 })
    )
      .annotate({
        description:
          "The most trips one matrix may ask for, origins times destinations. Google charges for each, so a matrix asking more is refused before Google is called.",
        title: "Most trips per matrix",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(100))),
    region: Schema.String.annotate({
      description:
        "The region results lean towards and addresses are written for, as a two-letter code such as fr or us. Empty for none.",
    }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
    units: Schema.Literals(["METRIC", "IMPERIAL"])
      .annotate({
        description:
          "The units of route instructions and of weather. Distances in numbers are always meters.",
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
