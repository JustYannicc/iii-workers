// What belongs to the machine the reader runs on, not to how it reads: where its disk is, and
// whether it may open addresses only that machine can reach.
// These come from the worker's environment and are read once, at start. They are kept out of
// the settings on purpose: a setting can be changed by anyone who may call
// configuration::set, and these decide what runs on the host.
import { Config, Context, Effect, Layer } from "effect";

export class Host extends Context.Service<
  Host,
  {
    /** Where kept reads are stored. */
    readonly dataDir: string;
    /** Let links point at this host, private networks and tailnet addresses. */
    readonly allowPrivateAddresses: boolean;
    /** Look a link's name up before opening it. Always on; tests turn it off. */
    readonly lookUpNames: boolean;
  }
>()("reader/Host") {}

export const HOST_DEFAULTS: Host["Service"] = {
  allowPrivateAddresses: false,
  dataDir: "data/reader",
  lookUpNames: true,
};

const text = (name: string, fallback: string) =>
  Config.String(name).pipe(Config.withDefault(fallback));

export const hostLive = Layer.effect(
  Host,
  Effect.gen(function* readHost() {
    return {
      allowPrivateAddresses: yield* Config.Boolean(
        "READER_ALLOW_PRIVATE_ADDRESSES"
      ).pipe(Config.withDefault(HOST_DEFAULTS.allowPrivateAddresses)),
      dataDir: yield* text("READER_DATA_DIR", HOST_DEFAULTS.dataDir),
      lookUpNames: true,
    };
  }).pipe(Effect.orDie)
);
