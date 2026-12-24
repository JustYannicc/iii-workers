// What belongs to the machine: its container program and the image with the tools. Both come from
// the worker's environment, never from a setting, since anyone who may change a setting could
// otherwise choose what runs here.
import { Config, Context, Effect, Layer } from "effect";

export class Host extends Context.Service<
  Host,
  {
    /** The container program: `podman`, or the path to it. */
    readonly containerCommand: string;
    /** The image container/Containerfile makes. */
    readonly image: string;
    /** How many tools run at once. */
    readonly atOnce: number;
  }
>()("command-line/Host") {}

export const hostLive = Layer.effect(
  Host,
  Effect.gen(function* readHost() {
    return {
      atOnce: Math.max(
        1,
        yield* Config.Int("COMMAND_LINE_CONCURRENCY").pipe(
          Config.withDefault(2)
        )
      ),
      containerCommand: yield* Config.String(
        "COMMAND_LINE_CONTAINER_COMMAND"
      ).pipe(Config.withDefault("podman")),
      image: yield* Config.String("COMMAND_LINE_IMAGE").pipe(
        Config.withDefault("localhost/command-line:1")
      ),
    };
  }).pipe(Effect.orDie)
);
