// The rules a client record and a bearer are held to, and the name a signed-in client's
// connection carries. Pure: no engine, no clock.
import { createHash, timingSafeEqual } from "node:crypto";

import type { ClientLimit } from "connect/contracts";

import type { LimitKind } from "./contracts.ts";

/** A client's id, as connect makes them: lower case, digits and dashes. */
const CLIENT_ID = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const DIGEST = /^[0-9a-f]{64}$/u;
const FUNCTION_ID = /^[a-z0-9][a-z0-9_-]*(?:::[a-z0-9][a-z0-9_-]*)+$/u;
const MAX_FUNCTIONS = 256;
const MAX_FUNCTION_ID = 128;
/** `Bearer` and the key connect makes: 32 random bytes as 64 lowercase hex characters. */
const BEARER = /^Bearer (?<key>[0-9a-f]{64})$/u;

/** The generation's length in hex: enough to tell one key of a client from the next. */
const GENERATION_HEX = 12;

/** The name a client's connection has once it declares one: `rbac-proxy:c.<id>.<generation>::<it>`. */
const PINNED =
  /^rbac-proxy:c\.(?<id>[a-z0-9][a-z0-9-]{0,63})\.(?<generation>[0-9a-f]{12})::/u;

export type Limit = typeof ClientLimit.Type;

export interface Listed {
  readonly digest: string;
  readonly functions: readonly string[];
  readonly id: string;
  readonly limits?: readonly Limit[] | undefined;
}

/**
 * Why a record is refused. `limits_missing`: a function enforces limits and the record has none, or
 * none that name a repository where it needs one. `limits_ignored`: the record has limits and a
 * function does not enforce them.
 */
export type Refusal =
  | "malformed"
  | "duplicate"
  | "above_ceiling"
  | "limits_missing"
  | "limits_ignored";

export interface Client {
  readonly digest: Buffer;
  readonly functions: readonly string[];
  readonly generation: string;
  readonly id: string;
  readonly limits: readonly Limit[];
}

export interface Sorted {
  readonly admitted: readonly Client[];
  readonly refused: readonly {
    readonly client: string;
    readonly reason: Refusal;
  }[];
}

/** The account a limit is for, as one text: a record names each once. */
const accountOf = ({ account, host, service }: Limit) =>
  [service, host, account].join(" ");

const wellFormed = (record: Listed) =>
  CLIENT_ID.test(record.id) &&
  DIGEST.test(record.digest) &&
  record.functions.length > 0 &&
  record.functions.length <= MAX_FUNCTIONS &&
  new Set(record.functions).size === record.functions.length &&
  record.functions.every(
    (id) => id.length <= MAX_FUNCTION_ID && FUNCTION_ID.test(id)
  ) &&
  (record.limits === undefined ||
    (record.limits.length > 0 &&
      new Set(record.limits.map(accountOf)).size === record.limits.length));

/** A digest's generation: a one-way tag of the key, so a new key under the same id is told apart. */
export const generationOf = (digest: string) =>
  createHash("sha256")
    .update(`client-auth/generation\u0000${digest}`, "utf-8")
    .digest("hex")
    .slice(0, GENERATION_HEX);

const counted = (values: readonly string[]) => {
  const counts = new Map<string, number>();
  for (const value of values) {
    counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return counts;
};

/**
 * Why a record's functions cannot be given with its limits, or undefined when they can. Every
 * function has to enforce what the record has: one that does not would answer past it.
 */
const functionsRefused = (
  record: Listed,
  grantable: (id: string) => LimitKind | "none" | undefined
): Refusal | undefined => {
  const applied = record.functions.map(grantable);
  if (applied.includes(undefined)) {
    return "above_ceiling";
  }
  if (record.limits === undefined) {
    return applied.every((applies) => applies === "none")
      ? undefined
      : "limits_missing";
  }
  if (applied.includes("none")) {
    return "limits_ignored";
  }
  return applied.includes("repository") &&
    record.limits.some((limit) => limit.repositories === undefined)
    ? "limits_missing"
    : undefined;
};

/**
 * What a function that applies limits this way is told of them. One that reads no repository is
 * told of none.
 */
export const limitsFor = (client: Client, applies: LimitKind) =>
  applies === "repository"
    ? client.limits
    : client.limits.map(({ account, host, service }) => ({
        account,
        host,
        service,
      }));

/**
 * Splits connect's answer into the clients that may sign in and the ones refused, with why. A
 * record is never narrowed: one that asks for anything above the ceiling is refused whole. Two
 * records sharing an id or a digest are both refused.
 */
export const sort = (
  records: readonly Listed[],
  grantable: (id: string) => LimitKind | "none" | undefined
): Sorted => {
  const ids = counted(records.map((record) => record.id));
  const digests = counted(records.map((record) => record.digest));
  const admitted: Client[] = [];
  const refused: { client: string; reason: Refusal }[] = [];
  for (const record of records) {
    const client = CLIENT_ID.test(record.id) ? record.id : "(malformed id)";
    if (!wellFormed(record)) {
      refused.push({ client, reason: "malformed" });
    } else if (
      (ids.get(record.id) ?? 0) > 1 ||
      (digests.get(record.digest) ?? 0) > 1
    ) {
      refused.push({ client, reason: "duplicate" });
    } else {
      const reason = functionsRefused(record, grantable);
      if (reason === undefined) {
        admitted.push({
          digest: Buffer.from(record.digest, "hex"),
          functions: record.functions,
          generation: generationOf(record.digest),
          id: record.id,
          limits: record.limits ?? [],
        });
      } else {
        refused.push({ client, reason });
      }
    }
  }
  return { admitted, refused };
};

/** The SHA-256 of what follows `Bearer `, or of nothing when the header holds no key; `keyed` says which. */
export const digestOf = (authorization: string | undefined) => {
  const key = BEARER.exec(authorization ?? "")?.groups?.key;
  return {
    digest: createHash("sha256")
      .update(key ?? "", "ascii")
      .digest(),
    keyed: key !== undefined,
  };
};

/**
 * The client whose digest is this one. Every admitted client is compared, in constant time each,
 * whether or not one matched earlier, so the time taken does not say where a key is listed.
 */
export const matching = (
  admitted: readonly Client[],
  digest: Buffer
): Client | undefined => {
  let found: Client | undefined;
  for (const client of admitted) {
    if (timingSafeEqual(client.digest, digest) && found === undefined) {
      found = client;
    }
  }
  return found;
};

/**
 * The namespace every connection of this client and key is held to, which rbac-proxy also puts in
 * the name it declares. A namespace rather than a prefix: only under one does the proxy drop a
 * registration it cannot rewrite, which would otherwise reach the engine with a name of the
 * client's choosing.
 */
export const namespaceOf = (client: Pick<Client, "generation" | "id">) =>
  `c.${client.id}.${client.generation}`;

/** The client id and key generation a worker name says, when it is a signed-in client's. */
export const pinnedIn = (workerName: string) => {
  const groups = PINNED.exec(workerName)?.groups;
  return groups?.id === undefined || groups.generation === undefined
    ? undefined
    : { generation: groups.generation, id: groups.id };
};

/** Every connection rbac-proxy serves is named so; it is never one that may ask `check`. */
export const isProxied = (workerName: string) =>
  workerName.startsWith("rbac-proxy:");
