// Every row of the Connections page wears its vendor's logo: a mark service-logos ships, or the
// vendor's site icon, which connect fetches from a page somebody named. `pnpm check:worker` holds
// the rows this repository makes: each service a worker describes for connect, each network whose
// steps sign it in, and each worker that needs a connection. The services a deployment declares
// itself (MCP servers, stock workers) are held by running this on its file:
//   node scripts/connection-logos.ts <the CONNECT_DESCRIPTIONS_FILE>
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Predicate, Schema } from "effect";

import { logoOf, serviceOf } from "../packages/service-logos/src/index.ts";
import { address } from "../workers/connect/src/site-icons.ts";
import { tsFiles } from "./contract-imports.ts";
import { isRecord } from "./worker-shape.ts";

/** What the rule reads of a service: its id, and the page its description names. */
export interface Described {
  readonly id: string;
  readonly vendor_site?: string | undefined;
}

const FIX =
  "Fix: in packages/service-logos/src/services.ts, an entry with the icon svgl, Simple Icons or gilbarbara/logos has (its README, Adding a service), or with site, the vendor's public https page connect fetches the icon from; or vendor_site in the service's description";

/** Whether a row of this id has a logo: a bundled mark, or a page to fetch the site icon from. */
export const hasLogo = ({ id, vendor_site }: Described): boolean =>
  logoOf(id).kind === "icon" ||
  address(vendor_site) !== undefined ||
  address(serviceOf(id)?.site) !== undefined;

/** Why rows of these ids would show no logo, each said as `what`. */
export const logoProblems = (
  what: string,
  rows: readonly Described[]
): string[] =>
  rows.flatMap((row) =>
    hasLogo(row) ? [] : [`${what} ${row.id} has no logo on Connections. ${FIX}`]
  );

const isDescription = (value: unknown): value is Described =>
  isRecord(value) &&
  typeof value.id === "string" &&
  "auth" in value &&
  "name" in value;

const isNetwork = (value: unknown): value is { readonly network: string } =>
  isRecord(value) && typeof value.network === "string";

/** What a file exports; nothing for one that starts a worker, which importing would connect. */
const exportsOf = async (file: string): Promise<unknown[]> => {
  if (/\brunMain\(/u.test(readFileSync(file, "utf-8"))) {
    return [];
  }
  const loaded: unknown = await import(pathToFileURL(file).href);
  return isRecord(loaded) ? Object.values(loaded) : [];
};

/** The descriptions a worker exports and registers by hand, without connect's service kit. */
export const byHandOf = async (dir: string): Promise<Described[]> => {
  const files = tsFiles(path.join(dir, "src")).filter((file) =>
    readFileSync(file, "utf-8").includes("registerService")
  );
  const found = await Promise.all(files.map(exportsOf));
  return found.flat().filter(isDescription);
};

/** The networks a worker signs in by its own steps (src/networks/), by the id of each one's row. */
export const networksOf = async (
  dir: string,
  worker: string
): Promise<Described[]> => {
  const folder = path.join(dir, "src/networks");
  const found = existsSync(folder)
    ? await Promise.all(tsFiles(folder).map(exportsOf))
    : [];
  return found
    .flat()
    .filter(isNetwork)
    .map(({ network }) => ({ id: `${worker}-${network}` }));
};

const needsNothing = Schema.is(Schema.Struct({ needs: Schema.Tuple([]) }));

/** Why a worker's rows on Connections would show no logo. */
export const connectionLogoProblems = ({
  connections,
  name,
  networks,
  services,
}: {
  /** package.json's `connections`: a worker that needs nothing has no row of its own. */
  readonly connections: unknown;
  readonly name: string;
  readonly networks: readonly Described[];
  readonly services: readonly Described[];
}): string[] => [
  ...logoProblems("the service", services),
  ...logoProblems("the network", networks),
  // The worker's own row, for as long as connect does not know its service.
  ...(needsNothing(connections) || services.some(({ id }) => id === name)
    ? []
    : logoProblems("the worker", [{ id: name }])),
];

const Declarations = Schema.fromJsonString(
  Schema.Struct({
    services: Schema.Array(
      Schema.Struct({
        description: Schema.Struct({
          id: Schema.String,
          vendor_site: Schema.optionalKey(Schema.String),
        }),
        logo: Schema.optionalKey(Schema.Unknown),
      })
    ),
  })
);

/** Why the services a deployment declares would show no logo. */
export const declaredLogoProblems = (file: string): string[] =>
  Schema.decodeUnknownSync(Declarations)(file).services.flatMap(
    ({ description, logo }) =>
      Predicate.isString(logo) && hasLogo({ id: logo })
        ? []
        : logoProblems("the declared service", [description])
  );

const file = process.argv.at(2);
if (import.meta.main && file !== undefined) {
  const problems = declaredLogoProblems(readFileSync(file, "utf-8"));
  for (const problem of problems) {
    process.stderr.write(`${problem}\n`);
  }
  process.exitCode = problems.length > 0 ? 1 : 0;
}
