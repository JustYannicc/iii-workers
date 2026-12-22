// The rules a client record and a bearer are held to, and the name a signed-in client's
// connection carries. Pure: no engine, no clock.
import { createHash, timingSafeEqual } from "node:crypto";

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

export interface Listed {
  readonly digest: string;
  readonly functions: readonly string[];
  readonly id: string;
  readonly scope?: readonly unknown[] | undefined;
}

export type Refusal = "malformed" | "duplicate" | "above_ceiling" | "scoped";

export interface Client {
  readonly digest: Buffer;
  readonly functions: readonly string[];
  readonly generation: string;
  readonly id: string;
}

export interface Sorted {
  readonly admitted: readonly Client[];
  readonly refused: readonly {
    readonly client: string;
    readonly reason: Refusal;
  }[];
}

const wellFormed = (record: Listed) =>
  CLIENT_ID.test(record.id) &&
  DIGEST.test(record.digest) &&
  record.functions.length > 0 &&
  record.functions.length <= MAX_FUNCTIONS &&
  new Set(record.functions).size === record.functions.length &&
  record.functions.every(
    (id) => id.length <= MAX_FUNCTION_ID && FUNCTION_ID.test(id)
  );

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
 * Splits connect's answer into the clients that may sign in and the ones refused, with why. A
 * record is never narrowed: one that asks for anything above the ceiling is refused whole. Two
 * records sharing an id or a digest are both refused.
 */
export const sort = (
  records: readonly Listed[],
  grantable: (id: string) => boolean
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
    } else if (record.scope !== undefined) {
      refused.push({ client, reason: "scoped" });
    } else if (record.functions.every(grantable)) {
      admitted.push({
        digest: Buffer.from(record.digest, "hex"),
        functions: record.functions,
        generation: generationOf(record.digest),
        id: record.id,
      });
    } else {
      refused.push({ client, reason: "above_ceiling" });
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
