// Which addresses of a discovered item may carry its token (api.discovered): read from the answer
// connect itself got, judged here and nowhere else. Pure, so every bound has a test of its own.
import { BlockList, isIP } from "node:net";

import { Schema } from "effect";

import type { Discovered } from "./contracts.ts";

/** One item of the answer: its id, its own token, whether it is the account's, its addresses. */
export interface Item {
  readonly id: string;
  readonly token: string | undefined;
  /** The account owns it: private and local addresses may be used. */
  readonly owned: boolean;
  readonly entries: readonly Entry[];
}

interface Entry {
  readonly uri: string | undefined;
  /** Marked as on the item's own network: judged as a private address. */
  readonly nearby: boolean;
  readonly last: boolean;
}

/** Why an address was not used; only these words are ever said, never the address. */
export type Refusal =
  | "unreadable"
  | "not_https"
  | "host"
  | "certificate"
  | "address"
  | "private";

/** The origins to try for an item, in order, and how many of its addresses each bound refused. */
export interface Choice {
  readonly origins: readonly string[];
  readonly refused: Readonly<Partial<Record<Refusal, number>>>;
}

type Json = Schema.Json;

const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const isList = Schema.is(Schema.Array(Schema.Json));
const isText = Schema.is(Schema.NonEmptyString);
const isNumber = Schema.is(Schema.Finite);

/** The value at a JSON pointer (RFC 6901), or undefined where there is none. */
export const at = (value: Json, pointer: string): Json | undefined => {
  if (pointer === "") {
    return value;
  }
  let current: Json | undefined = value;
  for (const raw of pointer.slice(1).split("/")) {
    const part = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (isList(current)) {
      const index = Number(part);
      current = Number.isInteger(index) ? current[index] : undefined;
    } else if (isObject(current) && Object.hasOwn(current, part)) {
      current = current[part];
    } else {
      return undefined;
    }
  }
  return current;
};

/** A flag is set only when it is exactly true: "1", 1 or "true" do not open a bound. */
const flag = (value: Json, pointer: string | undefined) =>
  pointer !== undefined && at(value, pointer) === true;

const textAt = (value: Json, pointer: string) => {
  const found = at(value, pointer);
  if (isText(found)) {
    return found;
  }
  return isNumber(found) ? String(found) : undefined;
};

/** The items an answer lists, as the declaration points to them; none when it lists none. */
export const itemsOf = (discovered: Discovered, answer: Json): Item[] => {
  const listed = at(answer, discovered.items);
  if (!isList(listed)) {
    return [];
  }
  const { bounds } = discovered;
  return listed.flatMap((item) => {
    const id = textAt(item, discovered.id);
    if (id === undefined) {
      return [];
    }
    const uris = at(item, discovered.uris);
    const token = at(item, discovered.token);
    return [
      {
        entries: (isList(uris) ? uris : []).map((entry) => {
          const uri = at(entry, discovered.uri);
          return {
            last: flag(entry, bounds.last_if),
            nearby: flag(entry, bounds.local_if),
            uri: isText(uri) ? uri : undefined,
          };
        }),
        id,
        owned: flag(item, bounds.private_if),
        token: isText(token) ? token : undefined,
      },
    ];
  });
};

/** A list of the ranges given as address/bits. */
const ranges = (cidrs: readonly string[]) => {
  const list = new BlockList();
  for (const cidr of cidrs) {
    const [address = "", bits = ""] = cidr.split("/");
    list.addSubnet(
      address,
      Number(bits),
      isIP(address) === 6 ? "ipv6" : "ipv4"
    );
  }
  return list;
};

/**
 * Never used, whoever owns the item: this machine, no address, link-local, multicast, tailnets,
 * reserved, documentation and benchmarking ranges, where no real server lives.
 */
const NEVER = ranges([
  // check-public: allow-next-line "this network": no address at all
  "0.0.0.0/8",
  // check-public: allow-next-line loopback: this machine
  "127.0.0.0/8",
  // check-public: allow-next-line link-local, a range every machine has
  "169.254.0.0/16",
  // check-public: allow-next-line shared address space (RFC 6598), where tailnets live
  "100.64.0.0/10",
  // check-public: allow-next-line multicast
  "224.0.0.0/4",
  // check-public: allow-next-line reserved
  "240.0.0.0/4",
  // check-public: allow-next-line IETF protocol assignments (RFC 6890)
  "192.0.0.0/24",
  // check-public: allow-next-line documentation (TEST-NET-1, RFC 5737): no server lives there
  "192.0.2.0/24",
  // check-public: allow-next-line documentation (TEST-NET-2, RFC 5737)
  "198.51.100.0/24",
  // check-public: allow-next-line documentation (TEST-NET-3, RFC 5737)
  "203.0.113.0/24",
  // check-public: allow-next-line benchmarking (RFC 2544)
  "198.18.0.0/15",
  // check-public: allow-next-line documentation for IPv6 (RFC 3849)
  "2001:db8::/32",
  "::/128",
  "::1/128",
  "fe80::/10",
  "ff00::/8",
]);

