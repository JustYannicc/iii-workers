// Who may be handed the key: the browser worker alone. The engine's name for the caller must be the
// browser's (`browser`, or CLOAKBROWSER_BROWSER_WORKER for a deployment that runs it under another
// name), and the connection the engine stamped into the payload (`_caller_worker_id`, which a
// caller cannot set) must be that worker in this worker's namespace, by `engine::workers::list`, as
// onepassword checks the secrets worker. When the engine cannot be asked, the key is not handed out.
import { Config, Context, Effect, Layer, Schema } from "effect";
import { call, callerIs, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";

/** The engine's namespace for a worker that declares none. */
const DEFAULT_NAMESPACE = "default";

const workersList = defineFunction({
  description: "The workers connected to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    workers: Schema.Array(
      Schema.Struct({
        id: Schema.optionalKey(Schema.NullOr(Schema.String)),
        name: Schema.optionalKey(Schema.NullOr(Schema.String)),
        namespace: Schema.optionalKey(Schema.NullOr(Schema.String)),
      })
    ),
  }),
});

export interface BrowserCheck {
  /** The browser worker's name, as the engine knows it. */
  readonly name: string;
  /**
   * Whether this invocation's caller is that worker, connected as `callerId`, in this namespace:
   * `browser`, `other`, or `unknown` when the engine could not be asked (the key is not handed out
   * then either).
   */
  readonly isBrowser: (
    callerId: string | undefined
  ) => Effect.Effect<"browser" | "other" | "unknown", never, IIIWorker>;
}

export class Browser extends Context.Service<Browser, BrowserCheck>()(
  "cloakbrowser/Browser"
) {}

const fromEnv = (name: string, fallback: string) =>
  Config.String(name).pipe(
    Config.withDefault(""),
    Effect.map((value) => value.trim() || fallback),
    Effect.orElseSucceed(() => fallback)
  );

export const browserLayer = Layer.effect(
  Browser,
  Effect.gen(function* browser() {
    const name = yield* fromEnv("CLOAKBROWSER_BROWSER_WORKER", "browser");
    // `III_NAMESPACE` places this worker, as the SDK reads it.
    const own = yield* fromEnv("III_NAMESPACE", DEFAULT_NAMESPACE);
    return Browser.of({
      isBrowser: (callerId) =>
        Effect.gen(function* check() {
          const id = callerId?.trim() ?? "";
          if (id === "" || !(yield* callerIs((worker) => worker === name))) {
            return "other" as const;
          }
          const listed = yield* Effect.result(
            call(workersList, {}, { timeout: "2 seconds" }).pipe(
              Effect.timeout("2 seconds")
            )
          );
          if (listed._tag === "Failure") {
            return "unknown" as const;
          }
          const connected = listed.success.workers.find(
            (worker) => worker.id === id
          );
          return connected?.name?.trim() === name &&
            (connected.namespace ?? own) === own
            ? ("browser" as const)
            : ("other" as const);
        }),
      name,
    });
  })
);
