// Connect carries a service's requests for a worker. It cannot carry Home Assistant's WebSocket,
// which stays open as a socket, so no Home Assistant account can be connected. The worker reads
// no secret, takes no address from a setting and fails every call with `needs_connect_account`.
import { Context, Effect, Layer } from "effect";
import type { Scope } from "effect";
import type { Unavailable } from "home/errors";

import { NeedsAccount } from "./needs-account.ts";
import { Transport } from "./wire.ts";
import type { Endpoint, Opened } from "./wire.ts";

export { NeedsAccount } from "./needs-account.ts";

/** The code every call fails with while no Connect account can be had. */
export const NEEDS_ACCOUNT = "needs_connect_account";

export class Connector extends Context.Service<
  Connector,
  {
    /** An opened, signed-in connection, waiting up to `timeout` seconds for it. */
    readonly open: (
      timeout: number,
      onUnreadableMessage: () => void
    ) => Effect.Effect<Opened, Unavailable | NeedsAccount, Scope.Scope>;
  }
>()("home-assistant/Connector") {}

/** The connector the worker runs with: Connect cannot connect a Home Assistant account. */
export const connectAccount: Layer.Layer<Connector> = Layer.succeed(Connector)({
  open: () =>
    Effect.fail(
      new NeedsAccount({
        reason:
          "Connect cannot connect a Home Assistant account because its WebSocket stays open as a socket",
      })
    ),
});

/**
 * A connector that opens the transport at an endpoint it was handed: what a Connect account's
 * client does once it has the account, and what the tests run against a fake Home Assistant.
 */
export const connectorAt = (
  endpoint: Endpoint
): Layer.Layer<Connector, never, Transport> =>
  Layer.effect(
    Connector,
    Effect.gen(function* at() {
      const transport = yield* Transport;
      return {
        open: (timeout: number, onUnreadableMessage: () => void) =>
          transport.open(endpoint, timeout, onUnreadableMessage),
      };
    })
  );
