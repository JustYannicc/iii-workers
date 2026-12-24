// The other iii workers the reader calls, behind one service: web::fetch for every plain
// request, the browser worker for pages that need one, pdf and document for files. Their
// contracts are in ./upstream-contracts.ts; this turns their answers into what the reader uses.
import { Context, Duration, Effect, Layer } from "effect";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker } from "iii-effect";

import { Trouble } from "./trouble.ts";
import {
  documentToMarkdown,
  dynamicFetch,
  pdfToMarkdown,
  stealthyFetch,
  webFetch,
} from "./upstream-contracts.ts";
import type { Body } from "./upstream-contracts.ts";

export interface Fetched {
  readonly status: number;
  /** The address that answered. */
  readonly url: string;
  /** Where a redirect points, as the site wrote it; null when the answer is not a redirect. */
  readonly location: string | null;
  readonly contentType: string;
  readonly bytes: Buffer;
  readonly truncated: boolean;
}

export interface Rendered {
  readonly status: number | null;
  readonly url: string;
  readonly html: string;
  /** The page was longer than the browser hands over; `html` is its beginning. */
  readonly truncated: boolean;
}

export interface Converted {
  readonly text: string;
  readonly pages: number | null;
  readonly pagesWithoutText: readonly number[];
}

export class Upstream extends Context.Service<
  Upstream,
  {
    /** One request. A redirect is answered, not followed: see fetch.ts. */
    readonly fetch: (request: {
      readonly url: string;
      readonly seconds: number;
      readonly maxBytes: number;
      readonly accept?: string;
    }) => Effect.Effect<Fetched, Trouble>;
    readonly render: (request: {
      readonly url: string;
      readonly seconds: number;
      /** How long the page gets after it loaded, for what its scripts fetch and draw. */
      readonly settleSeconds: number;
      readonly stealth: boolean;
    }) => Effect.Effect<Rendered, Trouble>;
    readonly pdf: (bytes: Buffer) => Effect.Effect<Converted, Trouble>;
    readonly document: (
      bytes: Buffer,
      fileName: string
    ) => Effect.Effect<Converted, Trouble>;
  }
>()("reader/Upstream") {}

/** A failed call as a Trouble: a missing worker is `unavailable`, a timeout is `timeout`. */
const troubleOf =
  (worker: string) =>
  (error: CallFailed): Trouble => {
    if (error.code === "function_not_found") {
      return new Trouble({
        message: `The ${worker} worker is not on this engine; the reader needs it for this link.`,
        reason: "unavailable",
      });
    }
    if (error.code === "invalid_output") {
      return new Trouble({
        message: `The ${worker} worker answered in a shape the reader does not know (${error.functionId}).`,
        reason: "failed",
      });
    }
    return new Trouble({
      message: `${error.functionId}: ${error.message}`.slice(0, 600),
      reason: error.code === "TIMEOUT" ? "timeout" : "failed",
    });
  };

const headerOf = (
  headers: Record<string, unknown> | null | undefined,
  name: string
) => {
  const value = headers?.[name];
  return typeof value === "string" ? value : "";
};

/** web's words for a name it could not look up, which it also answers as blocked_host. */
const DNS_FAILED = /^dns (?:lookup failed|returned no addresses)/u;

const FETCH_ERRORS: Record<string, Trouble["reason"]> = {
  blocked_host: "blocked_address",
  timeout: "timeout",
  too_many_redirects: "failed",
  transport_error: "failed",
};

const converted = (output: {
  readonly body: typeof Body.Type;
  readonly page_count?: number;
  readonly pages_needing_ocr?: readonly number[];
}): Converted => ({
  pages: output.page_count ?? null,
  pagesWithoutText: output.pages_needing_ocr ?? [],
  text: output.body.text,
});

/** What the browser worker ends a page with that it cut at its limit. */
const CUT_BY_BROWSER =
  "[truncated; narrow with css_selector/selectors or fetch one URL]";

// The answer travels as one message, and base64 adds a third: leave the call room beside the
// request's own time.
const SLACK_MS = 15_000;