/** Used only for an item the account owns. */
const PRIVATE = ranges([
  // check-public: allow-next-line a private range (RFC 1918), not an address of anyone's
  "10.0.0.0/8",
  // check-public: allow-next-line a private range (RFC 1918), not an address of anyone's
  "172.16.0.0/12",
  // check-public: allow-next-line a private range (RFC 1918), not an address of anyone's
  "192.168.0.0/16",
  // check-public: allow-next-line unique local IPv6 (RFC 4193), a range, not an address of anyone's
  "fc00::/7",
]);

/** The address a host's group spells with dashes, as an IP address, or undefined. */
const addressOf = (dashed: string): string | undefined => {
  const dotted = dashed.replaceAll("-", ".");
  if (isIP(dotted) === 4) {
    return dotted;
  }
  const coloned = dashed.replaceAll("-", ":");
  // An IPv4 address written as IPv6 (::ffff:7f00:1) is judged by the IPv4 ranges: BlockList does.
  return isIP(coloned) === 6 ? coloned : undefined;
};

const kind = (address: string) => (isIP(address) === 6 ? "ipv6" : "ipv4");

/** The address is never to be used, or only for an owned item: or neither. */
const classOf = (address: string): "never" | "private" | "public" => {
  if (NEVER.check(address, kind(address))) {
    return "never";
  }
  return PRIVATE.check(address, kind(address)) ? "private" : "public";
};

interface Judged {
  readonly origin: string;
  readonly certificate: string;
  readonly last: boolean;
}

/** One address judged on its own: where it goes, or which bound refused it. */
const judge = (
  host: RegExp,
  bounds: Discovered["bounds"],
  owned: boolean,
  entry: Entry
): Judged | { readonly refused: Refusal } => {
  if (entry.uri === undefined || !URL.canParse(entry.uri)) {
    return { refused: "unreadable" };
  }
  const url = new URL(entry.uri);
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return { refused: "not_https" };
  }
  const match = host.exec(url.hostname);
  if (match?.[0] !== url.hostname) {
    return { refused: "host" };
  }
  const certificate = match[bounds.same_group];
  if (certificate === undefined || certificate === "") {
    return { refused: "host" };
  }
  const dashed = match[bounds.address_group];
  const address = dashed === undefined ? undefined : addressOf(dashed);
  if (address === undefined) {
    return { refused: "address" };
  }
  const kindOfAddress = classOf(address);
  if (kindOfAddress === "never") {
    return { refused: "address" };
  }
  if ((kindOfAddress === "private" || entry.nearby) && !owned) {
    return { refused: "private" };
  }
  return { certificate, last: entry.last, origin: url.origin };
};

/** The certificates an item's addresses name, whatever else is wrong with them. */
const certificatesOf = (
  host: RegExp,
  bounds: Discovered["bounds"],
  item: Item
) =>
  item.entries.flatMap(({ uri }) => {
    if (uri === undefined || !URL.canParse(uri)) {
      return [];
    }
    const named = host.exec(new URL(uri).hostname)?.[bounds.same_group];
    return named === undefined || named === "" ? [] : [named];
  });

/**
 * Where a request to `target` may go: its addresses inside the bounds, those marked last after
 * the rest. All of them name one certificate, which no other item names; when they disagree, or
 * another item names it too, none is used.
 */
export const choose = (
  discovered: Discovered,
  items: readonly Item[],
  target: string
): Choice | undefined => {
  const item = items.find(({ id }) => id === target);
  if (item === undefined) {
    return undefined;
  }
  const { bounds } = discovered;
  const host = new RegExp(bounds.host, "u");
  const refused: Partial<Record<Refusal, number>> = {};
  const count = (why: Refusal, by = 1) => {
    refused[why] = (refused[why] ?? 0) + by;
  };
  const kept: Judged[] = [];
  for (const entry of item.entries) {
    const judged = judge(host, bounds, item.owned, entry);
    if ("refused" in judged) {
      count(judged.refused);
    } else {
      kept.push(judged);
    }
  }
  const own = new Set(certificatesOf(host, bounds, item));
  const othersNamed = new Set(
    items
      .filter((other) => other !== item)
      .flatMap((other) => certificatesOf(host, bounds, other))
  );
  const [only] = own;
  if (
    kept.length > 0 &&
    (own.size !== 1 || only === undefined || othersNamed.has(only))
  ) {
    count("certificate", kept.length);
    return { origins: [], refused };
  }
  const ordered = [
    ...kept.filter(({ last }) => !last),
    ...kept.filter(({ last }) => last),
  ];
  return {
    origins: [...new Set(ordered.map(({ origin }) => origin))],
    refused,
  };
};

/** How many capture groups a pattern has, for checking a declaration's group numbers. */
export const groupsIn = (pattern: string): number | undefined => {
  try {
    return (new RegExp(`${pattern}|`, "u").exec("")?.length ?? 1) - 1;
  } catch {
    return undefined;
  }
};
