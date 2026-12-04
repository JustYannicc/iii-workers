// Effect's `ConfigProvider` as a read-only view of a worker's settings, so code that takes a
// `Config` (third-party layers included) resolves from the same iii configuration entry.
import type { Layer } from "effect";
import { ConfigProvider, Effect, Redacted, Schema, SchemaAST } from "effect";
import { SecretRef } from "iii-effect";
import type { IIIWorker, Settings } from "iii-effect";

import { isReference, resolveSecret } from "./secrets.ts";

// A field built from `SecretRef` keeps its pattern check's function through `annotate`,
// `withDecodingDefaultKey`, `optionalKey` and further checks; a look-alike pattern has its own.
const secretRun = SecretRef.ast.checks?.find(
  (check) => check._tag === "Filter"
)?.run;
const isSecretRef = (ast: SchemaAST.AST) =>
  ast.checks?.some(
    (check) => check._tag === "Filter" && check.run === secretRun
  ) === true;

// Where a leaf sits: object keys, a tuple position, `null` for any array index, `ANY_KEY` for
// any key of a `Record`.
const ANY_KEY = Symbol("any key");
type Place = string | number | null | typeof ANY_KEY;

interface Places {
  /** Paths declared `SecretRef`. */
  readonly secret: Place[][];
  /** Paths where another schema could hold the same text: a union member's plain string. */
  readonly plain: Place[][];
}

// Leaves that can never hold a reference: `NullOr(SecretRef)` or a `Literal("none")` beside it
// leaves the path a secret one.
const neverText = (ast: SchemaAST.AST) =>
  SchemaAST.isLiteral(ast)
    ? !isReference(ast.literal)
    : ["Null", "Undefined", "Void", "Never", "Number", "Boolean"].includes(
        ast._tag
      );

const placesOf = (ast: SchemaAST.AST, at: readonly Place[] = []): Places => {
  const all = (parts: readonly Places[]): Places => ({
    plain: parts.flatMap((part) => part.plain),
    secret: parts.flatMap((part) => part.secret),
  });
  if (isSecretRef(ast)) {
    return { plain: [], secret: [[...at]] };
  }
  if (SchemaAST.isObjects(ast)) {
    return all([
      ...ast.propertySignatures.map((property) =>
        typeof property.name === "string"
          ? placesOf(property.type, [...at, property.name])
          : { plain: [], secret: [] }
      ),
      ...ast.indexSignatures.map((index) =>
        placesOf(index.type, [...at, ANY_KEY])
      ),
    ]);
  }
  if (SchemaAST.isArrays(ast)) {
    return all([
      ...ast.elements.map((element, index) =>
        placesOf(element, [...at, index])
      ),
      ...ast.rest.map((element) => placesOf(element, [...at, null])),
    ]);
  }
  if (SchemaAST.isUnion(ast)) {
    return all(ast.types.map((member) => placesOf(member, at)));
  }
  return { plain: neverText(ast) ? [] : [[...at]], secret: [] };
};

const isIndex = (segment: string | number | undefined) =>
  typeof segment === "number" ||
  (segment !== undefined && /^\d+$/u.test(segment));

const reaches = (places: readonly Place[][], path: ConfigProvider.Path) =>
  places.some(
    (place) =>
      place.length === path.length &&
      place.every((expected, index) => {
        const segment = path[index];
        if (expected === ANY_KEY) {
          return true;
        }
        return expected === null
          ? isIndex(segment)
          : String(expected) === String(segment);
      })
  );

// Declared `SecretRef`, and no other member of a union declares a plain string there: a
// `{ kind: "text", value: String } | { kind: "secret", value: SecretRef }` keeps its text as text.
const declaredSecret = (places: Places, path: ConfigProvider.Path) =>
  reaches(places.secret, path) && !reaches(places.plain, path);

// A reference leaf becomes its value; one that does not resolve is a broken source, not a missing
// key, so the fallback provider is never asked.
const reveal = (ref: string) =>
  resolveSecret(ref).pipe(
    Effect.map((secret) => ConfigProvider.makeValue(Redacted.value(secret))),
    Effect.mapError(
      (unavailable) =>
        new ConfigProvider.SourceError({
          cause: unavailable,
          message: `${ref} did not resolve (${unavailable.code}): ${unavailable.message}`,
        })
    )
  );

