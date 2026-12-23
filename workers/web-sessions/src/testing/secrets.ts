// iii's secrets worker in memory, for tests: what a test layer's `intercept` answers for the
// functions web-sessions calls on it, with the codes the real one answers (SECRET_NOT_FOUND,
// SECRET_FORBIDDEN). It answers web-sessions as a strict one answers a worker that is not
// among its managers: `secrets::set` is refused; a worker writes by compare-and-set, makes a
// secret only for itself, and deletes only one it alone reads.
import { Effect } from "effect";
import { CallFailed } from "iii-effect/contract";

const field = (payload: unknown, key: string): unknown =>
  typeof payload === "object" && payload !== null
    ? Reflect.get(payload, key)
    : undefined;

/** The worker whose calls it answers. */
const CALLER = "web-sessions";

const ALONE = JSON.stringify([CALLER]);

/** An `intercept` that answers `secrets::*` from `vault` and lets every other call through. */
export const fakeSecrets =
  (vault: Map<string, string>) =>
  (
    request: { readonly functionId: string; readonly payload: unknown },
    proceed: Effect.Effect<unknown, CallFailed>
  ): Effect.Effect<unknown, CallFailed> => {
    const { functionId, payload } = request;
    const forbidden = (message: string) =>
      Effect.fail(
        new CallFailed({ code: "SECRET_FORBIDDEN", functionId, message })
      );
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
        // The real one's limit and words (secrets, src/store.rs).
        if (Buffer.byteLength(String(field(payload, "value"))) > 65_536) {
          return Effect.fail(
            new CallFailed({
              code: "INVALID_REQUEST",
              functionId,
              message: "value must be at most 65536 bytes",
            })
          );
        }
        const expected = field(payload, "expected") ?? null;
        const current = vault.get(name) ?? null;
        if (
          current === null &&
          JSON.stringify(field(payload, "consumers")) !== ALONE
        ) {
          return forbidden(
            "a worker creates a secret with itself as its only consumer; a manager shares it with others"
          );
        }
        if (current !== expected) {
          return Effect.succeed({ swapped: false });
        }
        vault.set(name, String(field(payload, "value")));
        return Effect.succeed({ swapped: true });
      }
      case "secrets::set": {
        return forbidden(
          `worker \`${CALLER}\` may not set a secret: only the secrets configuration's managers may; a worker writes its own secrets with secrets::compare-and-set`
        );
      }
      case "secrets::delete": {
        const name = String(field(payload, "name"));
        // Connect reads the ones it keeps too, so they are not this worker's to delete.
        if (!vault.has(name) || name.startsWith("connect.")) {
          return forbidden(
            `worker \`${CALLER}\` may not delete a secret it is not the only consumer of`
          );
        }
        return Effect.succeed({ deleted: vault.delete(name) });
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
