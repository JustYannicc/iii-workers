// iii's secrets worker in memory, for tests: what a test layer's `intercept` answers for the
// functions web-sessions calls on it, with the codes the real one answers (SECRET_NOT_FOUND).
import { Effect } from "effect";
import { CallFailed } from "iii-effect/contract";

const field = (payload: unknown, key: string): unknown =>
  typeof payload === "object" && payload !== null
    ? Reflect.get(payload, key)
    : undefined;

/** An `intercept` that answers `secrets::*` from `vault` and lets every other call through. */
export const fakeSecrets =
  (vault: Map<string, string>) =>
  (
    request: { readonly functionId: string; readonly payload: unknown },
    proceed: Effect.Effect<unknown, CallFailed>
  ): Effect.Effect<unknown, CallFailed> => {
    const { functionId, payload } = request;
    switch (functionId) {
      case "secrets::resolve": {
        const name = String(field(payload, "ref")).replace(
          /^secret:\/\//iu,
          ""
        );
        const value = vault.get(name);
        return value === undefined
          ? Effect.fail(
              new CallFailed({
                code: "SECRET_NOT_FOUND",
                functionId,
                message: "no such secret",
              })
            )
          : Effect.succeed({ name, value });
      }
      case "secrets::compare-and-set": {
        const name = String(field(payload, "name"));
        const expected = field(payload, "expected") ?? null;
        const current = vault.get(name) ?? null;
        if (current !== expected) {
          return Effect.succeed({ swapped: false });
        }
        vault.set(name, String(field(payload, "value")));
        return Effect.succeed({ swapped: true });
      }
      case "secrets::set": {
        vault.set(
          String(field(payload, "name")),
          String(field(payload, "value"))
        );
        return Effect.succeed({});
      }
      case "secrets::delete": {
        return Effect.succeed({
          deleted: vault.delete(String(field(payload, "name"))),
        });
      }
      case "secrets::list": {
        return Effect.succeed({
          secrets: [...vault.keys()].map((name) => ({
            consumers: [],
            name,
          })),
        });
      }
      default: {
        return proceed;
      }
    }
  };
