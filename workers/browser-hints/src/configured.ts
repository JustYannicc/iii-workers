import { Effect, Schema } from "effect";
import { call } from "iii-effect";

import { accounts as listed, ordinaryOf, works } from "./accounts.ts";
import type { Mapping } from "./settings.ts";

// Connect reports whether a declared worker runs, never its name. The
// operator supplies the association, and only for a same-named service.
export const declared = Schema.Struct({
  held: Schema.optionalKey(Schema.Boolean),
  kind: Schema.String,
  one_copy: Schema.optionalKey(Schema.Boolean),
  owner: Schema.String,
  readers: Schema.String,
});

interface Row {
  readonly id: string;
  readonly accounts: readonly string[];
  readonly declared?: typeof declared.Type;
  readonly owner?: string;
}

const active = (service: string, accounts: readonly string[]) =>
  call(listed, { service }).pipe(
    Effect.map((result) =>
      ordinaryOf(result).some(
        (row) =>
          row.service === service &&
          row.default &&
          row.delivers === true &&
          row.delivery_pending !== true &&
          row.site === undefined &&
          works(row, service) &&
          accounts.includes(row.account)
      )
    ),
    Effect.timeout("2 seconds"),
    // Swallowed on purpose: a missing confirmation disables only this mapping.
    Effect.orElseSucceed(() => false)
  );

export const confirmedSites = (
  sites: readonly Mapping[],
  services: readonly Row[]
) => {
  const workers = new Set(sites.map(({ worker }) => worker));
  const eligible = services.filter(
    ({ id, owner, accounts, declared: entry }) =>
      workers.has(id) &&
      owner === undefined &&
      accounts.length > 0 &&
      entry?.owner === "running" &&
      entry.kind === "key" &&
      entry.readers === "owner" &&
      entry.one_copy === true &&
      entry.held !== true
  );
  return Effect.forEach(
    eligible,
    (service) =>
      active(service.id, service.accounts).pipe(
        Effect.map((ok) => (ok ? service.id : undefined))
      ),
    { concurrency: 4 }
  ).pipe(
    Effect.map((ready) => sites.filter(({ worker }) => ready.includes(worker))),
    Effect.timeout("3 seconds"),
    // Swallowed on purpose: never let a slow optional source clear registered sites.
    Effect.orElseSucceed(() => [])
  );
};
