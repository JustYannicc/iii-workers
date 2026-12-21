// CloakHQ's two public reads this worker makes: which build is the latest for a platform, and the
// signed manifest of a version. Neither carries the licence key: only the browser's download of the
// archive does. Where builds come from is the machine's, from the environment, never a setting (any
// caller of configuration::set could change a setting): CLOAKBROWSER_ORIGIN for a mirror,
// CLOAKBROWSER_SIGNING_KEY for that mirror's key, and CLOAKBROWSER_VERSION to stay on a version.
import { Config, Context, Effect, Layer, Schema, Stream } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import { CLOAKHQ_SIGNING_KEY, isVersion } from "./manifest.ts";
import { CloakHQUnreachable } from "./unreachable.ts";

export { CloakHQUnreachable } from "./unreachable.ts";

export const CLOAKHQ_ORIGIN = "https://cloakbrowser.dev";

export interface Fetched {
  readonly manifest: Uint8Array;
  readonly signature: string;
}

export interface CloakHQReads {
  /** Where builds come from, without a trailing slash. */
  readonly origin: string;
  /** The Ed25519 key manifests must be signed with, base64 of the raw 32 bytes. */
  readonly signingKey: string;
  /** The version to stay on; empty follows the latest. */
  readonly pinned: string;
  readonly latest: (tag: string) => Effect.Effect<string, CloakHQUnreachable>;
  readonly manifest: (
    version: string
  ) => Effect.Effect<Fetched, CloakHQUnreachable>;
}

export class CloakHQ extends Context.Service<CloakHQ, CloakHQReads>()(
  "cloakbrowser/CloakHQ"
) {}

/** One read, headers and body together. */
const READ_TIMEOUT = "4 seconds";
/** A manifest is a few lines; anything this large is not one. */
const MAX_BODY_BYTES = 64 * 1024;

const Latest = Schema.Struct({ version: Schema.String });
const decodeLatest = Schema.decodeUnknownOption(Schema.fromJsonString(Latest));

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf-8");

/** https, or plain http on this machine's loopback (a mirror in a test). */
export const usableOrigin = (raw: string): string | undefined => {
  try {
    const url = new URL(raw);
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    const secure =
      url.protocol === "https:" || (url.protocol === "http:" && loopback);
    return secure &&
      url.username === "" &&
      url.password === "" &&
      url.search === "" &&
      url.hash === ""
      ? url.origin + url.pathname.replace(/\/+$/u, "")
      : undefined;
  } catch {
    return undefined;
  }
};

/** An environment variable, a blank one counting as unset. */
const fromEnv = (name: string, fallback: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.map((value) => (value.trim() === "" ? fallback : value.trim()))
  );

/** The environment's choices, checked: a wrong one stops the worker at start, saying which. */
export const machine = Effect.gen(function* read() {
  const origin = usableOrigin(
    yield* fromEnv("CLOAKBROWSER_ORIGIN", CLOAKHQ_ORIGIN)
  );
  if (origin === undefined) {
    return yield* Effect.die(
      new Error(
        "CLOAKBROWSER_ORIGIN must be an https address (http only on loopback), with no user, query or fragment"
      )
    );
  }
  const signingKey = yield* fromEnv(
    "CLOAKBROWSER_SIGNING_KEY",
    CLOAKHQ_SIGNING_KEY
  );
  if (Buffer.from(signingKey, "base64").length !== 32) {
    return yield* Effect.die(
      new Error(
        "CLOAKBROWSER_SIGNING_KEY must be base64 of a raw 32-byte Ed25519 key"
      )
    );
  }
  const pinned = yield* fromEnv("CLOAKBROWSER_VERSION", "");
  if (pinned !== "" && !isVersion(pinned)) {
    return yield* Effect.die(
      new Error(
        "CLOAKBROWSER_VERSION must be a CloakBrowser version such as 159.0.8154.58.1"
      )
    );
  }
  return { origin, pinned, signingKey };
});

/** CloakHQ over HTTP, from the environment. */
export const layer = Layer.effect(
  CloakHQ,
  Effect.gen(function* cloakhq() {
    const client = yield* HttpClient.HttpClient;
    const { origin, pinned, signingKey } = yield* machine;
    const get = (
      step: CloakHQUnreachable["step"],
      url: string,
      headers: Record<string, string> = {}
    ) =>
      client
        .execute(
          HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers))
        )
        .pipe(
          Effect.flatMap((response) =>
            response.status >= 200 && response.status < 300
              ? Stream.runFoldEffect(
                  response.stream,
                  () => new Uint8Array(0),
                  (body, chunk) =>
                    body.length + chunk.length > MAX_BODY_BYTES
                      ? Effect.fail(new CloakHQUnreachable({ step }))
                      : Effect.succeed(
                          new Uint8Array(Buffer.concat([body, chunk]))
                        )
                )
              : Effect.fail(
                  new CloakHQUnreachable({ status: response.status, step })
                )
          ),
          Effect.timeout(READ_TIMEOUT),
          // The transport's own words name the address: only the step.
          Effect.mapError((failure) =>
            failure instanceof CloakHQUnreachable
              ? failure
              : new CloakHQUnreachable({ step })
          )
        );
    return CloakHQ.of({
      latest: (tag) =>
        get("latest", `${origin}/api/download/version`, {
          "X-Platform": tag,
        }).pipe(
          Effect.flatMap((body) => {
            const answer = decodeLatest(text(body));
            return answer._tag === "Some" && isVersion(answer.value.version)
              ? Effect.succeed(answer.value.version)
              : Effect.fail(new CloakHQUnreachable({ step: "latest" }));
          })
        ),
      manifest: (version) =>
        Effect.gen(function* manifest() {
          const base = `${origin}/releases/pro/chromium-v${version}`;
          const sums = yield* get("manifest", `${base}/SHA256SUMS`);
          const signature = yield* get("signature", `${base}/SHA256SUMS.sig`);
          return { manifest: sums, signature: text(signature) };
        }),
      origin,
      pinned,
      signingKey,
    });
  })
);
