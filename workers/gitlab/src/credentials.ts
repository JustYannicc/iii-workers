// Which REST requests would reach or carry a credential: judged from the request alone. Such a
// call is refused, its line says so, and neither that line nor GitLab ever holds the credential. Pure.
import * as Predicate from "effect/Predicate";

import type { Plan } from "./contracts/planned.ts";
import { WITHHELD } from "./service.ts";

const decoded = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};
// check-public: allow-next-line a placeholder base, never fetched
const pathname = (path: string) =>
  new URL(path, "https://gitlab.example.com").pathname;
const parts = (path: string) => path.split("/").filter((part) => part !== "");

/** A path's segments as connect matches them: split, then each decoded. */
const asConnectReads = (path: string) => parts(pathname(path)).map(decoded);

/** One segment as GitLab may read it: whole, or, holding an encoded /, as its pieces. */
interface Piece {
  readonly text: string;
  readonly whole: boolean;
}

/** Every reading of a path GitLab may make: each segment whole or split at /. */
const readings = (read: readonly string[]): Piece[][] => {
  let all: Piece[][] = [[]];
  for (const segment of read) {
    const options: Piece[][] = [[{ text: segment, whole: true }]];
    if (segment.includes("/")) {
      options.push(
        segment
          .split("/")
          .filter((part) => part !== "")
          .map((text) => ({ text, whole: false }))
      );
    }
    all = all.flatMap((before) =>
      options.map((option) => [...before, ...option])
    );
  }
  return all;
};

/**
 * Whether a pattern names a reading. A * is an id, which GitLab reads as one whole segment even
 * when it holds an encoded / (group%2Fproject); a fixed part may match a piece. GitLab takes any
 * ending for a format and drops it (variables.json, variables.foo), so one is no other name here,
 * wherever in the path it stands.
 */
const namesReading = (wanted: readonly string[], reading: readonly Piece[]) =>
  reading.length >= wanted.length &&
  wanted.every((part, at) => {
    const piece = reading[at];
    return part === "*"
      ? piece?.whole === true
      : part === piece?.text || piece?.text.startsWith(`${part}.`) === true;
  });

/**
 * Whether a path reaches an endpoint whose credentials connect withholds, but is spelled so that
 * connect would not see it (an encoded / in a fixed part, an ending): such a request is
 * refused before it is sent.
 */
const slipsPastWithhold = (path: string): boolean => {
  const read = asConnectReads(path);
  return WITHHELD.some((entry) => {
    if (Predicate.isString(entry)) {
      return false;
    }
    const wanted = parts(entry.path);
    const plain = wanted.every((part, at) =>
      part === "*" ? read[at] !== undefined : part === read[at]
    );
    return (
      !plain && readings(read).some((reading) => namesReading(wanted, reading))
    );
  });
};

/**
 * Field names a request may not carry anywhere: a token, secret, password or key under any name
 * GitLab gives one (a webhook's token, a runner's registration token, an integration's api_key),
 * and the fields whose values are credentials as a whole (a webhook's url_variables and custom
 * headers, a chat integration's webhook address).
 */
const SENT_ANYWHERE =
  /(?:^|_)(?:token|secret|password|passphrase|credentials?)$|(?:api|private|signing|access|secret|client)_?key$|^(?:url_variables|custom_headers|webhook)$/iu;

/** A URL with a user or password in it, as a mirror's or an import's address may be. */
const CARRIES_LOGIN = /^[a-z][a-z0-9+.-]*:\/\/[^/?#@\s]*@/iu;

/** The names of the credential fields connect withholds from the answers of this path. */
const withheldAt = (path: string): string[] => {
  const read = asConnectReads(path);
  return WITHHELD.flatMap((entry) => {
    if (Predicate.isString(entry)) {
      return [entry];
    }
    const wanted = parts(entry.path);
    const named = readings(read).some((reading) =>
      namesReading(wanted, reading)
    );
    return named ? [...entry.fields] : [];
  });
};

/**
 * The credentials a read would carry to GitLab in its query: a field connect
 * withholds from this endpoint's answers (a CI/CD variable's value), a field named for a
 * credential anywhere, and an address with a login in it (a mirror's or an import's URL). A secret
 * never passes through a function, so such a request is refused.
 */
const credentialsSent = (
  path: string,
  query: Readonly<Record<string, string>> | undefined
): string[] => {
  const here = new Set(withheldAt(path));
  const sent = Object.entries(query ?? {}).map(
    // A query key such as variables[][value] names the field it fills.
    ([key, value]) => [key.replaceAll(/^.*\[|\]$/gu, ""), value] as const
  );
  return [
    ...new Set(
      sent.flatMap(([key, value]) => {
        if (here.has(key) || SENT_ANYWHERE.test(key)) {
          return [key];
        }
        return Predicate.isString(value) && CARRIES_LOGIN.test(value)
          ? [`${key} (an address with a login)`]
          : [];
      })
    ),
  ];
};

/** Why a REST request may not be sent, naming fields and never what they hold. */
export const credentialRefusal = ({
  path,
  query,
}: {
  readonly path: string;
  readonly query?: Readonly<Record<string, string>> | undefined;
}): Plan | undefined => {
  if (slipsPastWithhold(path)) {
    return {
      capability: "Reaching a credential endpoint by another spelling",
      reason:
        "the path names an endpoint whose credentials are withheld, spelled so they would not be.",
      route:
        "spell the path plainly: an encoded / only inside an id, no ending such as .json.",
    };
  }
  const carried = credentialsSent(path, query);
  return carried.length === 0
    ? undefined
    : {
        capability: "Sending a credential to GitLab",
        reason: `the request carries ${carried.join(", ")}, which hold a secret, and a secret never passes through a function.`,
        route: "leave it out of the query: connect signs the request in.",
      };
};
