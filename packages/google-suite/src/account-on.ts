// Which account a call acts as when it goes to two Google services, one after the other: always by
// name, since each service has a default account of its own, and only once the first service is on
// for it. Otherwise the second would make something the first cannot open.
import type { ServiceCall } from "connect/service";
import { Effect } from "effect";

/** What `defineService` answers, as far as this needs it. */
interface Kit<Row, E, R, E2, R2> {
  readonly find: (account?: string) => Effect.Effect<Row, E, R>;
  readonly send: (request: ServiceCall) => Effect.Effect<unknown, E2, R2>;
  readonly service: { readonly id: string };
}

/**
 * The name of the account given, or of the service's default. When the service is not on for it,
 * `read` is asked of the service: connect refuses that before it reaches Google, with the link that
 * turns the service on, which an account's own link does not do.
 */
export const accountOn = <
  Row extends {
    readonly account: string;
    readonly services?: readonly string[];
  },
  E,
  R,
  E2,
  R2,
>(
  { find, send, service }: Kit<Row, E, R, E2, R2>,
  account: string | undefined,
  read: string
) =>
  find(account).pipe(
    Effect.tap((row) =>
      row.services?.includes(service.id) === true
        ? Effect.void
        : send({ account: row.account, method: "GET", path: read })
    ),
    Effect.map((row) => row.account)
  );
