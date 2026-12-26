import { queryOf } from "connect/service";
import type { ServiceCall } from "connect/service";
// One request to Zoho People as an account, and the few things every function needs: who the
// account is, and which organisation date format it uses.
import { Effect } from "effect";
import { EvlogLogger } from "iii-effect";

import { readAnswer, unexpected } from "./answers.ts";
import { service } from "./service.ts";
import { dateFormatOf, settings } from "./settings.ts";

type Values = NonNullable<ServiceCall["query"]>;

export interface Ask {
  readonly account: string | undefined;
  readonly method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** A path, or with `params` a template of one: each value in it goes in params. */
  readonly path: string;
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Values;
  /** Sent as a form, as Zoho People's writes take their fields. */
  readonly form?: Values;
}

const formOf = (values: Values) => {
  const form = new URLSearchParams(queryOf(values));
  return {
    base64: Buffer.from(form.toString()).toString("base64"),
    content_type: "application/x-www-form-urlencoded",
  };
};

/**
 * Send one request and read the answer: its bytes, so no 18-digit id loses digits, and a refusal
 * Zoho writes inside a 200 is a ServiceRefused like any other. What a read answers is Zoho's own word:
 * connect fetches bytes at another host too, as a file needs, so a read follows no redirect.
 */
export const ask = (request: Ask) =>
  service
    .download({
      account: request.account,
      method: request.method,
      params: request.params,
      path: request.path,
      ...(request.query === undefined ? {} : { query: request.query }),
      ...(request.form === undefined ? {} : { bytes: formOf(request.form) }),
      redirects: request.method === "GET" ? "none" : undefined,
    })
    .pipe(Effect.flatMap(readAnswer));

/** Whether two addresses are the same one, however either is written. */
export const sameEmail = (one: string, other: string) =>
  one.trim().toLowerCase() === other.trim().toLowerCase();

/** The email the account signed in with: whose attendance, time and leave "mine" is. */
export const emailOf = Effect.fn("zoho-people.emailOf")(function* emailOf(
  account: string | undefined,
  given: string | undefined
) {
  if (given !== undefined) {
    return given;
  }
  const found = yield* service.find(account);
  const email = found.identity.name;
  if (!email.includes("@")) {
    return yield* unexpected(
      `the account ${found.account} has no email to find its employee record by`
    );
  }
  return email;
});

/** The organisation date format of the account, and the account's name on the wide event. */
export const formatFor = Effect.fn("zoho-people.formatFor")(function* formatFor(
  account: string | undefined
) {
  const log = yield* EvlogLogger;
  const { date_formats: formats } = yield* settings.get;
  // An account's own format is kept by its name; a call that names none uses the default account,
  // whose name only connect knows, so it is asked only when some account has a format of its own.
  const name =
    account === undefined && Object.keys(formats).length > 0
      ? (yield* service.find(undefined)).account
      : account;
  const format = yield* dateFormatOf(name);
  log.set({ "zoho-people": { date_format: format } });
  return format;
});
