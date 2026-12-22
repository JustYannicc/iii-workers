// Whether a request is connect's own page's form, and what it carries. Only a POST says where it
// was sent from: a browser sends its page's Origin with every POST, and with no GET navigation. So
// anything that changes something is a POST whose Origin is exactly connect's public address; a
// link (a GET) is shown a page whose form posts it.
import { Effect } from "effect";

import type { BodyStream } from "./contracts.ts";

/** A length as a request says it: digits alone. */
const DIGITS = /^\d{1,6}$/u;

/** The longest form connect reads unless a page says otherwise: its forms carry a handful of short fields. */
const MOST_FORM = 16_384;

interface Posted {
  readonly headers: Readonly<Record<string, string>>;
  readonly method?: string;
}

/** Whether a request is a POST from connect's own pages: its Origin exactly the public address. */
export const postedHere = ({ headers, method }: Posted, base: string) =>
  method === "POST" &&
  headers.origin === new URL(base).origin &&
  (headers["sec-fetch-site"] ?? "same-origin") === "same-origin";

/**
 * A form's fields: the address's query, with a POST's urlencoded body over it. A body too long to
 * be connect's form, or unreadable, adds nothing.
 */
export const formOf = (
  request: {
    readonly headers: Readonly<Record<string, string>>;
    readonly method?: string;
    readonly query_params: Readonly<Record<string, string>>;
    readonly request_body?: BodyStream;
  },
  /** The longest body read, for a page whose form carries more than a few short fields. */
  most = MOST_FORM
) =>
  Effect.gen(function* readForm() {
    const { query_params: query, request_body: body } = request;
    // Only a POST has a form to read, and only one that says its length, no longer than connect's
    // forms: a body that does not say is never buffered to find out.
    const length = request.headers["content-length"] ?? "";
    const announced = DIGITS.test(length) ? Number(length) : Number.NaN;
    if (
      body === undefined ||
      request.method !== "POST" ||
      !(announced <= most)
    ) {
      return query;
    }
    const text = yield* Effect.tryPromise(async () => await body.text()).pipe(
      Effect.orElseSucceed(() => "")
    );
    if (text.length > most) {
      return query;
    }
    return Object.fromEntries([
      ...Object.entries(query),
      ...new URLSearchParams(text),
    ]);
  });
