// What belongs to the machine the reader runs on, not to how it reads: where its container
// program and its disk are, and whether it may open addresses only that machine can reach.
// These come from the worker's environment and are read once, at start. They are kept out of
// the settings on purpose: a setting can be changed by anyone who may call
// configuration::set, and these decide what runs on the host.
import { Config, Context, Effect, Layer, Schema } from "effect";

export class Host extends Context.Service<
  Host,
  {
    /** The container program: `podman`, or the path to it. */
    readonly containerCommand: string;
    /** Extra arguments for `podman run`, such as the network the container may use. */
    readonly containerArgs: readonly string[];
    /** The image with yt-dlp, ffmpeg and whisper.cpp. */
    readonly mediaImage: string;
    /** Where kept reads are stored. */
    readonly dataDir: string;
    /** Let links point at this host, private networks and tailnet addresses. */
    readonly allowPrivateAddresses: boolean;
    /** How many video or audio links are worked on at once. */
    readonly mediaConcurrency: number;
  }
>()("signalbox-reader/Host") {}

export const HOST_DEFAULTS: Host["Service"] = {
  allowPrivateAddresses: false,
  containerArgs: [],
  containerCommand: "podman",
  dataDir: "data/reader",
  mediaConcurrency: 2,
  mediaImage: "localhost/signalbox-reader-media:1",
};

const text = (name: string, fallback: string) =>
  Config.String(name).pipe(Config.withDefault(fallback));

const Args = Schema.fromJsonString(Schema.Array(Schema.String));

export const hostLive = Layer.effect(
  Host,
  Effect.gen(function* readHost() {
    const args = yield* text("READER_CONTAINER_ARGS", "[]");
    return {
      allowPrivateAddresses: yield* Config.Boolean(
        "READER_ALLOW_PRIVATE_ADDRESSES"
      ).pipe(Config.withDefault(HOST_DEFAULTS.allowPrivateAddresses)),
      containerArgs: yield* Schema.decodeUnknownEffect(Args)(args).pipe(
        Effect.mapError(
          () =>
            new Error(
              `READER_CONTAINER_ARGS must be a JSON array of strings, such as ["--network=none"]; got ${args}`
            )
        )
      ),
      containerCommand: yield* text(
        "READER_CONTAINER_COMMAND",
        HOST_DEFAULTS.containerCommand
      ),
      dataDir: yield* text("READER_DATA_DIR", HOST_DEFAULTS.dataDir),
      mediaConcurrency: Math.max(
        1,
        yield* Config.Int("READER_MEDIA_CONCURRENCY").pipe(
          Config.withDefault(HOST_DEFAULTS.mediaConcurrency)
        )
      ),
      mediaImage: yield* text("READER_MEDIA_IMAGE", HOST_DEFAULTS.mediaImage),
    };
  }).pipe(Effect.orDie)
);
