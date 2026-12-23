// A service a worker describes for connect says what proves that an account of it works: a request
// that says who is signed in (`identity.path` or `identity.url`), or a small read of its own API
// (`api.check`). The Connections page shows an account as connected only after such a call went
// through, so a service with neither would never show as connected. One key or sign-in serves a
// whole suite, so one of its services is enough. Sites signed in through web-sessions, MCP servers
// and keys their own worker checks are proved by that worker. A service that cannot have one waits
// in scripts/service-checks-pending.json with why, a list that only shrinks.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import type { Service } from "../workers/connect/src/contracts.ts";
import { canProve } from "../workers/connect/src/proof.ts";

const root = path.join(import.meta.dirname, "..");
export const CHECKS_PENDING_FILE = "scripts/service-checks-pending.json";

const decodePending = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.Record(Schema.String, Schema.NonEmptyString)
    )
  )
);

/** The services waiting for a check, by worker, each with why. */
export const readPendingChecks = (): Readonly<
  Record<string, Readonly<Record<string, string>>>
> => {
  const file = path.join(root, CHECKS_PENDING_FILE);
  return existsSync(file) ? decodePending(readFileSync(file, "utf-8")) : {};
};

/** Whether another worker says whether an account of this service works. */
const provedElsewhere = ({ auth }: Service) =>
  auth.type === "web_session" ||
  auth.type === "mcp" ||
  auth.type === "mcp_client" ||
  (auth.type === "api_key" && auth.checked_by === "worker");

const suiteOf = (service: Service) => service.suite?.id ?? service.id;

/** The services of a worker nothing can prove an account of. */
export const unprovable = (services: readonly Service[]): readonly string[] => {
  const proved = new Set(
    services.flatMap((service) => (canProve(service) ? [suiteOf(service)] : []))
  );
  return services.flatMap((service) =>
    proved.has(suiteOf(service)) ||
    provedElsewhere(service) ||
    service.connecting?.not_yet !== undefined
      ? []
      : [service.id]
  );
};

/** Why a worker's services break the rule, given those the list lets wait. */
export const serviceCheckProblems = (
  services: readonly Service[],
  waiting: Readonly<Record<string, string>>
): string[] => {
  const missing = unprovable(services);
  return [
    ...missing.flatMap((id) =>
      Object.hasOwn(waiting, id)
        ? []
        : [
            `nothing shows that an account of the service ${id} works, so the Connections page can never show it as connected. Fix: api.check in its description, a small read that needs the credential and changes nothing (check: { path: "/v1/me", query: { limit: "1" } }); workers/firecrawl/src/service.ts has one, and workers/exa/src/service.ts one for an API whose complete requests all cost money; say costs when there is no free call at all`,
          ]
    ),
    ...Object.keys(waiting).flatMap((id) =>
      missing.includes(id)
        ? []
        : [
            `the service ${id} has a check now, or is gone. Fix: take it off ${CHECKS_PENDING_FILE}`,
          ]
    ),
  ];
};
