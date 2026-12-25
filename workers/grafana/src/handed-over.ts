// The last step of every read that carries what people store in Grafana: a query's model, a variable,
// a label, a text. What is secret in it by its name is left out, and the answer says where.
import { Effect, Schema } from "effect";
import type { JsonCodec } from "iii-effect/contract";

import { withoutKeys } from "./blanking.ts";

const Fields = Schema.Record(Schema.String, Schema.Json);

/** An answer without its secrets, `blanked` naming the place of each. */
export const handedOver = <O>(
  { json }: { readonly json: { readonly output: JsonCodec<O> } },
  answer: O,
  /** The kind of data source all of it is of, where that is known. */
  kind?: string
): Effect.Effect<O> =>
  Schema.encodeEffect(json.output)(answer).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Fields)),
    Effect.map((fields) => {
      const { blanked, clean } = withoutKeys(fields, kind);
      return blanked.length === 0 ? clean : { ...clean, blanked };
    }),
    Effect.flatMap(Schema.decodeUnknownEffect(json.output)),
    // Only texts took the place of texts, so it is still what the function answers.
    Effect.orDie
  );
