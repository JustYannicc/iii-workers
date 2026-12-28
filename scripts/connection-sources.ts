// A service's description says where a person gets everything its sign-in asks for, or that it
// cannot be connected yet: a key's page (`connecting.key_from`), an OAuth app's registration
// (`app_from`), an address (`site_from`), each plain field without a default (`fields_from`), or
// `connecting.not_yet` with what it waits for. A row of the Connections page then never shows a
// form a person cannot fill. And it says what each input its requests may carry is for, and what a
// request that carries it does, since that is all the page can tell the person. The services from before the rule wait in
// scripts/connection-sources-pending.json, which only shrinks: a service comes off it when it says.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { Schema } from "effect";

import type { Service } from "../workers/connect/src/contracts.ts";
import { ownReadProblems } from "./connections-needs.ts";
import { tsFiles } from "./contract-imports.ts";
import { isRecord } from "./worker-shape.ts";

const root = path.join(import.meta.dirname, "..");

const decodePending = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.Array(Schema.String))
  )
);
export const PENDING_FILE = "scripts/connection-sources-pending.json";

/** What a service's sign-in asks for that its description does not say where to get. */
export const missingSources = (service: Service): string[] => {
  const connecting = service.connecting ?? {};
  if (connecting.not_yet !== undefined) {
    return [];
  }
  const { auth } = service;
  const missing: string[] = [];
  if (auth.type === "api_key") {
    if (connecting.key_from === undefined) {
      missing.push("key_from");
    }
    for (const field of auth.fields ?? []) {
      if (
        field.default === undefined &&
        connecting.fields_from?.[field.name] === undefined
      ) {
        missing.push(`fields_from.${field.name}`);
      }
    }
  }
  if (
    auth.type === "oauth2" &&
    auth.client.type === "operator" &&
    connecting.app_from === undefined
  ) {
    missing.push("app_from");
  }
  if (service.site !== undefined && connecting.site_from === undefined) {
    missing.push("site_from");
  }
  return missing;
};

/** What the page would have to say of a service's inputs that their description leaves out. */
export const unsaidInputs = ({ api }: Service): string[] =>
  (api.inputs ?? []).flatMap(({ fills, name, purpose }) => [
    ...(purpose === undefined ? [`${name}'s purpose`] : []),
    ...(fills.some(({ doing }) => doing === undefined)
      ? [`${name}'s doing on each of fills`]
      : []),
  ]);

const isService = (value: unknown): value is { readonly service: Service } =>
  isRecord(value) &&
  isRecord(value.service) &&
  "id" in value.service &&
  "auth" in value.service;

/** The service descriptions one module of the worker's source exports. */
const servicesIn = async (file: string): Promise<Service[]> => {
  const loaded: unknown = await import(pathToFileURL(file).href);
  return isRecord(loaded)
    ? Object.values(loaded).flatMap((value) =>
        isService(value) ? [value.service] : []
      )
    : [];
};

/** The service descriptions a worker exports from its source (`defineService(…)` kits). */
export const servicesOf = async (dir: string): Promise<Service[]> => {
  const files = tsFiles(path.join(dir, "src")).filter((file) =>
    readFileSync(file, "utf-8").includes("defineService(")
  );
  const perFile = await Promise.all(files.map(servicesIn));
  const found = new Map<string, Service>();
  for (const service of perFile.flat()) {
    if (!found.has(service.id)) {
      found.set(service.id, service);
    }
  }
  return [...found.values()];
};

/** Why connect cannot ask whether what works without an account does (`connecting.without.read`). */
export const withoutReadProblems = (
  services: readonly Service[],
  worker: Parameters<typeof ownReadProblems>[2]
): string[] =>
  services.flatMap(({ connecting, id }) =>
    connecting?.without === undefined
      ? []
      : ownReadProblems(
          `the service ${id}'s connecting.without.read`,
          connecting.without.read,
          worker
        )
  );

/** The services waiting for their sources, by worker. */
export const readPendingSources = (): Readonly<
  Record<string, readonly string[]>
> => {
  const file = path.join(root, PENDING_FILE);
  return existsSync(file) ? decodePending(readFileSync(file, "utf-8")) : {};
};

/** Why a worker's services break the rule, given the services the list lets wait. */
export const connectionSourceProblems = (
  services: readonly Service[],
  waiting: readonly string[]
): string[] => {
  const problems: string[] = [];
  for (const service of services) {
    const missing = missingSources(service);
    const listed = waiting.includes(service.id);
    const unsaid = unsaidInputs(service);
    if (unsaid.length > 0) {
      problems.push(
        `the service ${service.id} does not say what an input is for or what asks for it (${unsaid.join(", ")}). Fix: purpose on the input, one sentence saying who needs it, and doing on each of its fills, the words after "tried to", as workers/google-admin/src/service.ts has them`
      );
    }
    if (missing.length > 0 && !listed) {
      problems.push(
        `the service ${service.id} asks for what its description does not say where to get (${missing.join(", ")}). Fix: connecting.${missing[0]} with the https page and what to do there, or connecting.not_yet saying what it waits for`
      );
    }
    if (missing.length === 0 && listed) {
      problems.push(
        `the service ${service.id} says where everything comes from now. Fix: take it off ${PENDING_FILE}`
      );
    }
  }
  const known = new Set(services.map(({ id }) => id));
  for (const id of waiting) {
    if (!known.has(id)) {
      problems.push(
        `${PENDING_FILE} lists ${id}, which the worker no longer describes. Fix: take it off`
      );
    }
  }
  return problems;
};
