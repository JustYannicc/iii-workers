// A service a worker describes for connect says what it publishes of its limits (`api.limits`), so
// the Connections page can show what is left, or say that the service never tells. A service nobody
// could find out about waits in scripts/service-limits-pending.json with why, a list that only
// shrinks: "publishes none" is said only of a service whose own pages were read.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import type { Service } from "../workers/connect/src/contracts.ts";

const root = path.join(import.meta.dirname, "..");
export const LIMITS_PENDING_FILE = "scripts/service-limits-pending.json";

const decodePending = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Record(
      Schema.String,
      Schema.Record(Schema.String, Schema.NonEmptyString)
    )
  )
);

/** The services of a worker nobody could find out about, each with why. */
export const pendingLimitsOf = (
  folder: string
): Readonly<Record<string, string>> => {
  const file = path.join(root, LIMITS_PENDING_FILE);
  const all = existsSync(file)
    ? decodePending(readFileSync(file, "utf-8"))
    : {};
  return all[folder] ?? {};
};

/** Not declared, or declared so that the page could never say anything of it. */
const saysNothing = (limits: Service["api"]["limits"]): boolean =>
  limits === undefined ||
  (limits !== "none" &&
    limits.headers?.length === 0 &&
    limits.answers === undefined &&
    limits.published === undefined);

/** Why a worker's services break the rule, given those the list lets wait. */
export const serviceLimitProblems = (
  services: readonly Service[],
  waiting: Readonly<Record<string, string>>
): string[] => {
  const silent = services.flatMap(({ api, connecting, id }) =>
    saysNothing(api.limits) && connecting?.not_yet === undefined ? [id] : []
  );
  return [
    ...silent.flatMap((id) =>
      Object.hasOwn(waiting, id)
        ? []
        : [
            `the service ${id} does not say what it publishes of its limits, so the Connections page cannot either. Fix: api.limits in its description, from the vendor's own page: its headers or the figures of an answer (workers/gitlab/src/service.ts, workers/firecrawl/src/service.ts), {} for the usual x-ratelimit-* or ratelimit-* headers, { headers: [], published: "allows 100 requests a minute" } when no answer says what is left, or "none"`,
          ]
    ),
    ...Object.keys(waiting).flatMap((id) =>
      silent.includes(id)
        ? []
        : [
            `the service ${id} says its limits now, or is gone. Fix: take it off ${LIMITS_PENDING_FILE}`,
          ]
    ),
  ];
};
