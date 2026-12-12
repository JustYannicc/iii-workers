// Where a link leads, checked before the media tools are given it: every redirect on the way is
// followed here, one request at a time, and each address is checked as the link itself is. Each
// request goes through web::fetch, which connects to the address its own guard checked, so the
// worker opens no connection to a caller's link itself. A link that redirects to this host or a
// private network is refused before anything in the container asks it; the tools are then given
// the link as it was, since a site may answer a HEAD with a consent or sign-in page they get past.
import { checkAddress } from "address-guard";
import { Context, Duration, Effect, Layer, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { defineFunction } from "iii-effect/contract";

import { Trouble } from "./trouble.ts";

const MAX_HOPS = 8;

/** web's words for a name it could not look up, which it also answers as blocked_host. */
const DNS_FAILED = /^dns (?:lookup failed|returned no addresses)/u;
const HOP_SECONDS = 10;

/** One request through iii's web worker, its redirect not followed. Only the fields used here. */
export const webHead = defineFunction({
  description:
    "One outbound HTTP request through the address guard (iii's web worker).",
  id: "web::fetch",
  input: Schema.Struct({
    follow_redirects: Schema.Literal(false),
    max_bytes: Schema.Int,
    method: Schema.Literal("HEAD"),
    timeout_ms: Schema.Int,
    url: Schema.String,
  }),
  output: Schema.Struct({
    error: Schema.optionalKey(Schema.NullOr(Schema.String)),
    message: Schema.optionalKey(Schema.NullOr(Schema.String)),
    headers: Schema.optionalKey(
      Schema.NullOr(Schema.Record(Schema.String, Schema.String))
    ),
    ok: Schema.Boolean,
    status: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  }),
});

export class Redirects extends Context.Service<
  Redirects,
  {
    /**
     * Where one request for `url` is redirected, or null when it is not (or does not say). Fails
     * when web::fetch cannot be asked: a link is never handed on with its redirects unchecked.
     */
    readonly next: (url: URL) => Effect.Effect<string | null, Trouble>;
  }
>()("media/Redirects") {}

/**
 * One HEAD request through web::fetch, redirects not followed. A site that does not answer it,
 * and a link web refuses, lead nowhere; web::fetch not answering is a failure.
 */
export const redirectsLive = Layer.effect(
  Redirects,
  Effect.gen(function* makeRedirects() {
    const context = yield* Effect.context<IIIWorker>();
    return {
      next: (url) =>
        call(
          webHead,
          {
            follow_redirects: false,
            max_bytes: 1,
            method: "HEAD",
            timeout_ms: HOP_SECONDS * 1000,
            url: url.href,
          },
          { timeout: Duration.seconds(HOP_SECONDS + 5) }
        ).pipe(
          Effect.flatMap((answer) => {
            // An address web refuses is refused here too: web may have resolved the name to
            // one the worker's own check did not see.
            // web says blocked_host for a name it could not look up too; that may pass.
            if (
              !answer.ok &&
              answer.error === "blocked_host" &&
              DNS_FAILED.test(answer.message ?? "")
            ) {
              return Effect.fail(
                new Trouble({
                  message: `${url.hostname} could not be looked up just now.`,
                  reason: "failed",
                })
              );
            }
            if (!answer.ok && answer.error === "blocked_host") {
              return Effect.fail(
                new Trouble({
                  message: `${url.hostname} leads to an address on this host or a private network. Links there are not opened.`,
                  reason: "blocked_address",
                })
              );
            }
            const status = answer.status ?? 0;
            const location = answer.headers?.location ?? "";
            return Effect.succeed(
              answer.ok && status >= 300 && status < 400 && location !== ""
                ? location
                : null
            );
          }),
          Effect.catchTag("CallFailed", ({ message }) =>
            Effect.fail(
              new Trouble({
                message: `The link's redirects could not be checked: web::fetch did not answer (${message}).`,
                reason: "unavailable",
              })
            )
          ),
          Effect.provideContext(context)
        ),
    };
  })
);

/**
 * The address a link ends at, every address on the way checked with `allowPrivate`. Fails with
 * `blocked_address` for one that is not public, or `failed` after too many redirects.
 */
export const follow = (url: URL, allowPrivate: boolean) =>
  Effect.gen(function* followRedirects() {
    const redirects = yield* Redirects;
    let at = url;
    for (let hop = 0; hop <= MAX_HOPS; hop += 1) {
      yield* checkAddress(at, allowPrivate).pipe(
        Effect.mapError(
          ({ message, reason }) => new Trouble({ message, reason })
        )
      );
      const location = yield* redirects.next(at);
      if (location === null || !URL.canParse(location, at.href)) {
        return at;
      }
      const to = new URL(location, at);
      if (to.protocol !== "http:" && to.protocol !== "https:") {
        return at;
      }
      at = to;
    }
    return yield* new Trouble({
      message: `${url.hostname} redirects more than ${MAX_HOPS} times.`,
      reason: "failed",
    });
  });
