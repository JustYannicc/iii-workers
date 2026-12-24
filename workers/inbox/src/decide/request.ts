// Whether a request is for this page, and whether an answer came from it. Another user's program on this
// machine cannot stand between the two: only this worker's user and root can open the page's socket
// (socket.ts).
import type { IncomingMessage } from "node:http";
import { text } from "node:stream/consumers";

import type { Place } from "./place.ts";

/** The most a form may hold: a token, one word and what the device signed. */
const MOST_FORM = 16_384;

/** A header sent exactly once, trimmed; undefined when absent or repeated. */
const only = (request: IncomingMessage, name: string) => {
  const values = request.headersDistinct[name];
  return values?.length === 1 ? values[0]?.trim() : undefined;
};

/**
 * Whether the request came to this page's own address over HTTPS, as the server in front of the
 * socket passes it on. It says nothing about who asks: the passkey does.
 */
export const isForPage = (
  request: IncomingMessage,
  { origin }: Pick<Place, "origin">
) =>
  only(request, "host") === new URL(origin).host &&
  only(request, "x-forwarded-proto") === "https";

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
  return /^\d{1,5}$/u.test(length) && Number(length) <= MOST_FORM
    ? new URLSearchParams(await text(request))
    : undefined;
};