export const upstreamLive: Layer.Layer<Upstream, never, IIIWorker> =
  Layer.effect(
    Upstream,
    Effect.gen(function* makeUpstream() {
      // The worker the layer is built on makes every call: handlers need not carry it.
      const worker = yield* Effect.context<IIIWorker>();
      const send = <A, E>(effect: Effect.Effect<A, E, IIIWorker>) =>
        Effect.provide(effect, worker);

      return {
        document: (bytes, fileName) =>
          send(
            call(
              documentToMarkdown,
              {
                bytes_base64: bytes.toString("base64"),
                file_name: fileName,
                max_chars: 0,
              },
              { timeout: Duration.millis(120_000) }
            )
          ).pipe(Effect.mapError(troubleOf("document")), Effect.map(converted)),
        fetch: ({ accept, maxBytes, seconds, url }) =>
          send(
            call(
              webFetch,
              {
                // Each hop is checked before it is opened, which only the caller can do.
                follow_redirects: false,
                ...(accept === undefined ? {} : { headers: { accept } }),
                max_bytes: maxBytes,
                response_format: "base64",
                timeout_ms: Math.round(seconds * 1000),
                url,
              },
              {
                timeout: Duration.millis(Math.round(seconds * 1000) + SLACK_MS),
              }
            )
          ).pipe(
            Effect.mapError(troubleOf("web")),
            Effect.flatMap((answer) => {
              const { status } = answer;
              if (!answer.ok || status === undefined || status === null) {
                return Effect.fail(
                  new Trouble({
                    message: `${new URL(url).hostname} could not be reached: ${answer.message ?? answer.error ?? "no answer"}`,
                    reason:
                      answer.error === "blocked_host" &&
                      DNS_FAILED.test(answer.message ?? "")
                        ? "failed"
                        : (FETCH_ERRORS[answer.error ?? ""] ?? "failed"),
                  })
                );
              }
              const location = headerOf(answer.headers, "location");
              return Effect.succeed({
                bytes: Buffer.from(answer.body ?? "", "base64"),
                contentType: headerOf(answer.headers, "content-type"),
                location:
                  status >= 300 && status < 400 && location !== ""
                    ? location
                    : null,
                status,
                truncated: answer.bytes_truncated === true,
                url,
              });
            })
          ),
        pdf: (bytes) =>
          send(
            call(
              pdfToMarkdown,
              {
                bytes_base64: bytes.toString("base64"),
                max_chars: 0,
                profile: "compact",
              },
              { timeout: Duration.millis(180_000) }
            )
          ).pipe(Effect.mapError(troubleOf("pdf")), Effect.map(converted)),
        render: ({ seconds, settleSeconds, stealth, url }) =>
          send(
            call(
              stealth ? stealthyFetch : dynamicFetch,
              {
                include_html: true,
                // Waiting for the network to go quiet takes the whole timeout on any page with
                // trackers; a fixed pause after load is as good and ten times faster.
                network_idle: false,
                timeout: Math.round(seconds * 1000),
                url,
                wait: Math.round(settleSeconds * 1000),
              },
              {
                timeout: Duration.millis(
                  Math.round((seconds + settleSeconds) * 1000) + SLACK_MS
                ),
              }
            )
          ).pipe(
            Effect.mapError(troubleOf("browser")),
            Effect.flatMap((answer) =>
              typeof answer.html === "string" && answer.html !== ""
                ? Effect.succeed({
                    html: answer.html.endsWith(CUT_BY_BROWSER)
                      ? answer.html.slice(0, -CUT_BY_BROWSER.length)
                      : answer.html,
                    status: answer.status ?? null,
                    truncated: answer.html.endsWith(CUT_BY_BROWSER),
                    url: answer.url ?? url,
                  })
                : Effect.fail(
                    new Trouble({
                      message: `The browser got no page: ${answer.error ?? "it came back empty"}`,
                      reason: "failed",
                    })
                  )
            )
          ),
      };
    })
  );
