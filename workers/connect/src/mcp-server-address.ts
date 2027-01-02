import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

import { Context, Effect } from "effect";

import { publicAddress } from "./addresses.ts";
import { McpServerRefused } from "./contracts.ts";
import { classOf } from "./discovered-bounds.ts";
import { say, sayingOf } from "./said.ts";
import { hasHostLabels } from "./site-rules.ts";

export const refusal = (code: McpServerRefused["code"], service?: string) => {
  const words = say(`mcp-servers.${code}`);
  return new McpServerRefused({
    code,
    reason: words.text,
    said: sayingOf(words),
    ...(service !== undefined && { service }),
  });
};

const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const special = new BlockList();
// IETF assignments, documentation, and the deprecated 6to4 relay prefix.
special.addSubnet("2001::", 23, "ipv6");
special.addSubnet("3fff::", 20, "ipv6");
// check-public: allow-next-line former 6to4 relay anycast range (RFC 7526)
special.addSubnet("192.88.99.0", 24);

/** The shared ranges also recognize IPv4 mapped into IPv6. */
const publicIp = (ip: string) => {
  const family = isIP(ip);
  if (!family || classOf(ip) !== "public") {
    return false;
  }
  if (family === 4) {
    return !special.check(ip);
  }
  return globalV6.check(ip, "ipv6") && !special.check(ip, "ipv6");
};

export const hrefOf = (address: string | undefined) => {
  const url = address === undefined ? undefined : URL.parse(address);
  if (!url) {
    return;
  }
  url.hash = "";
  url.hostname = hostOf(url);
  return url.href;
};

const hostOf = (url: URL) => url.hostname.replace(/\.$/u, "");
const ipOf = (host: string) => host.replace(/^\[(?<ip>.*)\]$/u, "$<ip>");

const credential =
  /(?:key|token|secret|signature|password|passwd|credential|authorization|bearer|auth|session|code|jwt|sig)$/iu;
const hasKey = (url: URL) => {
  for (const [key, value] of url.searchParams) {
    if (
      credential.test(key.replaceAll(/[^a-z]/giu, "")) ||
      /^(?:bearer |secret:\/\/|env:\/\/)|^[a-z0-9_-]{32,}$/iu.test(value)
    ) {
      return true;
    }
  }
  return /(?:^|\/)(?:api[-_]?key|token|secret|password)(?:[=/:]|%3d|%2f)/iu.test(
    url.pathname
  );
};

export const serverAddress = (address: string, proposed = false) => {
  const url = URL.parse(address);
  if (!url || /[\\\s]/u.test(address)) {
    return Effect.fail(refusal("address_invalid"));
  }
  if (url.protocol !== "https:") {
    return Effect.fail(refusal("not_https"));
  }
  if (!/^https:\/\/[^/]/iu.test(address)) {
    return Effect.fail(refusal("address_invalid"));
  }
  if (/^https:\/\/[^/?#]*@/iu.test(address)) {
    return Effect.fail(refusal("key_in_address"));
  }
  if (proposed && /[?#]/u.test(address)) {
    return Effect.fail(refusal("address_invalid"));
  }
  url.hash = "";
  if (hasKey(url)) {
    return Effect.fail(refusal("key_in_address"));
  }
  const host = hostOf(url);
  url.hostname = host;
  const ip = ipOf(host);
  if (!publicAddress(url.href, false) || (isIP(ip) && !publicIp(ip))) {
    return Effect.fail(refusal("private_address"));
  }
  if ((!isIP(ip) && !hasHostLabels(host)) || url.href.length > 2048) {
    return Effect.fail(refusal("address_invalid"));
  }
  return Effect.succeed({ address: url.href, host });
};

export const McpLookup = Context.Reference<
  (
    hostname: string
  ) => Effect.Effect<readonly { address: string }[], McpServerRefused>
>("connect/McpLookup", {
  defaultValue: () => (host) =>
    Effect.tryPromise({
      try: async () => await lookup(host, { all: true }),
      catch: () => refusal("cant_check"),
    }),
});

/** A first check only. The client must check each address again when connecting. */
export const resolveServer = Effect.fn("connect.resolveServer")(
  function* resolveServer(address: string) {
    const host = new URL(address).hostname;
    if (isIP(ipOf(host))) {
      return;
    }
    const resolve = yield* McpLookup;
    const answers = yield* resolve(host);
    if (answers.length === 0) {
      return yield* refusal("cant_check");
    }
    if (!answers.every((answer) => publicIp(answer.address))) {
      return yield* refusal("private_address");
    }
  }
);
