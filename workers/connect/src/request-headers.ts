// The protocol headers a service declares: those a request may carry (api.send_headers) and
// those an answer passes back (api.pass_headers). Never a credential, either way: names that
// could carry one, or that belong to the request itself, are refused when a service registers
// and again when a request names them.
import type { Service } from "./contracts.ts";
import { say } from "./said.ts";
import type { Said } from "./said.ts";

const NAME = /^[a-z0-9-]{1,64}$/u;
// The request's own, or a credential's, whatever a service declares.
const NEVER = new Set([
  "authorization",
  "content-length",
  "content-type",
  "cookie",
  "host",
  "proxy-authorization",
  "set-cookie",
  "transfer-encoding",
  "www-authenticate",
]);
const NEVER_PREFIXES = ["x-amz-", "proxy-", "sec-"];

/** Whether a header name may be declared: a plain name that carries no credential. */
const declarable = (name: string): boolean => {
  const lower = name.toLowerCase();
  return (
    NAME.test(lower) &&
    !NEVER.has(lower) &&
    !NEVER_PREFIXES.some((prefix) => lower.startsWith(prefix))
  );
};

/** Why a description's header lists cannot be taken, if they cannot. */
export const whyNotHeaderLists = ({ api }: Service): Said | undefined => {
  const lists = [
    [say("request-headers.send"), api.send_headers ?? []],
    [say("request-headers.pass"), api.pass_headers ?? []],
  ] as const;
  for (const [field, names] of lists) {
    // The header is the description's, so it is not repeated.
    if (!names.every(declarable)) {
      return say("request-headers.not-declarable", { field });
    }
  }
  return undefined;
};

/**
 * The headers a request carries, lowercased, or the first one its service does not declare. A
 * declaration made before this rule is judged again here, so it cannot slip a credential through.
 */
export const sentHeaders = (
  service: Service,
  headers: Readonly<Record<string, string>> | undefined
):
  | { readonly ok: true; readonly headers: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly name: string } => {
  const allowed = new Set(
    (service.api.send_headers ?? [])
      .map((name) => name.toLowerCase())
      .filter(declarable)
  );
  const entries = Object.entries(headers ?? {}).map(
    ([name, value]) => [name.toLowerCase(), value] as const
  );
  const refused = entries.find(([name]) => !allowed.has(name));
  return refused === undefined
    ? { headers: Object.fromEntries(entries), ok: true }
    : { name: refused[0], ok: false };
};

/** The answer headers a service passes back beside connect's own: those it declared. */
export const passedNames = (service: Service): ReadonlySet<string> =>
  new Set(
    (service.api.pass_headers ?? [])
      .map((name) => name.toLowerCase())
      .filter(declarable)
  );
