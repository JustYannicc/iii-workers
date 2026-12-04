// One link fetched for the reader: every address on the way is checked before it is opened, the
// link itself and each redirect. The web worker would follow redirects by itself, against a list
// that leaves out the range tailnets use, so the reader follows them here.
import { Effect } from "effect";

import { checkAddress } from "./guard.ts";
import { Host } from "./host.ts";
import { isShortener } from "./link.ts";
import { Trouble } from "./trouble.ts";
import { Upstream } from "./upstream.ts";
import type { Fetched } from "./upstream.ts";

const MAX_HOPS = 8;

interface FetchRequest {
  readonly seconds: number;
  readonly maxBytes: number;
  readonly accept?: string;
}

/** Where a redirect leads, when it leads to a web address. */
const target = (from: URL, location: string): URL | undefined => {
  if (!URL.canParse(location, from.href)) {
    return undefined;
  }
  const to = new URL(location, from);
  return to.protocol === "http:" || to.protocol === "https:" ? to : undefined;
};

/**
 * Fetch a link to its end: the answer of the last address its redirects lead to. The answer's
 * `url` is the address that gave it.
 */
export const fetchLink = (url: URL, request: FetchRequest) =>
  Effect.gen(function* fetchChecked() {
    const upstream = yield* Upstream;
    const host = yield* Host;
    let at = url;
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      yield* checkAddress(at, host.allowPrivateAddresses);
      const fetched: Fetched = yield* upstream.fetch({
        ...request,
        url: at.href,
      });
      const to =
        fetched.location === null ? undefined : target(at, fetched.location);
      if (to === undefined) {
        return fetched;
      }
      at = to;
    }
    return yield* new Trouble({
      message: `${url.hostname} redirects more than ${MAX_HOPS} times.`,
      reason: "failed",
    });
  });

/**
 * Where a link shortener's address leads, three steps at most, without opening what it leads
 * to: only the shortener is asked. Any other link, and a shortener that does not answer with a
 * redirect, comes back as it is.
 */
export const unshorten = (url: URL) =>
  Effect.gen(function* followShortener() {
    const upstream = yield* Upstream;
    const host = yield* Host;
    let at = url;
    for (let hop = 0; hop < 3 && isShortener(at); hop += 1) {
      yield* checkAddress(at, host.allowPrivateAddresses);
      const fetched = yield* upstream.fetch({
        maxBytes: 4096,
        seconds: 10,
        url: at.href,
      });
      const to =
        fetched.location === null ? undefined : target(at, fetched.location);
      if (to === undefined) {
        break;
      }
      at = to;
    }
    return at;
  });
