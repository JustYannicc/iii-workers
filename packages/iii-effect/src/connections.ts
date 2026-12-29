// What a worker needs to be connected, declared in its package.json (`connections.needs`) and served
// as `<worker>::connections`, read-only and internal, so the Connections overview on the engine can
// read it: an account through connect, a key of its own (by its secret:// setting, or an
// environment variable with why), a sign-in by hand through web-sessions, or nothing ([]).
import { Effect, Layer, Schema } from "effect";

import { connectionsContract, Connections } from "./connections-contract.ts";
import { implement, serve } from "./serve.ts";
import { IIIWorker } from "./service.ts";
import { entryId } from "./settings-entry.ts";

const decodeConnections = Schema.decodeUnknownEffect(Connections);

/** A key of the worker's own, as package.json gives it. */
interface KeyGiven {
  readonly key:
    | { readonly setting: string }
    | { readonly env: string; readonly why: string };
}

/** A worker's package.json `connections` as a JSON import types it: decoded at start. */
export interface ConnectionsGiven {
  readonly limits_page?: { readonly id: string; readonly label: string };
  readonly name?: string;
  readonly settings?: { readonly field?: string };
  readonly needs: readonly (string | KeyGiven)[];
  readonly works?: {
    readonly not_set: readonly string[];
    readonly read: string;
    readonly refused: readonly string[];
  };
}

/**
 * Serves `<worker>::connections` with the declaration given (the worker's package.json
 * `connections`), checked at start: a declaration that is not one stops the worker.
 */
export const servedConnections = (given: ConnectionsGiven) =>
  Layer.unwrap(
    Effect.gen(function* connectionsLayer() {
      const worker = yield* IIIWorker;
      const { settings, ...description } = yield* decodeConnections(given);
      const declared =
        settings === undefined
          ? description
          : {
              ...description,
              settings: {
                ...settings,
                configuration_id: yield* entryId(worker.name),
              },
            };
      return serve(
        implement(connectionsContract(worker.name), () =>
          Effect.succeed(declared)
        )
      );
    })
  );
