// The proxy calls behind applied shares (CLIProxyAPI v8.1, unpatched): the strategy, whether
// conversations stay on their account, and one account's weight. A failure names the step, never
// the proxy's own words.
import { Effect, Schema } from "effect";

import { readAccounts } from "./accounts.ts";
import type { RawEntry } from "./accounts.ts";
import { BalanceFailed } from "./balance-contract.ts";
import { UnexpectedAnswer } from "./failures.ts";
import type {
  InstanceUnreachable,
  ManagementClosed,
  ManagementRefused,
} from "./failures.ts";
import type { Connection } from "./management.ts";

type ManagementFailure =
  | InstanceUnreachable
  | ManagementClosed
  | ManagementRefused
  | UnexpectedAnswer;

/** The one strategy of the proxy that reads weights; under the others they do nothing. */
export const WEIGHTED = "weighted-round-robin";
const AFFINITY = "config/routing/session-affinity";

const Anything = Schema.Unknown;
const Strategy = Schema.Struct({ strategy: Schema.String });

/** A failed call as its kind and status: the proxy's own words can hold an account's file name. */
const failing =
  (connection: Connection, step: string) =>
  <A, R>(effect: Effect.Effect<A, ManagementFailure, R>) =>
    effect.pipe(
      Effect.mapError((failure) => {
        const details = {
          instance: connection.instance.name,
          reason: failure._tag,
          step,
        };
        return new BalanceFailed(
          "status" in failure ? { ...details, status: failure.status } : details
        );
      })
    );

export const readStrategy = (connection: Connection) =>
  connection.read("routing/strategy", Strategy).pipe(
    Effect.map(({ body }) => body.strategy),
    failing(connection, "read the routing strategy")
  );

export const writeStrategy = (connection: Connection, value: string) =>
  connection
    .write("PUT", "routing/strategy", Anything, { body: { value } })
    .pipe(failing(connection, "write the routing strategy"));

/** Whether conversations stay on their account; null when the proxy's file does not say. */
export const readAffinity = (connection: Connection) =>
  connection.read(AFFINITY, Schema.Boolean, {}, "v8").pipe(
    Effect.map(({ body }): boolean | null => body),
    Effect.catchIf(
      (failure) =>
        failure instanceof UnexpectedAnswer && failure.status === 404,
      () => Effect.succeed(null)
    ),
    failing(connection, "read whether conversations stay")
  );

export const writeAffinity = (connection: Connection, value: boolean | null) =>
  (value === null
    ? connection.write("DELETE", AFFINITY, Anything, { api: "v8" })
    : connection.write("PATCH", AFFINITY, Anything, { api: "v8", body: value })
  ).pipe(failing(connection, "write whether conversations stay"));

/** One account's weight; null takes it out. The proxy knows an account by its file name. */
export const writeWeight = (
  connection: Connection,
  entry: RawEntry,
  weight: number | null
) =>
  connection
    .write("PATCH", "auth-files/fields", Anything, {
      body: { name: entry.name ?? "", weight },
    })
    .pipe(failing(connection, "write a weight"));

export const listAccounts = (connection: Connection) =>
  readAccounts(connection).pipe(failing(connection, "read accounts"));
