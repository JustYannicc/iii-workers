import { authGetToken } from "connect/contracts";
// Where Home Assistant is and its token come from Connect, and from nowhere else. The worker
// registers Home Assistant as a key service with a site that its own worker reads
// (`read_by: "owner"`, src/service.ts): a person links the address and a long-lived token on
// Connect's Accounts page, and at each connection the worker asks `auth::get_token`, which answers
// only the service's owner, by the engine's name for the caller, with the account's origin and key.
// Neither is kept past the connection, written to a setting, logged or returned to a caller.
import { Context, Effect, Layer, Redacted } from "effect";
import type { Scope } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { Unavailable } from "smart-home/errors";

import { NeedsAccount } from "./needs-account.ts";
import { Transport } from "./wire.ts";
import type { Endpoint, Opened } from "./wire.ts";

export { NeedsAccount } from "./needs-account.ts";

/** The code every call fails with while Connect has no account this worker may read. */
export const NEEDS_ACCOUNT = "needs_connect_account";

/** The service this worker registers with Connect, and asks auth::get_token for. */
export const PROVIDER = "home-assistant";

export class Connector extends Context.Service<
  Connector,
  {
    /** Where Home Assistant is and its token, as Connect answers them now. */
    readonly account: Effect.Effect<Endpoint, Unavailable | NeedsAccount>;
    /** An opened, signed-in connection there, waiting up to `timeout` seconds for it. */
    readonly open: (
      endpoint: Endpoint,
      timeout: number,
      onUnreadableMessage: () => void
    ) => Effect.Effect<Opened, Unavailable, Scope.Scope>;
  }
>()("home-assistant/Connector") {}

/**
 * The account's address and token as Connect answers them to this worker: none until a person
 * links a Home Assistant account and whoever runs the engine lets this worker read it.
 */
const accountEndpoint = call(authGetToken, { provider: PROVIDER }).pipe(
  Effect.mapError(
    (failure) =>
      new Unavailable({
        reason: `Connect did not answer for the Home Assistant account: ${failure._tag}`,
      })
  ),
  Effect.flatMap((answer) =>
    answer?.type === "api_key" &&
    answer.api_key !== undefined &&
    answer.origin !== undefined
      ? Effect.succeed<Endpoint>({
          token: Redacted.make(answer.api_key),
          url: Redacted.make(answer.origin),
        })
      : Effect.fail(
          new NeedsAccount({
            reason:
              "Connect has no Home Assistant account this worker may read: link one on Connect's Accounts page (its address and a long-lived token), with home-assistant in CONNECT_OWNER_READS",
          })
        )
  )
);

/**
 * The connector the worker runs with: it reads the account from Connect at every connection, so a
 * token changed or an account linked later is used at the next one.
 */
export const connectAccount: Layer.Layer<
  Connector,
  never,
  Transport | IIIWorker
> = Layer.effect(
  Connector,
  Effect.gen(function* fromConnect() {
    const transport = yield* Transport;
    const worker = yield* Effect.context<IIIWorker>();
    return {
      account: accountEndpoint.pipe(Effect.provide(worker)),
      open: transport.open,
    };
  })
);

/**
 * A connector that opens the transport at an endpoint it was handed, for the tests against a fake
 * Home Assistant.
 */
export const connectorAt = (
  endpoint: Endpoint
): Layer.Layer<Connector, never, Transport> =>
  Layer.effect(
    Connector,
    Effect.gen(function* at() {
      const transport = yield* Transport;
      return {
        account: Effect.succeed(endpoint),
        open: transport.open,
      };
    })
  );
