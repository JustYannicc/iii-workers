import { createHash } from "node:crypto";
import { isIP } from "node:net";

import { getDomain } from "tldts";

import type { Registry } from "./mcp-server-records.ts";

// A subdomain is chosen by the host's owner. Never shorten it to something
// that could pass for someone else's domain on an approval card.
const servicePart = (host: string, room: number) => {
  const ip = host.replace(/^\[(?<ip>.*)\]$/u, "$<ip>");
  const registered = isIP(ip)
    ? host
    : (getDomain(host, { allowPrivateDomains: true }) ?? host);
  let name =
    host === registered ? host : host.replace(/^(?:mcp|www|api)\./u, "");
  while (name.length > room && name.endsWith(`.${registered}`)) {
    name = name.slice(name.indexOf(".") + 1);
  }
  const whole = name
    .replaceAll(/[^a-z0-9-]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "");
  return whole.length <= room
    ? whole
    : `server-${createHash("sha256").update(host).digest("hex").slice(0, 8)}`;
};

export const nameFor = (host: string, book: Registry) => {
  for (let n = 1; n <= Object.keys(book.names).length + 1; n += 1) {
    const suffix = `-${n}`;
    const server = servicePart(host, 24 - suffix.length) + suffix;
    const prior = book.names[server];
    if (!prior || (prior.host === host && !prior.active)) {
      return server;
    }
  }
  return "";
};
