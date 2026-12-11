// The engine's own model front door, for a provider package (`@effect/ai-openai-compat`, …) that
// needs what iii's router cannot carry. Where the front door is and which secret holds this
// worker's client key belong to the machine, so both come from the worker's environment, never
// from a setting or a caller: anyone who can call `configuration::set` can change a setting, and
// a setting that chose the address would choose where the key goes.
import { Effect, Layer, Schema } from "effect";
import type { Redacted } from "effect";
import type { IIIWorker } from "iii-effect";

import { isReference, resolveSecret } from "./secrets.ts";
import type { SecretUnavailable } from "./secrets.ts";

/** The variable that holds the front door's address: https, or plain http on loopback. */
export const URL_VARIABLE = "III_FRONT_DOOR_URL";
/** The variable that holds the reference to this worker's client key: `secret://NAME`. */
export const KEY_VARIABLE = "III_FRONT_DOOR_KEY";

/** The front door cannot be used: its variables are missing or its address is refused. */
export class FrontDoorUnavailable extends Schema.TaggedError<FrontDoorUnavailable>()(
  "FrontDoorUnavailable",
  { reason: Schema.String }
) {}

/** Where to send requests, and the client key to send with them. */
export interface FrontDoor {
  readonly url: string;
  readonly key: Redacted.Redacted;
}

const LOOPBACK = new Set(["localhost", "[::1]"]);
/** 127.0.0.0/8 written as an address, not a name that starts like one. */
const LOOPBACK_V4 = /^127(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/u;

const refused = (reason: string) =>
  Effect.fail(new FrontDoorUnavailable({ reason }));

/**
 * The address, if the key may go there: https anywhere, plain http only to this machine, and no
 * credentials in the address itself.
 */
export const checkAddress = (
  raw: string
): Effect.Effect<string, FrontDoorUnavailable> => {
  if (!URL.canParse(raw)) {
    return refused(`${URL_VARIABLE} is not an address`);
  }
  const address = new URL(raw);
  if (address.username !== "" || address.password !== "") {
    return refused(`${URL_VARIABLE} must not carry credentials`);
  }
  const loopback =
    LOOPBACK.has(address.hostname) || LOOPBACK_V4.test(address.hostname);
  if (
    address.protocol === "https:" ||
    (address.protocol === "http:" && loopback)
  ) {
    return Effect.succeed(raw);
  }
  return refused(
    `${URL_VARIABLE} must be https, or http to this machine (${address.protocol}//${address.hostname} refused)`
  );
};

/**
 * The front door named by this worker's environment, with the client key resolved from iii's
 * secrets worker. Read when the Effect runs, so a rotated key applies to the next build.
 */
export const frontDoor: Effect.Effect<
  FrontDoor,
  FrontDoorUnavailable | SecretUnavailable,
  IIIWorker
> = Effect.gen(function* readFrontDoor() {
  const raw = process.env[URL_VARIABLE] ?? "";
  const ref = process.env[KEY_VARIABLE] ?? "";
  if (raw === "") {
    return yield* refused(
      `${URL_VARIABLE} is not set in the worker's environment`
    );
  }
  // Only the secrets worker's own store: `env://` would resolve in its environment instead.
  if (!(ref.startsWith("secret://") && isReference(ref))) {
    return yield* refused(
      `${KEY_VARIABLE} must be a reference (secret://NAME) to this worker's client key`
    );
  }
  const url = yield* checkAddress(raw);
  const key = yield* resolveSecret(ref);
  return { key, url };
});

/**
 * A provider package's client built for the front door:
 * `layer((door) => OpenAiClient.layer({ apiKey: door.key, apiUrl: door.url }))`. The address
 * comes only from the environment, but `make`, the `HttpClient` the worker provides and any
 * client transform it configures are the worker's own code and see the key: they are trusted.
 */
export const layer = <ROut, E, R>(
  make: (door: FrontDoor) => Layer.Layer<ROut, E, R>
): Layer.Layer<
  ROut,
  E | FrontDoorUnavailable | SecretUnavailable,
  R | IIIWorker
> => Layer.unwrap(frontDoor.pipe(Effect.map((door) => make(door))));
