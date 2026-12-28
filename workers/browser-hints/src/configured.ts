import { Schema } from "effect";

import type { Account } from "./accounts.ts";
import type { Mapping } from "./settings.ts";

// Connect reports whether a declared worker runs, never its name. The
// operator supplies the association, and only for a same-named service.
export const declared = Schema.Struct({
  held: Schema.optionalKey(Schema.Boolean),
  kept_for: Schema.optionalKey(Schema.String),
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

/**
 * The sites whose worker runs and was given the sign-in of a default account that works. That comes
 * from Connect's records, so no secret is read to find out; the copy itself may be gone since.
 */
export const confirmedSites = (
  sites: readonly Mapping[],
  services: readonly Row[],
  known: readonly Account[]
) => {
  const ready = new Set(
    services.flatMap(({ id, owner, accounts, declared: entry }) =>
      owner === undefined &&
      entry?.owner === "running" &&
      entry.kind === "key" &&
      entry.readers === "owner" &&
      entry.one_copy === true &&
      entry.held !== true &&
      known.some(
        (row) =>
          row.service === id &&
          row.default &&
          row.site === undefined &&
          row.account === entry.kept_for &&
          accounts.includes(row.account)
      )
        ? [id]
        : []
    )
  );
  return sites.filter(({ worker }) => ready.has(worker));
};
