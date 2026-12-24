// What the tests run the worker's handlers on: a model folder in a temporary directory with a
// Kitten-shaped bundle whose ONNX file carries real metadata, a stand-in for the Python engine
// (the subject is the handlers, not sherpa-onnx), and stand-ins for llm-router's functions.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { implement, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker, TestLayerOptions } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { SherpaFailed } from "../src/contracts.ts";
import { Engine } from "../src/engine.ts";
import type { EngineArgs } from "../src/engine.ts";
import type { CatalogEntry } from "../src/families.ts";
import {
  modelProgressLive,
  modelsInstallLive,
  modelsListLive,
  modelsRemoveLive,
  onRouterReadyLive,
  refreshModelsLive,
  speakLive,
  transcribeLive,
  voicesLive,
} from "../src/handlers.ts";
import { installsLive } from "../src/install.ts";
import { followLive } from "../src/live.ts";
import { reconcile, register, routerLive } from "../src/router.ts";
import { settings } from "../src/settings.ts";
import { MARKER, modelsLive } from "../src/store.ts";

/** A protobuf varint. */
const varint = (value: number): number[] => {
  const out: number[] = [];
  let rest = value;
  while (rest >= 0x80) {
    out.push((rest % 0x80) + 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return out;
};

const field = (number: number, bytes: Buffer) =>
  Buffer.from([...varint(number * 8 + 2), ...varint(bytes.length), ...bytes]);

/** An ONNX ModelProto with an ir_version, a stand-in graph and these metadata_props. */
export const onnxWith = (metadata: Readonly<Record<string, string>>) =>
  Buffer.concat([
    Buffer.from([0x08, 0x09]),
    field(7, Buffer.alloc(4096, 7)),
    ...Object.entries(metadata).map(([key, value]) =>
      field(
        14,
        Buffer.concat([
          field(1, Buffer.from(key, "utf-8")),
          field(2, Buffer.from(value, "utf-8")),
        ])
      )
    ),
  ]);

export const KITTEN: CatalogEntry = {
  bytes: 0,
  family: "kitten",
  id: "kitten-nano-en-v0_8-int8",
  languages: ["en-US"],
  licence: "Apache-2.0",
  notes: "A test bundle.",
  sha256: "0".repeat(64),
  title: "Kitten nano v0.8",
  url: "http://127.0.0.1:9/never",
};

export const KITTEN_VOICES = "expr-voice-2-m,expr-voice-2-f,expr-voice-3-m";

/** A Kitten bundle's files, as unpacking its release leaves them, in `dir`. */
export const writeKitten = (dir: string) => {
  mkdirSync(path.join(dir, "espeak-ng-data"), { recursive: true });
  writeFileSync(
    path.join(dir, "model.int8.onnx"),
    onnxWith({ model_type: "kitten-tts", speaker_names: KITTEN_VOICES })
  );
  writeFileSync(path.join(dir, "voices.bin"), "");
  writeFileSync(path.join(dir, "tokens.txt"), "");
};

/** A model folder in a temporary directory, removed when the test ends. */
export const modelFolder = (onFinished: (cleanup: () => void) => void) => {
  const folder = mkdtempSync(path.join(tmpdir(), "provider-sherpa-"));
  onFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  return folder;
};

export const PARAKEET: CatalogEntry = {
  bytes: 0,
  family: "parakeet",
  id: "sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8",
  languages: ["de", "en"],
  licence: "CC-BY-4.0",
  notes: "A test bundle.",
  sha256: "0".repeat(64),
  title: "Parakeet Ultra",
  url: "http://127.0.0.1:9/never",
};

export const installParakeet = (folder: string) => {
  const dir = path.join(folder, PARAKEET.id);
  mkdirSync(dir, { recursive: true });
  for (const file of [
    "decoder.int8.onnx",
    "encoder.int8.onnx",
    "joiner.int8.onnx",
    "tokens.txt",
  ]) {
    writeFileSync(path.join(dir, file), "");
  }
  writeFileSync(path.join(dir, MARKER), "{}\n");
};

export const installKitten = (folder: string) => {
  const dir = path.join(folder, KITTEN.id);
  writeKitten(dir);
  writeFileSync(path.join(dir, MARKER), "{}\n");
};

export interface EngineCall {
  readonly op: string;
  readonly args: EngineArgs;
}

/** One second of silence at 24 kHz, as python/run.py answers a speak. */
export const SECOND = {
  first_audio_ms: 40,
  pcm16: Buffer.alloc(48_000).toString("base64"),
  sample_rate: 24_000,
  samples: 24_000,
  synthesis_ms: 250,
};

/** What python/run.py hears in a short recording: one segment per word. */
export const HEARD = {
  duration_secs: 40,
  segments: [
    { end_secs: 0.5, start_secs: 0.1, text: "Milch" },
    { end_secs: 1.1, start_secs: 0.6, text: "kaufen." },
  ],
  transcription_ms: 4000,
};

/** The engine, standing in for python/run.py: speaks a second of silence, hears HEARD, follows live speech by its bytes, unpacks a Kitten bundle. */
export const engineStandIn = (calls: EngineCall[]) =>
  Layer.succeed(Engine, {
    run: (op, args, model) =>
      Effect.suspend((): Effect.Effect<unknown, SherpaFailed> => {
        calls.push({ args, op });
        if (op === "speak") {
          return Effect.succeed(SECOND);
        }
        if (op === "transcribe") {
          return Effect.succeed(HEARD);
        }
        if (op === "follow") {
          const pcm = Schema.decodeUnknownSync(Schema.String)(args.pcm16);
          return Effect.succeed({
            settled: "",
            settled_samples: 0,
            text: `${Buffer.from(pcm, "base64").length} bytes.`,
            transcription_ms: 10,
            words: [{ start_secs: 0, text: "bytes" }],
          });
        }
        if (op === "unpack") {
          const into = Schema.decodeUnknownSync(Schema.String)(args.into);
          if (model === null) {
            return Effect.fail(
              new SherpaFailed({
                message: "no model",
                model,
                reason: "unpack_failed",
              })
            );
          }
          writeKitten(path.join(into, model));
          return Effect.succeed({ unpacked: true });
        }
        return Effect.succeed({ dropped: 0 });
      }),
  });

export interface RouterSeen {
  readonly registered: unknown[];
  readonly reconciled: unknown[];
}

const routerStandIns = (seen: RouterSeen) => [
  implement(register, (input) =>
    Effect.sync(() => {
      seen.registered.push(input);
      // As llm-router does: a token presented on the first registration is the one it binds.
      return { registration_token: input.token ?? "token-1" };
    })
  ),
  implement(reconcile, (input) =>
    Effect.sync(() => {
      seen.reconciled.push(input);
      return {};
    })
  ),
];

export interface Run {
  readonly folder: string;
  readonly catalog?: readonly CatalogEntry[];
  readonly engine?: Layer.Layer<Engine>;
  readonly calls?: EngineCall[];
  /** The handler of live speech, when the worker's own is not the one. */
  readonly follow?: typeof followLive;
  readonly router?: RouterSeen;
  readonly events?: WideEvent[];
  /** Around every call the worker sends, as testLayer's `intercept`. */
  readonly intercept?: TestLayerOptions["intercept"];
  /** Which of the worker's functions something observes (its events are raised only then). */
  readonly observed?: (functionId: string) => boolean;
}

const Invocation = Schema.Struct({
  iii: Schema.Struct({ function: Schema.String }),
});

/** The wide event of the first invocation of `functionId` among `events`. */
export const eventOf = (events: readonly WideEvent[], functionId: string) =>
  events.find(
    (event) => Schema.is(Invocation)(event) && event.iii.function === functionId
  );

/** The worker's functions served on a test worker, with its services, for `effect` to call. */
export const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: Run
) => {
  const machine = { models: options.folder, python: ["python3"] };
  const services = installsLive.pipe(
    Layer.provideMerge(routerLive),
    Layer.provideMerge(modelsLive(machine, options.catalog ?? [KITTEN])),
    Layer.provideMerge(options.engine ?? engineStandIn(options.calls ?? []))
  );
  const worker = serve(
    speakLive,
    transcribeLive,
    options.follow ?? followLive,
    voicesLive,
    modelsListLive,
    modelsInstallLive,
    modelsRemoveLive,
    refreshModelsLive,
    onRouterReadyLive,
    modelProgressLive,
    ...routerStandIns(options.router ?? { reconciled: [], registered: [] })
  ).pipe(
    Layer.provide(services),
    Layer.provide(
      settings.of({
        defaultModel: KITTEN.id,
        installOnStart: [],
        keepLoaded: 2,
        liveSeconds: 0.5,
        threads: 2,
        waitSeconds: 20,
      })
    ),
    Layer.provideMerge(
      testLayer({
        intercept: options.intercept ?? ((_call, proceed) => proceed),
        name: manifest.name,
        observed: options.observed ?? (() => false),
        onEvent: (event) => {
          options.events?.push(event);
        },
        state: memoryState(),
      })
    )
  );
  return await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
};
