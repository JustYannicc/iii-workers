// What belongs to the machine the media worker runs on, not to how it works: its container
// program, its image, its disk, and whether it may open addresses only that machine can reach.
// These come from the worker's environment and are read once, at start. They are kept out of
// the settings on purpose: a setting can be changed by anyone who may call configuration::set,
// and these decide what runs on the host.
import { readFile } from "node:fs/promises";

import { Config, Context, Effect, Layer, Schema } from "effect";

import { defaultRouteOf } from "./network.ts";
import type { Route } from "./network.ts";

export class Host extends Context.Service<
  Host,
  {
    /** The container program: `podman`, or the path to it. */
    readonly containerCommand: string;
    /** Extra arguments for `podman run`, such as the network the container may use. */
    readonly containerArgs: readonly string[];
    /** The host's default route as it is now, read each time it is asked. */
    readonly route: Effect.Effect<Route>;
    /** A proxy is set in the worker's environment, which podman hands to the container. */
    readonly proxied: boolean;
    /** The image with yt-dlp, ffmpeg and whisper.cpp. */
    readonly mediaImage: string;
    /** Where kept results and files in passing are stored. */
    readonly dataDir: string;
    /** Let links point at this host, private networks and tailnet addresses. */
    readonly allowPrivateAddresses: boolean;
    /** How many jobs have a container at once. */
    readonly concurrency: number;
  }
>()("media/Host") {}

export const HOST_DEFAULTS: Host["Service"] = {
  allowPrivateAddresses: false,
  concurrency: 2,
  containerArgs: [],
  containerCommand: "podman",
  proxied: false,
  route: Effect.succeed({ known: false }),
  dataDir: "data/media",
  mediaImage: "localhost/signalbox-media:1",
};

const text = (name: string, fallback: string) =>
  Config.String(name).pipe(Config.withDefault(fallback));

const Args = Schema.fromJsonString(Schema.Array(Schema.String));

// The variables podman copies into the container unless told --http-proxy=false.
const PROXIES = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "FTP_PROXY",
  "http_proxy",
  "https_proxy",
  "ftp_proxy",
];

export const hostLive = Layer.effect(
  Host,
  Effect.gen(function* readHost() {
    const args = yield* text("MEDIA_CONTAINER_ARGS", "[]");
    return {
      allowPrivateAddresses: yield* Config.Boolean(
        "MEDIA_ALLOW_PRIVATE_ADDRESSES"
      ).pipe(Config.withDefault(HOST_DEFAULTS.allowPrivateAddresses)),
      concurrency: Math.max(
        1,
        yield* Config.Int("MEDIA_CONCURRENCY").pipe(
          Config.withDefault(HOST_DEFAULTS.concurrency)
        )
      ),
      containerArgs: yield* Schema.decodeUnknownEffect(Args)(args).pipe(
        Effect.catch(() =>
          Effect.die(
            new Error(
              `MEDIA_CONTAINER_ARGS must be a JSON array of strings, such as ["--network=none"]; got ${args}`
            )
          )
        )
      ),
      containerCommand: yield* text(
        "MEDIA_CONTAINER_COMMAND",
        HOST_DEFAULTS.containerCommand
      ),
      dataDir: yield* text("MEDIA_DATA_DIR", HOST_DEFAULTS.dataDir),
      proxied: PROXIES.some((name) => (process.env[name] ?? "") !== ""),
      route: Effect.tryPromise(
        async () => await readFile("/proc/net/route", "utf-8")
      ).pipe(
        Effect.map((table): Route => ({
          known: true,
          name: defaultRouteOf(table),
        })),
        Effect.orElseSucceed((): Route => ({ known: false }))
      ),
      mediaImage: yield* text("MEDIA_IMAGE", HOST_DEFAULTS.mediaImage),
    };
  }).pipe(Effect.orDie)
);