/**
 * Installs a `ConfigProvider` that reads `settings.get`, in front of the provider already in
 * place (the environment, unless a test installed another). That provider answers every path the
 * settings' JSON form has no value at: a key the settings do not declare, and also a declared key
 * whose value is `null` or an optional field left unset, under exactly the name it was read by.
 * Provide it next to `settings.layer`; it has no reload of its own, so it sees exactly the last
 * value the worker accepted, with defaults filled in, and never a refused one.
 *
 * Paths follow the settings' JSON form, as `ConfigProvider.fromUnknown` reads it:
 * `Config.Int("holdMinutes")`, `Config.String("host").pipe(Config.nested("db"))`,
 * `Config.schema(Schema.Array(Schema.String), "tags")`. Values are as stored: a `${VAR}`
 * placeholder stays as written, since settings are read with expansion off.
 *
 * Measured on iii 0.27.1: a `Config` read in a handler sees a changed setting on its next read; a
 * layer that read `Config` once when it was built (the `layerConfig` of `@effect/ai-*` and
 * `effect/sql` clients) keeps that first value until it is rebuilt from `settings.changes`; the
 * start-up values (`III_URL`, `OTEL_SERVICE_NAME`, `III_CONFIG_NAME`) are read from the
 * environment before this layer exists, and keep coming from there.
 *
 * A field declared as `SecretRef` (`secret://NAME`, `env://NAME`) is resolved through
 * `resolveSecret` on every read, nothing cached, so `Config.Redacted("apiKey")` yields the
 * secret. Recognised: `SecretRef` itself or with `annotate`, `withDecodingDefaultKey`, further
 * checks, a brand, as an `optionalKey`, in a union with `null` or literals (`NullOr`), in a
 * `Struct` nested in the settings, as the items of an `Array` or a tuple and the values of a
 * `Record`. A path where another union member declares a plain string (`SecretRef | String`, or
 * a `{ kind: "text", value: String }` beside `{ kind: "secret", value: SecretRef }`) is not
 * resolved, whichever member the value is. Anything else (a `Schema.String` field, a
 * `Schema.Class`, a suspended schema, a value transformed into a reference, a `SecretRef` from
 * another copy of `iii-effect` than this package's) is NOT resolved: its text comes back as
 * written, even when it looks like a reference. A reference that does not resolve fails the read with a `SourceError` naming the
 * reference and the code: never a fall-through to the environment, and `Config.withDefault` does
 * not hide it. A provider cannot know how a key will be read, so `Config.String("apiKey")`
 * returns the plaintext too: read secret fields with `Config.Redacted`. The two facts on
 * `resolveSecret` apply here as well: any worker on the engine can add itself to a secret's
 * consumers, and a value returned from a handler lands on its trace span.
 */
export const layer = <A>(
  settings: Settings<A>
): Layer.Layer<never, never, Effect.Services<Settings<A>["get"]> | IIIWorker> =>
  ConfigProvider.layerAdd(
    Effect.gen(function* settingsView() {
      // `load` runs without requirements, so the view keeps the context it was built in.
      const context = yield* Effect.context<
        Effect.Services<Settings<A>["get"]> | IIIWorker
      >();
      const encode = Schema.encodeEffect(Schema.toCodecJson(settings.schema));
      const places = placesOf(settings.schema.ast);

      return ConfigProvider.make((path) =>
        Effect.gen(function* loadSetting() {
          const current = yield* settings.get;
          const json = yield* encode(current).pipe(
            Effect.mapError(
              (issue) =>
                new ConfigProvider.SourceError({
                  cause: issue,
                  message: `the settings did not encode: ${issue.message}`,
                })
            )
          );
          const node = yield* ConfigProvider.fromUnknown(json).load(path);
          return node?._tag === "Value" &&
            declaredSecret(places, path) &&
            isReference(node.value)
            ? yield* reveal(node.value)
            : node;
        }).pipe(Effect.provide(context))
      );
    }),
    { asPrimary: true }
  );
