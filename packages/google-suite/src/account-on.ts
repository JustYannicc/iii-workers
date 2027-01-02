import { ServiceRefused } from "connect/service";
import type { ServiceCall } from "connect/service";
// Which account a call acts as when it goes to two Google services, one after the other: always by
// name, since each service has a default account of its own, and only once the first service is on
// for it. Otherwise the second would make something the first cannot open.
import { byRoute, onItsWay } from "connect/tools";
import { Effect } from "effect";

interface Account {
  readonly account: string;
  readonly agents_use?: "tools" | "unknown" | undefined;
  readonly services?: readonly string[];
}

interface Lookup<Row, E, R> {
  readonly find: (account?: string) => Effect.Effect<Row, E, R>;
  readonly service: { readonly id: string };
}

const refused = () =>
  Effect.fail(
    new ServiceRefused({
      reason: "This change is unavailable when agents use Google's tools.",
      service: "Google Drive",
      status: 403,
    })
  );

// Drive chooses again in its own worker. If the account switched meanwhile,
// stop the change instead of inviting the person to resume a write.
export const driveChangedRoute = {
  QuestionOpen: refused,
  ToolNotListed: refused,
  ToolRefused: refused,
};

/** Use the same account for the route check and the change, even if the default moves. */
export const driveChangeAccount = <
  Row extends Account,
  E extends { readonly _tag: string },
  R,
>(
  { find, service }: Lookup<Row, E, R>,
  account: string | undefined
) =>
  Effect.gen(function* choose() {
    const row = yield* Effect.cached(find(account));
    return yield* byRoute({ api: () => row, tools: refused }).pipe(
      onItsWay({ id: service.id, find: () => row }, account)
    );
  });

/** What `defineService` answers, as far as this needs it. */
interface Kit<Row, E, R, E2, R2> extends Lookup<Row, E, R> {
  readonly send: (request: ServiceCall) => Effect.Effect<unknown, E2, R2>;
}

/**
 * The name of the account given, or of the service's default. When the service is not on for it,
 * `read` is asked of the service: connect refuses that before it reaches Google, with the link that
 * turns the service on, which an account's own link does not do.
 */
export const accountOn = <
  Row extends Account,
  E extends { readonly _tag: string },
  R,
  E2,
  R2,
>(
  { find, send, service }: Kit<Row, E, R, E2, R2>,
  account: string | undefined,
  read: string
) =>
  driveChangeAccount({ find, service }, account).pipe(
    Effect.tap((row) =>
      row.services?.includes(service.id) === true
        ? Effect.void
        : send({ account: row.account, method: "GET", path: read })
    ),
    Effect.map((row) => row.account)
  );
