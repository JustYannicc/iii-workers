/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The input fields the functions share: the account, where a call points (organization, database,
// branch), paging and time ranges, and the failures every function has.
import { Schema } from "effect";
import { Id } from "signalbox-connect/service";

import { planetscale } from "./service.ts";

/** What any PlanetScale function can fail with. The first two say what a person has to do. */
export const { Failure, account } = planetscale;

export const optional = <S extends Schema.Top>(
  schema: S,
  description: string
) => Schema.optionalKey(schema.annotate({ description }));

export const organization = Id.annotate({
  description:
    "The organization's name, as planetscale::organizations::list gives it, such as acme.",
});
export const database = Id.annotate({
  description:
    "The database's name, as planetscale::databases::list gives it, such as app-db.",
});
export const branch = Id.annotate({
  description:
    "The branch's name, as planetscale::branches::list gives it, such as main.",
});

export const page = optional(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  "Which page to read, from 1; next_page of the previous page."
);
/** 1 to 100: how many results one answer holds. */
export const PerPage = Schema.Int.check(
  Schema.isBetween({ maximum: 100, minimum: 1 })
);
export const perPage = optional(
  PerPage,
  "Most results on one page, PlanetScale's default (25) unless given."
);
export const dir = optional(
  Schema.Literals(["asc", "desc"]),
  "Sort direction."
);

export const NextPage = Schema.NullOr(Schema.Int).annotate({
  description: "Pass as page to read the next page; null on the last page.",
});

export const InDatabase = { account, database, organization };
export const OnBranch = { ...InDatabase, branch };

const Period = Schema.Literals([
  "15m",
  "1h",
  "3h",
  "6h",
  "12h",
  "1d",
  "2d",
  "7d",
  "8d",
]);
const TabletType = Schema.Literals(["primary", "replica", "rdonly"]);

export const period = optional(
  Period,
  "How far back to look, 12h unless given or from and to are."
);
export const from = optional(Schema.String, "Start of the range, ISO 8601.");
export const to = optional(Schema.String, "End of the range, ISO 8601.");
export const tabletType = optional(
  TabletType,
  "Only this kind of tablet (Vitess)."
);
const MetricName = Schema.String.check(Schema.isPattern(/^[a-z0-9_]+$/u));
export const metricNames = (examples: string) =>
  optional(
    Schema.Array(MetricName).check(Schema.isMinLength(1)),
    `Metric names, such as ${examples}. PlanetScale's own default set unless given.`
  );
