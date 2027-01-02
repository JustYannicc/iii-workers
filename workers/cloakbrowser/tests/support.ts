// What the tests share: a signing key of their own, manifests it signs, a stand-in for CloakHQ's two
// reads, and the worker's functions on a test layer with a stand-in for secrets::resolve.
import { generateKeyPairSync, sign } from "node:crypto";

import { Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import { CallFailed, memoryState, serve, testLayer } from "iii-effect";
import type { IIIWorker, MemoryState, Recognition } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import { recentLayer } from "../src/asked.ts";
import { browserLayer } from "../src/callers.ts";
import { CloakHQ, CloakHQUnreachable } from "../src/cloakhq.ts";
import { lastPlatformLayer } from "../src/key.ts";
import { launchLive } from "../src/launch.ts";
import { look, versionLive } from "../src/offered.ts";
import { MachineSeed } from "../src/seed.ts";
import { settings } from "../src/settings.ts";
import type { Settings } from "../src/settings.ts";
import { started } from "../src/starts.ts";
import { statusLive } from "../src/status.ts";

export const KEY = "cb_test-key-NEVER-logged-0123456789";
export const ORIGIN = "https://mirror.example.com";

const pair = generateKeyPairSync("ed25519");
/** The tests' signing key, base64 of the raw 32 bytes, as CloakHQ's is pinned. */
export const SIGNING_KEY = pair.publicKey
  .export({ format: "der", type: "spki" })
  .subarray(-32)
  .toString("base64");
const other = generateKeyPairSync("ed25519");

/** A SHA256SUMS of `version` naming `sum` for the linux-x64 archive. */
export const sums = (version: string, sum: string, extra = ""): Uint8Array =>
  Buffer.from(
    `version=${version}\n${sum}  cloakbrowser-linux-x64.tar.gz\n${"b".repeat(64)}  cloakbrowser-darwin-arm64.tar.gz\n${extra}`
  );

/** Its signature as CloakHQ publishes it: base64 of the raw 64 bytes. */
export const signed = (manifest: Uint8Array, byOther = false): string =>
  sign(null, manifest, byOther ? other.privateKey : pair.privateKey).toString(
    "base64"
  );

export interface Releases {
  /** The latest version per platform tag; absent means CloakHQ does not answer. */
  latest: string | undefined;
  /** Each version's manifest and signature. */
  manifests: Map<string, { manifest: Uint8Array; signature: string }>;
  /** Reads made, as `latest:<tag>` and `manifest:<version>`. */
  asked: string[];
  /** CloakHQ takes the connection and never answers. */
  hang?: boolean;
}

export const releases = (): Releases => ({
  asked: [],
  latest: undefined,
  manifests: new Map(),
});

/** Publish `version` with a manifest naming `sum`, signed by the tests' key unless `byOther`. */
export const publish = (
  r: Releases,
  version: string,
  sum: string,
  byOther = false
) => {
  const manifest = sums(version, sum);
  r.manifests.set(version, { manifest, signature: signed(manifest, byOther) });
};

export const cloakhqOver = (r: Releases, pinned = "") =>
  Layer.succeed(CloakHQ)(
    CloakHQ.of({
      latest: (tag) =>
        Effect.suspend(() => {
          r.asked.push(`latest:${tag}`);
          if (r.hang === true) {
            return Effect.never;
          }
          return r.latest === undefined
            ? Effect.fail(
                new CloakHQUnreachable({ status: 503, step: "latest" })
              )
            : Effect.succeed(r.latest);
        }),
      manifest: (version) =>
        Effect.suspend(() => {
          r.asked.push(`manifest:${version}`);
          const found = r.manifests.get(version);
          return found === undefined
            ? Effect.fail(
                new CloakHQUnreachable({ status: 404, step: "manifest" })
              )
            : Effect.succeed(found);
        }),
      origin: ORIGIN,
      pinned,
      signingKey: SIGNING_KEY,
    })
  );

export interface Run {
  readonly releases: Releases;
  readonly state?: MemoryState;
  readonly caller?: string;
  /** The secret's value, the secrets worker's refusal code, or no answer at all. */
  readonly key?:
    | { readonly value: string }
    | { readonly refused: string }
    | { readonly hangs: true };
  readonly settings?: Partial<Settings>;
  /** CLOAKBROWSER_VERSION, as the machine sets it. */
  readonly pinned?: string;
  /** The seed CLOAKBROWSER_SEED_FILE holds. */
  readonly machineSeed?: string;
  /** What the engine says of the caller's connection: that it is that worker, unless given. */
  readonly recognised?: Recognition;
  /** state::* fails. */
  readonly stateDown?: boolean;
  /** What the browser says of its provider's part in the latest launch; no answer unless given. */
  readonly launched?: () => {
    readonly build: string;
    readonly code?: string;
    readonly exit_code?: number;
    readonly state: string;
    readonly timestamp: number;
  };
  /** The browser's answer when it is asked to start anew. */
  readonly renews?: () => {
    readonly reason?: string;
    readonly renewed: boolean;
  };
  /** state::* never answers. */
  readonly stateHangs?: boolean;
  /** The notify worker: whether it hands on to a device and takes a notice, and what it was given. */
  readonly notify?: {
    device: boolean;
    down: boolean;
    readonly sent: unknown[];
    readonly withdrawn: unknown[];
  };
}

const defaults: Settings = {
  check_every_minutes: 60,
  fingerprint_platform: "windows",
  license_key: "secret://CLOAKBROWSER_LICENSE_KEY",
};

/** `effect` on a test worker named cloakbrowser serving all its functions. */
export const run = async <A, E>(
  options: Run,
  effect: Effect.Effect<A, E, IIIWorker>
) => {
  const events: WideEvent[] = [];
  const resolved: string[] = [];
  const key = options.key ?? { value: KEY };
  const worker = Layer.mergeAll(
    serve(launchLive, statusLive, versionLive),
    look.layer,
    started.layer
  ).pipe(
    Layer.provide(
      Layer.mergeAll(
        settings.of({ ...defaults, ...options.settings }),
        cloakhqOver(options.releases, options.pinned),
        keyValueStore({ scope: "cloakbrowser" }),
        lastPlatformLayer,
        browserLayer,
        Layer.succeed(MachineSeed, Option.fromUndefinedOr(options.machineSeed)),
        recentLayer
      )
    ),
    Layer.provideMerge(TestClock.layer()),
    Layer.provideMerge(
      testLayer({
        caller: {
          recognised: options.recognised ?? "recognised",
          worker: options.caller ?? "browser",
        },
        intercept: ({ functionId, payload }, proceed) => {
          if (options.stateHangs === true && functionId.startsWith("state::")) {
            return Effect.never;
          }
          if (options.stateDown === true && functionId.startsWith("state::")) {
            return Effect.fail(
              new CallFailed({ code: "TIMEOUT", functionId, message: "x" })
            );
          }
          const { notify } = options;
          if (notify !== undefined && functionId.startsWith("notify::")) {
            if (functionId === "notify::status") {
              return Effect.succeed({ device: notify.device });
            }
            if (notify.down) {
              return Effect.fail(
                new CallFailed({ code: "TIMEOUT", functionId, message: "x" })
              );
            }
            const calls =
              functionId === "notify::send" ? notify.sent : notify.withdrawn;
            calls.push(payload);
            return Effect.succeed({});
          }
          if (functionId === "browser::chromium::renew" && options.renews) {
            return Effect.succeed(options.renews());
          }
          if (functionId === "browser::chromium::status") {
            return options.launched === undefined
              ? Effect.fail(
                  new CallFailed({ code: "TIMEOUT", functionId, message: "x" })
                )
              : Effect.succeed({ provider: options.launched() });
          }
          if (functionId !== "secrets::resolve") {
            return proceed;
          }
          resolved.push(JSON.stringify(payload));
          if ("hangs" in key) {
            return Effect.never;
          }
          return "refused" in key
            ? Effect.fail(
                new CallFailed({
                  code: key.refused,
                  functionId,
                  message: key.refused,
                })
              )
            : Effect.succeed({
                name: "CLOAKBROWSER_LICENSE_KEY",
                value: key.value,
              });
        },
        name: "cloakbrowser",
        onEvent: (event) => {
          events.push(event);
        },
        state: options.state ?? memoryState(),
      })
    )
  );
  const result = await Effect.runPromise(effect.pipe(Effect.provide(worker)));
  return { events, resolved, result };
};
