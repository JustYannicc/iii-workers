// Which worker is calling, for the doors that put an account's credential to use: iii-effect's
// answer (settledCaller), which knows a caller by its connection, as connect says it.
import { Context, Effect, Layer } from "effect";
import { CONSOLE_PREFIX, settledCaller } from "iii-effect";

/**
 * Who calls: a worker of connect's namespace by its name; nobody, for a call from no connection,
 * from another namespace, from a tab of the console, or from one the engine names and does not have
 * as that worker; or unknown, when the engine did not say or has no name for the connection yet.
 */
export type Calling =
  | { readonly _tag: "worker"; readonly name: string }
  | { readonly _tag: "nobody" }
  | { readonly _tag: "unknown" };

export class CallingWorker extends Context.Service<
  CallingWorker,
  { readonly now: Effect.Effect<Calling> }
>()("connect/CallingWorker") {}

export const callingWorkerLayer = Layer.succeed(CallingWorker, {
  now: settledCaller.pipe(
    Effect.map(({ name, recognition }): Calling => {
      if (recognition === "unanswered") {
        return { _tag: "unknown" };
      }
      // A tab has a name of its own at every opening: nothing can be kept under it.
      return recognition === "recognised" &&
        name !== undefined &&
        !name.startsWith(CONSOLE_PREFIX)
        ? { _tag: "worker", name }
        : { _tag: "nobody" };
    })
  ),
});
