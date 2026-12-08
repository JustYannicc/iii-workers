// The models an instance serves: each account's, from `GET /v0/management/auth-files/models`,
// merged by model id.
import { Effect, Schema } from "effect";

import type { RawEntry } from "./accounts.ts";
import { present } from "./fields.ts";
import type { Connection } from "./management.ts";

const AccountModels = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      display_name: Schema.optionalKey(Schema.String),
      id: Schema.String,
      owned_by: Schema.optionalKey(Schema.String),
    })
  ),
});

interface Seen {
  accounts: number;
  displayName: string | undefined;
  readonly kinds: Set<string>;
  ownedBy: string | undefined;
}

/** Every model of the accounts that have an id, with the vendors and number of accounts behind it. */
export const readModels = (
  connection: Connection,
  entries: readonly RawEntry[]
) =>
  Effect.gen(function* mergedModels() {
    const asked = entries.flatMap((entry) =>
      entry.id === undefined ? [] : [{ id: entry.id, kind: entry.provider }]
    );
    // At most 4 at a time: below the 5 refusals at which CLIProxyAPI bans an address, should the
    // key be revoked while they are on their way (see ManagementKeys).
    const perAccount = yield* Effect.forEach(
      asked,
      ({ id, kind }) =>
        connection
          .read("auth-files/models", AccountModels, { name: id })
          .pipe(Effect.map(({ body }) => ({ kind, models: body.models }))),
      { concurrency: 4 }
    );
    const byId = new Map<string, Seen>();
    for (const { kind, models } of perAccount) {
      for (const model of models) {
        const seen = byId.get(model.id) ?? {
          accounts: 0,
          displayName: undefined,
          kinds: new Set<string>(),
          ownedBy: undefined,
        };
        seen.accounts += 1;
        seen.kinds.add(kind);
        seen.displayName ??= model.display_name;
        seen.ownedBy ??= model.owned_by;
        byId.set(model.id, seen);
      }
    }
    return [...byId.entries()]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([id, seen]) => ({
        accounts: seen.accounts,
        id,
        kinds: [...seen.kinds].toSorted(),
        ...present({ displayName: seen.displayName, ownedBy: seen.ownedBy }),
      }));
  });
