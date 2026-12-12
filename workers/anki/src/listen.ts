// Where Anki's sync server may listen. It speaks plain HTTP with Anki's own username and password
// as its only protection, so it listens on loopback, behind an HTTPS front, unless the machine's
// environment says otherwise twice: ANKI_SERVE_LISTEN names another address, and
// ANKI_SERVE_BEYOND_LOOPBACK=1 says that is meant. What counts is what an address is, after a
// name is resolved, never how it is written: loopback is 127.0.0.0/8, ::1 and 127.x mapped into
// IPv6; everything else (every interface written any way, a LAN or tailnet address, a link-local
// address with a zone) is beyond loopback.
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

import { Effect, Option } from "effect";

import type { ServerCode as ServerCodes } from "./contract/sync.ts";

type ServerCode = typeof ServerCodes.Type;

/** Why the server stays stopped, as a code a caller can branch on, and the words for a person. */
export type ListenCode = Extract<
  ServerCode,
  | "listen_unreadable"
  | "privileged_port"
  | "beyond_loopback"
  | "host_unresolved"
>;

export interface Stopped {
  readonly _tag: "Stopped";
  readonly code: ListenCode;
  readonly problem: string;
}

export interface Wanted {
  readonly _tag: "Wanted";
  readonly host: string;
  readonly port: number;
}

export interface Listen {
  readonly _tag: "Listen";
  readonly host: string;
  readonly port: number;
  readonly beyondLoopback: boolean;
}

const stopped = (code: ListenCode, problem: string): Stopped => ({
  _tag: "Stopped",
  code,
  problem,
});

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

/** Whether an address (no name) is loopback, however it is written. */
export const isLoopback = (address: string): boolean => {
  const bare = address.split("%")[0] ?? "";
  const mapped = /^::ffff:(?<v4>\d+\.\d+\.\d+\.\d+)$/iu.exec(bare)?.groups?.v4;
  if (mapped !== undefined) {
    return isIP(mapped) === 4 && loopback.check(mapped, "ipv4");
  }
  const family = isIP(bare);
  if (family === 4) {
    return loopback.check(bare, "ipv4");
  }
  return family === 6 && loopback.check(bare, "ipv6");
};

/**
 * Where the server should listen, before a name is resolved: ANKI_SERVE_LISTEN as `HOST:PORT`
 * (`[HOST]:PORT` for IPv6), or, unset, 127.0.0.1 at the account's port. A port below 1024 is
 * refused either way: the worker does not run as root, so it could not take it, and trying again
 * every minute would only fail again.
 */
export const wantedListen = (
  serveListen: string,
  accountPort: number
): Wanted | Stopped => {
  if (serveListen === "") {
    return accountPort < 1024
      ? stopped(
          "privileged_port",
          `the account's address has port ${accountPort}, below 1024, which the sync server cannot take: set ANKI_SERVE_LISTEN to where the HTTPS front forwards, such as 127.0.0.1:27701`
        )
      : { _tag: "Wanted", host: "127.0.0.1", port: accountPort };
  }
  const match =
    /^(?:\[(?<v6>[^\]]+)\]|(?<host>[^:[\]]+)):(?<port>\d{1,5})$/u.exec(
      serveListen
    );
  const port = Number(match?.groups?.port);
  const host = match?.groups?.v6 ?? match?.groups?.host;
  // A zone (`fe80::1%en0`) is refused: Anki's server does not take one, and would only exit.
  if (
    host === undefined ||
    host.includes("%") ||
    !(port >= 1 && port <= 65_535)
  ) {
    return stopped(
      "listen_unreadable",
      `ANKI_SERVE_LISTEN is ${JSON.stringify(serveListen)}, not HOST:PORT ([HOST]:PORT for IPv6): the server stays stopped`
    );
  }
  if (port < 1024) {
    return stopped(
      "privileged_port",
      `ANKI_SERVE_LISTEN names port ${port}, below 1024, which the sync server cannot take: choose a port of 1024 or more`
    );
  }
  return { _tag: "Wanted", host, port };
};

/**
 * Whether the server may listen at a resolved address: on loopback always, beyond it only with
 * ANKI_SERVE_BEYOND_LOOPBACK=1.
 */
export const decideListen = (
  address: string,
  port: number,
  beyondLoopbackAllowed: boolean
): Listen | Stopped => {
  if (isLoopback(address)) {
    return { _tag: "Listen", beyondLoopback: false, host: address, port };
  }
  if (!beyondLoopbackAllowed) {
    return stopped(
      "beyond_loopback",
      `ANKI_SERVE_LISTEN resolves to ${address}, beyond loopback, where the sync server would answer in plain HTTP to every device that reaches it: the server stays stopped unless ANKI_SERVE_BEYOND_LOOPBACK=1 says that is meant`
    );
  }
  return { _tag: "Listen", beyondLoopback: true, host: address, port };
};

/**
 * Resolves a wanted host as the server's start does: IPv4 first, as most clients reach a name that
 * has both; none when the name resolves to nothing here. Anki's server takes an address, so this
 * is the one it is given, and the one decideListen judges.
 */
export const resolveHost = (host: string) =>
  Effect.tryPromise(async () => {
    const found = await lookup(host, { family: 4 }).catch(
      async () => await lookup(host)
    );
    return found.address;
  }).pipe(Effect.option);

/** The whole decision: read the value, resolve the host, judge the address. */
export const listenAt = (
  serveListen: string,
  accountPort: number,
  beyondLoopbackAllowed: boolean
) =>
  Effect.gen(function* listenAtAddress() {
    const wanted = wantedListen(serveListen, accountPort);
    if (wanted._tag === "Stopped") {
      return wanted;
    }
    const resolved = yield* resolveHost(wanted.host);
    if (Option.isNone(resolved)) {
      return stopped(
        "host_unresolved",
        `the sync server's host ${wanted.host} does not resolve to an address here`
      );
    }
    return decideListen(resolved.value, wanted.port, beyondLoopbackAllowed);
  });
