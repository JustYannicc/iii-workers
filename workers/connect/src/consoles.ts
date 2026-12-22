// Where iii's console is, for the way back after a sign-in. Only whoever runs the engine says so
// (CONNECT_CONSOLE_URLS): the page that starts a sign-in names its own address, and connect keeps
// it for that one sign-in only when it is on that list. Nothing a provider sends back, and no
// parameter of connect's own pages, ever chooses where the browser goes.
import { Effect, Layer } from "effect";

import { BACK_HASH } from "./back-hash.ts";

/** An address as connect compares it: scheme, host, port and path, with one slash at the end. */
export const consoleAddress = (given: string): string | undefined => {
  const url = URL.parse(given);
  if (
    url === null ||
    (url.protocol !== "https:" && url.protocol !== "http:") ||
    url.username !== "" ||
    url.password !== "" ||
    given.includes("?") ||
    given.includes("#")
  ) {
    return;
  }
  return `${url.origin}${url.pathname.replace(/\/+$/u, "")}/`;
};

/** The addresses in CONNECT_CONSOLE_URLS, the main one first, and how many were not addresses. */
export const consolesFrom = (given: string | undefined) => {
  const words = (given ?? "").split(/[\s,]+/u).filter((word) => word !== "");
  const read = words.map(consoleAddress);
  return {
    consoles: [...new Set(read.filter((address) => address !== undefined))],
    skipped: read.filter((address) => address === undefined).length,
  };
};

/** The listed console a page says it runs in, or none when it is not listed. */
export const listedConsole = (
  consoles: readonly string[],
  given: string | undefined
): string | undefined => {
  const address = given === undefined ? undefined : consoleAddress(given);
  return address !== undefined && consoles.includes(address)
    ? address
    : undefined;
};

/** Connections in a listed console, at a service and how its sign-in ended when they are given. */
export const connectionsAt = (
  console: string,
  ended?: { readonly service: string; readonly attempt: string }
): string =>
  `${console}${BACK_HASH}${ended === undefined ? "" : `/${encodeURIComponent(ended.service)}/${encodeURIComponent(ended.attempt)}`}`;

/** Says at start, without the value, that an entry of CONNECT_CONSOLE_URLS was left out. */
export const consolesChecked = Layer.effectDiscard(
  Effect.suspend(() => {
    const { skipped } = consolesFrom(process.env.CONNECT_CONSOLE_URLS);
    return skipped === 0
      ? Effect.void
      : Effect.logWarning(
          `CONNECT_CONSOLE_URLS: ${skipped} left out, not an http or https address without a user, a query or a fragment`
        );
  })
);
