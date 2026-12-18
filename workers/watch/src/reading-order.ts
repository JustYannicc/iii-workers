import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

import { Schema } from "effect";

import type { RouteReading } from "./readings.ts";

interface Identity {
  readonly account: string;
  readonly provider: string;
  readonly model: string;
}

// Sort only routes that can compete for the same model. A stable sort keeps
// the inventory order for distinct names with equal collation. The live
// inventory's slot names begin with a letter, unlike synthetic ["extra",i].
export const ranks = (routes: readonly Identity[]) => {
  const result = routes.map(() => 0);
  for (const group of Map.groupBy(routes.entries(), ([, r]) =>
    JSON.stringify([r.provider, r.model])
  ).values()) {
    const ordered = group.toSorted(([, a], [, b]) =>
      a.account.localeCompare(b.account)
    );
    for (const [i, [index]] of ordered.entries()) {
      result[index] = i;
    }
  }
  return result;
};

const schema = Schema.fromJsonString(
  Schema.Array(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
);
const parse = Schema.decodeUnknownSync(schema);

// Randomize the protected ordering on each write. Bind it to the timestamp
// and the exact private payload. No label or ordered list enters plaintext SQL.
export const protectOrder = (key: Buffer) => ({
  seal(at: number, payload: string, order: readonly number[]) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(Buffer.from(JSON.stringify([at, payload])));
    const bytes = Buffer.concat([
      cipher.update(JSON.stringify(order)),
      cipher.final(),
    ]);
    return Buffer.concat([iv, cipher.getAuthTag(), bytes]).toString(
      "base64url"
    );
  },
  open(at: number, payload: string, proof: string) {
    const bytes = Buffer.from(proof, "base64url");
    if (bytes.length < 30 || bytes.toString("base64url") !== proof) {
      throw new Error("Invalid sample");
    }
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from(JSON.stringify([at, payload])));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return parse(
      Buffer.concat([
        cipher.update(bytes.subarray(28)),
        cipher.final(),
      ]).toString()
    );
  },
});

// A non-enumerable local property stays out of status, projection, serialization
// and signatures. A cloned alias without its verified tie order cannot replay.
const position = Symbol("replay");
export const withPosition = <T extends RouteReading>(route: T, rank: number) =>
  Object.defineProperty(route, position, { value: rank });

export const replayPosition = (
  route: RouteReading & { readonly [position]?: number }
) => route[position];
