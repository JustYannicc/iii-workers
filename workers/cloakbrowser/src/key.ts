// The licence key, read and held to its shape, and the platform the browser last asked for (what
// status reports on).
import { Context, Effect, Layer, Redacted, Ref } from "effect";
import { resolveSecret, SecretUnavailable } from "iii-effect-adapters/secrets";

const LICENCE_KEY = /^cb_[A-Za-z0-9_-]{1,512}$/u;

/**
 * Whether a value, without the whitespace around it, is shaped like a CloakBrowser licence key:
 * cb_ and letters, digits, - and _, as CloakHQ's own wrapper takes it.
 */
export const isLicenceKey = (value: string): boolean =>
  LICENCE_KEY.test(value.trim());

/** The key behind `ref`, or what is wrong with it; the secrets worker's code alone, never its words. */
export type Licence =
  | { readonly value: string }
  | {
      readonly problem: "key_missing" | "key_unreadable" | "key_malformed";
      readonly code?: string;
    };

export const readLicence = (ref: string) =>
  resolveSecret(ref).pipe(
    // A slow secrets backend must not eat the browser's wait for the answer.
    Effect.timeoutOrElse({
      duration: "3 seconds",
      orElse: () =>
        Effect.fail(
          new SecretUnavailable({
            code: "TIMEOUT",
            message: "secrets::resolve did not answer in time",
          })
        ),
    }),
    Effect.map((secret): Licence => {
      const value = Redacted.value(secret).trim();
      return isLicenceKey(value) ? { value } : { problem: "key_malformed" };
    }),
    Effect.catchTag("SecretUnavailable", (failure) =>
      Effect.succeed<Licence>({
        code: failure.code,
        problem:
          failure.code === "SECRET_NOT_FOUND"
            ? "key_missing"
            : "key_unreadable",
      })
    )
  );

/** The CloakHQ platform tag the browser last asked for; linux-x64 until it asks. */
export class LastPlatform extends Context.Service<
  LastPlatform,
  Ref.Ref<string>
>()("cloakbrowser/LastPlatform") {}

export const lastPlatformLayer = Layer.effect(
  LastPlatform,
  Ref.make("linux-x64")
);

/** Read inside handlers. */
export const lastPlatform = Effect.gen(function* read() {
  return yield* Ref.get(yield* LastPlatform);
});
