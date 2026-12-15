// How connect traces an exchange whose URL a span must not keep: Effect's own HTTP client span,
// which records a request's address, path and query, is off, and a span of connect's own says only
// the method, the description's template when there is one, and the answer's status.
import { Effect } from "effect";
import { HttpClient } from "effect/http";

const CLIENT_ERROR = 400;
const PAST_SERVER_ERROR = 600;
/** What a client span may say of an answer: its status, and that it was an error when it was. */
export const statusAttributes = (status: number) =>
  status >= CLIENT_ERROR && status < PAST_SERVER_ERROR
    ? { "error.type": String(status), "http.response.status_code": status }
    : { "http.response.status_code": status };

/**
 * An exchange traced by connect alone, for a request whose URL is not a template or is the
 * service's choice: Effect's own client span, which records the URL's address, path and query, is
 * off for it and for every redirect it follows, and this span says only the method, the template
 * the description declares when there is one, and the answer's status.
 */
export const traceWithoutUrl = <A extends { readonly status: number }, E, R>(
  method: string,
  template: string | undefined,
  exchange: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  exchange.pipe(
    Effect.tap((response) =>
      Effect.annotateCurrentSpan(statusAttributes(response.status))
    ),
    Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
    Effect.withSpan(template === undefined ? method : `${method} ${template}`, {
      attributes:
        template === undefined
          ? { "http.request.method": method }
          : { "http.request.method": method, "url.template": template },
      kind: "client",
    })
  );
