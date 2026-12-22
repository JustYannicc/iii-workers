// Who is asking, and whether an answer came from this page. Tailscale Serve sets the login of the
// device's user and the device's address, and removes any the caller sent. Another user's program on
// this machine cannot write them itself: only this worker's user and root can open the page's socket
// (socket.ts), and Tailscale runs as root.
import type { IncomingMessage } from "node:http";
import { networkInterfaces } from "node:os";
import { text } from "node:stream/consumers";

import { addressOf } from "./place.ts";
import type { Place } from "./place.ts";

/** The most a decision's form may hold: a token and one word. */
const MOST_FORM = 1024;

/** This machine's own addresses, loopback included. */
export const ownAddresses = (): ReadonlySet<string> =>
  new Set(
    Object.values(networkInterfaces())
      .flatMap((each) => each ?? [])
      .map(({ address }) => address.split("%")[0] ?? address)
  );

/** A header sent exactly once, trimmed; undefined when absent or repeated. */
const only = (request: IncomingMessage, name: string) => {
  const values = request.headersDistinct[name];
  return values?.length === 1 ? values[0]?.trim() : undefined;
};

/**
 * Whether the request is the person's: through Tailscale Serve over HTTPS at the page's own
 * address, with their login, from a device they decide on. Any program on another device of theirs
 * has their login too, so the login alone is not enough. While this machine carries no tag of its
 * own, Tailscale would give a request it makes to itself its owner's login.
 */
export const isPerson = (
  request: IncomingMessage,
  { devices, login, origin }: Pick<Place, "devices" | "login" | "origin">,
  own: ReadonlySet<string>
) => {
  const from = addressOf(only(request, "x-forwarded-for") ?? "");
  const { host } = new URL(origin);
  return (
    // To a socket Serve sends "Host: localhost", and the name the browser asked for in this.
    only(request, "x-forwarded-host") === host &&
    only(request, "tailscale-user-login")?.toLowerCase() === login &&
    only(request, "x-forwarded-proto") === "https" &&
    request.headers["tailscale-funnel-request"] === undefined &&
    from !== undefined &&
    devices.has(from) &&
    !own.has(from)
  );
};

/** Whether a decision was posted by this page itself: a browser says where a form was sent from. */
export const postedHere = (request: IncomingMessage, origin: string) =>
  request.method === "POST" &&
  only(request, "origin") === origin &&
  only(request, "sec-fetch-site") === "same-origin" &&
  (only(request, "content-type") ?? "").startsWith(
    "application/x-www-form-urlencoded"
  );

/** The form's fields; undefined when it does not say its length or is longer than this page's own. */
export const formOf = async (request: IncomingMessage) => {
  const length = only(request, "content-length") ?? "";
  return /^\d{1,4}$/u.test(length) && Number(length) <= MOST_FORM
    ? new URLSearchParams(await text(request))
    : undefined;
};
