// Who may be handed the key: the browser worker alone, recognised by its connection as iii-effect
// does it. Its name is `browser`, or CLOAKBROWSER_BROWSER_WORKER for a deployment that runs it under
// another one. When the engine cannot say who is calling, the key is not handed out.
import { Config, Context, Effect, Layer } from "effect";
import { CurrentInvocation, knownCaller } from "iii-effect";

export interface BrowserCheck {
  /** The browser worker's name, as the engine knows it. */
  readonly name: string;
  /**
   * Whether this invocation's caller is that worker: `browser`, `other`, or `unknown` when the
   * engine could not be asked (the key is not handed out then either).
   */
  readonly isBrowser: Effect.Effect<"browser" | "other" | "unknown">;
}

export class Browser extends Context.Service<Browser, BrowserCheck>()(
  "cloakbrowser/Browser"
) {}

export const browserLayer = Layer.effect(
  Browser,
  Effect.gen(function* browser() {
    const name = yield* Config.String("CLOAKBROWSER_BROWSER_WORKER").pipe(
      Config.withDefault(""),
      Effect.map((value) => value.trim() || "browser"),
      Effect.orElseSucceed(() => "browser")
    );
    return Browser.of({
      isBrowser: Effect.gen(function* check() {
        const caller = yield* knownCaller;
        // Through an observer the engine names the host, not whoever placed the observer.
        const observer = (yield* CurrentInvocation)?.observer;
        if (caller.name !== name || observer !== undefined) {
          return "other" as const;
        }
        if (caller.recognition === "unanswered") {
          return "unknown" as const;
        }
        return caller.recognition === "recognised"
          ? ("browser" as const)
          : ("other" as const);
      }),
      name,
    });
  })
);
