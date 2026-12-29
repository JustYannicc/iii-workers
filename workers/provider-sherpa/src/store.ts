// The models: the catalog of what can be installed (catalog.json, from k2-fsa's release) and
// what is installed in the machine's model folder, one folder per model id. A folder counts as
// installed only once its marker is written, after the bundle was checked and unpacked whole.
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";

import { Context, Effect, Layer, Schema } from "effect";

import catalogJson from "./catalog.json" with { type: "json" };
import { SherpaFailed } from "./contracts.ts";
import { layout } from "./families.ts";
import type { CatalogEntry, Layout } from "./families.ts";
import type { Machine } from "./machine.ts";
import { readVoices } from "./voices.ts";
import type { Voice } from "./voices.ts";

/** Written into a model's folder once it is whole; its absence means "not installed". */
export const MARKER = ".provider-sherpa-installed";

const Entry = Schema.Struct({
  bytes: Schema.Int,
  family: Schema.Literals([
    "supertonic",
    "kokoro",
    "kitten",
    "piper",
    "parakeet",
  ]),
  files: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        bytes: Schema.Int,
        path: Schema.String,
        sha256: Schema.String,
      })
    )
  ),
  id: Schema.String,
  languages: Schema.Array(Schema.String),
  licence: Schema.String,
  notes: Schema.String,
  quality: Schema.optionalKey(Schema.String),
  sha256: Schema.String,
  title: Schema.String,
  url: Schema.String,
});

export const CATALOG: readonly CatalogEntry[] = Schema.decodeUnknownSync(
  Schema.Array(Entry)
)(catalogJson);

/** One installed model, ready to use. */
export interface Installed {
  readonly entry: CatalogEntry;
  readonly dir: string;
  /** Empty for a model that turns speech into text. */
  readonly voices: readonly Voice[];
  /** sherpa-onnx's files for a voice (Kokoro's espeak-ng languages need their `lang`). */
  readonly layoutFor: (voice?: Voice) => Layout;
}

export class Models extends Context.Service<
  Models,
  {
    readonly folder: string;
    readonly catalog: readonly CatalogEntry[];
    /** The catalog entry, or unknown_model. */
    readonly entry: (id: string) => Effect.Effect<CatalogEntry, SherpaFailed>;
    /** The installed model, or not_installed. */
    readonly installed: (id: string) => Effect.Effect<Installed, SherpaFailed>;
    /** Every installed model, in catalog order. */
    readonly all: Effect.Effect<readonly Installed[]>;
    /** Forget what was read of a model, after it was installed or removed. */
    readonly forget: (id: string) => Effect.Effect<void>;
  }
>()("provider-sherpa/Models") {}

const read = async (entry: CatalogEntry, folder: string) => {
  const dir = path.join(folder, entry.id);
  const names = await readdir(dir);
  const files = names.toSorted();
  const plain = layout(entry.family, dir, files);
  const voices = await readVoices(entry, dir, files, plain.metadata);
  const installed: Installed = {
    dir,
    entry,
    layoutFor: (voice) =>
      layout(
        entry.family,
        dir,
        files,
        voice?.lang,
        voice?.languages.includes("en-GB") === true ? "gb" : "us"
      ),
    voices,
  };
  return installed;
};

/** The models in `machine`'s folder; `catalog` is what can be installed (tests give their own). */
export const modelsLive = (
  machine: Machine,
  catalog: readonly CatalogEntry[] = CATALOG
) =>
  Layer.sync(Models, () => {
    const folder = machine.models;
    const byId = new Map(catalog.map((entry) => [entry.id, entry]));
    const known = new Map<string, Installed>();
    const entry = (id: string) => {
      const found = byId.get(id);
      return found === undefined
        ? Effect.fail(
            new SherpaFailed({
              message: `${id} is not a model of provider::sherpa::models::list`,
              model: id,
              reason: "unknown_model",
            })
          )
        : Effect.succeed(found);
    };
    const installed = (id: string) =>
      Effect.gen(function* readInstalled() {
        const found = yield* entry(id);
        const cached = known.get(id);
        if (cached !== undefined) {
          return cached;
        }
        if (!existsSync(path.join(folder, id, MARKER))) {
          return yield* new SherpaFailed({
            message: `${id} is not installed: provider::sherpa::models::install installs it`,
            model: id,
            reason: "not_installed",
          });
        }
        const loaded = yield* Effect.tryPromise({
          catch: () =>
            new SherpaFailed({
              message: `${id}'s folder could not be read whole: install it again`,
              model: id,
              reason: "not_installed",
            }),
          try: async () => await read(found, folder),
        });
        // A removal may have run while the folder was read: cache only what is still installed.
        if (existsSync(path.join(folder, id, MARKER))) {
          known.set(id, loaded);
        }
        return loaded;
      });
    const all = Effect.gen(function* readAll() {
      const names = new Set(
        yield* Effect.promise(
          async () => await readdir(folder).catch((): string[] => [])
        )
      );
      const out: Installed[] = [];
      for (const candidate of catalog) {
        if (names.has(candidate.id)) {
          const one = yield* installed(candidate.id).pipe(Effect.option);
          if (one._tag === "Some") {
            out.push(one.value);
          }
        }
      }
      return out;
    });
    return {
      all,
      catalog,
      entry,
      folder,
      forget: (id) =>
        Effect.sync(() => {
          known.delete(id);
        }),
      installed,
    };
  });

/** Whether a model folder is whole, from the marker alone (used before anything is cached). */
export const isInstalled = (folder: string, id: string) =>
  existsSync(path.join(folder, id, MARKER));

/** The marker's record: what was installed, from what, and when. */
export const markerText = (entry: CatalogEntry) =>
  `${JSON.stringify({ id: entry.id, installed_at: new Date().toISOString(), sha256: entry.sha256 })}\n`;
