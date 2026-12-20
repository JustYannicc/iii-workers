// Edge's voice list, kept for the hours the settings say and read again when it is older, and
// the choice of a voice for a request: the one named, else the language's from the settings,
// else Edge's first for the language, else the fallback.
import { Context, Effect, Layer, Option, Ref, Schema, Semaphore } from "effect";

import { EdgeUnavailable, UnknownVoice } from "./contracts.ts";
import type { Voice, EdgeRefused } from "./contracts.ts";
import { Edge } from "./edge/client.ts";
import type { Settings } from "./settings.ts";

const EdgeVoice = Schema.Struct({
  FriendlyName: Schema.optionalKey(Schema.String),
  Gender: Schema.optionalKey(Schema.String),
  Locale: Schema.String,
  LocaleName: Schema.optionalKey(Schema.String),
  ShortName: Schema.String,
  VoiceTag: Schema.optionalKey(
    Schema.Struct({
      VoicePersonalities: Schema.optionalKey(Schema.Array(Schema.String)),
    })
  ),
});
const decodeList = Schema.decodeUnknownEffect(Schema.Array(EdgeVoice));

export type VoiceRow = typeof Voice.Type;

/** `en-US-AndrewMultilingualNeural` → `Andrew Multilingual`. */
const nameOf = (shortName: string, locale: string) =>
  shortName
    .slice(locale.length + 1)
    .replace(/Neural$/u, "")
    .replaceAll(/(?<=[a-z])(?=[A-Z])/gu, " ");

/** A row while it is built: the optional fields are set only when Edge has them. */
interface RowDraft {
  description?: string;
  gender?: string;
  id: string;
  languages: string[];
  name: string;
}

export const toRow = (voice: typeof EdgeVoice.Type): VoiceRow => {
  const traits = voice.VoiceTag?.VoicePersonalities ?? [];
  const description = [
    voice.LocaleName,
    traits.length > 0 ? traits.join(", ").toLowerCase() : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(": ");
  const row: RowDraft = {
    id: voice.ShortName,
    languages: [voice.Locale],
    name: nameOf(voice.ShortName, voice.Locale) || voice.ShortName,
  };
  if (description !== "") {
    row.description = description;
  }
  if (voice.Gender !== undefined) {
    row.gender = voice.Gender.toLowerCase();
  }
  return row;
};

/** `en` matches `en-US`; `en-US` matches only itself. Case does not matter. */
export const speaks = (row: VoiceRow, language: string) => {
  const wanted = language.toLowerCase();
  return row.languages.some((locale) => {
    const own = locale.toLowerCase();
    return own === wanted || own.startsWith(`${wanted}-`);
  });
};

/** The primary language of each locale: what the router's model record lists. */
export const languagesOf = (rows: readonly VoiceRow[]) =>
  [
    ...new Set(
      rows.flatMap((row) =>
        row.languages.map((locale) => locale.split("-")[0] ?? locale)
      )
    ),
  ].toSorted();

export class Voices extends Context.Service<
  Voices,
  {
    /** The list, read again when older than `maxAgeHours` or when `fresh`. */
    readonly list: (
      maxAgeHours: number,
      fresh?: boolean
    ) => Effect.Effect<readonly VoiceRow[], EdgeRefused | EdgeUnavailable>;
  }
>()("provider-edge/Voices") {}

export const voicesLayer: Layer.Layer<Voices, never, Edge> = Layer.effect(
  Voices,
  Effect.gen(function* voices() {
    const edge = yield* Edge;
    const kept = yield* Ref.make<
      Option.Option<{ readonly at: number; readonly rows: readonly VoiceRow[] }>
    >(Option.none());
    // One read at a time: callers that arrive during a read get its answer.
    const reading = yield* Semaphore.make(1);
    const read = edge.voiceList.pipe(
      Effect.flatMap((raw) => decodeList(raw)),
      Effect.catchTag("SchemaError", () =>
        Effect.fail(
          new EdgeUnavailable({
            reason: "its voice list is not in the form it used to be",
          })
        )
      ),
      Effect.map((list) => list.map(toRow))
    );
    return Voices.of({
      list: (maxAgeHours, fresh = false) =>
        reading.withPermits(1)(
          Effect.gen(function* listVoices() {
            const now = Date.now();
            const current = yield* Ref.get(kept);
            if (
              !fresh &&
              Option.isSome(current) &&
              now - current.value.at < maxAgeHours * 3_600_000
            ) {
              return current.value.rows;
            }
            const rows = yield* read;
            yield* Ref.set(kept, Option.some({ at: now, rows }));
            return rows;
          })
        ),
    });
  })
);

export interface VoiceChoice {
  readonly voice: string;
  /** Where it came from, for the wide event. */
  readonly from: "request" | "setting" | "list" | "fallback";
}

/**
 * The voice for a request. A named voice must be on Edge's list: Edge answers an id it does not
 * list with another voice, which would quietly speak in someone else's. Without the list (Edge's
 * list could not be read) a named voice goes as given.
 */
export const chooseVoice = (
  requested: string | undefined,
  language: string | undefined,
  rows: readonly VoiceRow[] | undefined,
  current: Pick<Settings, "fallbackVoice" | "languageVoices">
): Effect.Effect<VoiceChoice, UnknownVoice> => {
  const listed = (id: string) =>
    rows?.find((row) => row.id.toLowerCase() === id.toLowerCase());
  const named = (id: string, from: VoiceChoice["from"]) => {
    if (rows === undefined) {
      return Effect.succeed({ from, voice: id });
    }
    const row = listed(id);
    return row === undefined
      ? Effect.fail(
          new UnknownVoice({
            reason:
              from === "request"
                ? "Edge does not list it now and would answer with another voice; provider::edge::voices lists the ones it has"
                : `the setting ${from === "setting" ? "languageVoices" : "fallbackVoice"} names it, but Edge does not list it now`,
            voice: id,
          })
        )
      : Effect.succeed({ from, voice: row.id });
  };
  if (requested !== undefined && requested.trim() !== "") {
    return named(requested.trim(), "request");
  }
  if (language !== undefined && language.trim() !== "") {
    const wanted = language.trim().toLowerCase();
    const primary = wanted.split("-")[0] ?? wanted;
    const setting =
      Object.entries(current.languageVoices).find(
        ([key]) => key.toLowerCase() === wanted
      ) ??
      Object.entries(current.languageVoices).find(
        ([key]) => key.toLowerCase() === primary
      );
    if (setting !== undefined) {
      return named(setting[1], "setting");
    }
    // A bare language prefers its home locale (de → de-DE, en → en-US) over the list's order.
    const home = (
      primary === "en" ? "en-us" : `${primary}-${primary}`
    ).toLowerCase();
    const candidates = rows?.filter((row) => speaks(row, wanted)) ?? [];
    const pool =
      candidates.length > 0
        ? candidates
        : (rows?.filter((row) => speaks(row, primary)) ?? []);
    const first =
      (wanted === primary
        ? pool.find((row) =>
            row.languages.some((locale) => locale.toLowerCase() === home)
          )
        : undefined) ?? pool[0];
    if (first !== undefined) {
      return Effect.succeed({ from: "list", voice: first.id });
    }
  }
  return named(current.fallbackVoice, "fallback");
};
