// The Browser service on iii's stock browser worker, through its `browser::*` calls.
import { Clock, Effect, Layer, Option, Schedule, Schema } from "effect";
import { call } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import {
  act,
  cookiesList,
  cookiesSet,
  chromiumStatus,
  execute,
  functionsInfo,
  handoff,
  handoffConfirm,
  navigate,
  networkRead,
  sessionsList,
  start,
  stop,
} from "./browser-contracts.ts";
import { closeTab, requestsFor } from "./browser-handoff.ts";
import { Browser, BrowserFailed, STEP_MS, TRADE_ENDS } from "./browser.ts";
import type { Answer, Requested, Tab } from "./browser.ts";
import * as script from "./page-scripts.ts";

/** The string values of a record-like value; anything else is left out. */
const stringRecord = (v: unknown): Record<string, string> =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(
        Object.entries(v).filter(
          (e): e is [string, string] => typeof e[1] === "string"
        )
      )
    : {};

const View = Schema.Struct({
  address: Schema.String,
  started: Schema.Finite,
  complete: Schema.Boolean,
  matched: Schema.Array(Schema.String),
});
/** How the browser refuses a tab while Chromium shuts down, as it does with its last tab. */
const CLOSING = "receiver is gone";
const isCheckDigest = Schema.is(
  Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u))
);
/** Where the page script found a target; none for its null. */
const pointOf = Schema.decodeUnknownOption(
  Schema.Struct({
    blocked: Schema.optionalKey(Schema.String),
    x: Schema.Finite,
    y: Schema.Finite,
  })
);
const isStatus = Schema.is(
  Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 999 }))
);

const failed =
  (what: string) =>
  (failure: { readonly message: string }): BrowserFailed =>
    new BrowserFailed({ reason: `${what}: ${failure.message}` });

const notHeld = <A extends { readonly held?: boolean }>(out: A) =>
  out.held === true
    ? Effect.fail(
        new BrowserFailed({ held: true, reason: "a person has the page" })
      )
    : Effect.succeed(out);

/** A script the browser did not let run, apart from one that ran and failed. */
const notRun = (failure: CallFailed): BrowserFailed => {
  const { reason } = failed("running in the page")(failure);
  return failure.code === "invocation_failed"
    ? new BrowserFailed({ reason, refused: true })
    : new BrowserFailed({ reason });
};

const isObject = (value: Schema.Json): value is Schema.JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** One key of what a page script returned, when it returned an object. */
const keyOf = (value: Schema.Json, key: string): Schema.Json | undefined =>
  isObject(value) ? value[key] : undefined;

/** What a page's script says of its call, as an answer. */
const answerOf = (v: Schema.Json): Answer => {
  const status = keyOf(v, "status");
  const retryAfter = keyOf(v, "retry_after");
  const digest = keyOf(v, "checkDigest");
  const comparison = isCheckDigest(digest) ? { checkDigest: digest } : {};
  const contentType = keyOf(v, "content_type");
  const finalUrl = keyOf(v, "final_url");
  const endedAt = keyOf(v, "ended_at");
  return {
    body: keyOf(v, "body") ?? null,
    ...comparison,
    challenged: keyOf(v, "challenged") === true,
    tooLarge: keyOf(v, "too_large") === true,
    notJson: keyOf(v, "not_json") === true,
    redirected: keyOf(v, "redirected") === true,
    opaque: keyOf(v, "opaque") === true,
    ...(typeof finalUrl === "string" && keyOf(v, "redirected") === true
      ? { location: finalUrl }
      : {}),
    headers: stringRecord(keyOf(v, "headers")),
    status: typeof status === "number" ? status : 0,
    ...(typeof retryAfter === "string" ? { retryAfter } : {}),
    ...(typeof contentType === "string" ? { contentType } : {}),
    endedAt: TRADE_ENDS.find((end) => end === endedAt),
  };
};

/** The optional inputs supported by the running browser. */
const Properties = Schema.Struct({
  properties: Schema.optionalKey(
    Schema.Struct({
      proxy: Schema.optionalKey(Schema.Json),
      handoff_id: Schema.optionalKey(Schema.Json),
    })
  ),
});
const Described = Schema.Struct({
  request_format: Schema.optionalKey(Properties),
  request_schema: Schema.optionalKey(Properties),
});
const describedAs = Schema.decodeUnknownOption(Described);

const accepts = (
  id: string,
  field: "handoff_id" | "proxy",
  fallback: boolean
) =>
  call(functionsInfo, { function_ids: [id] }, { timeout: "5 seconds" }).pipe(
    Effect.map(({ functions }) => {
      const [entry] = functions;
      if (entry === undefined) {
        return fallback;
      }
      return Option.match(describedAs(entry), {
        onNone: () => fallback,
        onSome: ({ request_format, request_schema }) => {
          const properties = (request_schema ?? request_format)?.properties;
          return properties === undefined ? fallback : field in properties;
        },
      });
    }),
    Effect.orElseSucceed(() => fallback)
  );

export const stockBrowser: Layer.Layer<Browser, never, IIIWorker> =
  Layer.effect(
    Browser,
    Effect.gen(function* stock() {
      const worker = yield* Effect.scope;
      const provide = Effect.provideContext(yield* Effect.context<IIIWorker>());
      const exec = (session_id: string, code: string, timeout_ms = STEP_MS) =>
        call(
          execute,
          { code, session_id, timeout_ms },
          { timeout: timeout_ms + 10_000 }
        ).pipe(
          Effect.mapError(notRun),
          Effect.flatMap(notHeld),
          Effect.flatMap((out) =>
            out.ok
              ? Effect.succeed(out.result ?? null)
              : Effect.fail(
                  new BrowserFailed({
                    reason: out.error ?? "the page script failed",
                  })
                )
          ),
          provide
        );

      const tab = (
        session_id: string,
        requests: ReturnType<typeof requestsFor>
      ): Tab => ({
        choose: (target, option) =>
          exec(session_id, script.choose(target, option)).pipe(
            Effect.map((v) => v === true)
          ),
        click: (at) =>
          call(act, { action: "click", session_id, x: at.x, y: at.y }).pipe(
            Effect.mapError(failed("clicking")),
            Effect.flatMap(notHeld),
            Effect.asVoid,
            provide
          ),
        cookies: call(cookiesList, { session_id }).pipe(
          Effect.map((out) => out.cookies),
          Effect.mapError(failed("reading cookies")),
          provide
        ),
        fetch: (method, url, body, options = {}) =>
          exec(session_id, script.fetchJson(method, url, body, options)).pipe(
            Effect.map(answerOf)
          ),
        trade: (code, url, options = {}) =>
          exec(session_id, script.tradeCode(code, url, options)).pipe(
            Effect.map(answerOf)
          ),
        go: (url, mode) =>
          call(
            navigate,
            { session_id, timeout_ms: STEP_MS, url },
            { timeout: STEP_MS + 10_000 }
          ).pipe(
            Effect.mapError(failed("loading the page")),
            Effect.flatMap(notHeld),
            Effect.flatMap((out) =>
              out.ok && (mode !== "document" || out.timed_out !== true)
                ? Effect.succeed(out.url)
                : Effect.fail(
                    new BrowserFailed({
                      reason: out.error ?? "the page did not load",
                    })
                  )
            ),
            provide
          ),
        view: (checks) =>
          exec(session_id, script.probe(checks, "view")).pipe(
            Effect.flatMap(Schema.decodeUnknownEffect(View)),
            Effect.catchTag("SchemaError", () =>
              Effect.fail(
                new BrowserFailed({
                  reason: "could not read the current document",
                })
              )
            )
          ),
        leave: exec(session_id, script.leave).pipe(Effect.asVoid),
        handoff: requests.wait,
        confirm: requests.confirm,
        id: session_id,
        listed: call(sessionsList, {}, { timeout: "3 seconds" }).pipe(
          Effect.mapError(failed("listing tabs")),
          Effect.map(({ sessions }) =>
            sessions.some((row) => row.session_id === session_id)
          ),
          provide
        ),
        locate: (target, select, button) =>
          exec(session_id, script.locate(target, select, button)).pipe(
            Effect.map(pointOf)
          ),
        press: (key) =>
          call(act, { action: "press", key, session_id }).pipe(
            Effect.mapError(failed("pressing a key")),
            Effect.flatMap(notHeld),
            Effect.asVoid,
            provide
          ),
        field: (css) =>
          exec(session_id, script.field(css)).pipe(
            Effect.map((v) => {
              const tag = keyOf(v, "tag");
              const type = keyOf(v, "type");
              const to = keyOf(v, "submits_to");
              return typeof tag === "string"
                ? Option.some({
                    tag,
                    type: typeof type === "string" ? type : "",
                    ...(typeof to === "string" ? { submitsTo: to } : {}),
                  })
                : Option.none();
            })
          ),
        probe: (checks, mode) =>
          exec(session_id, script.probe(checks, mode)).pipe(
            Effect.map((v) => {
              const status = keyOf(v, "status");
              const matched = keyOf(v, "matched");
              const origin = keyOf(v, "origin");
              const path = keyOf(v, "path");
              return {
                status: isStatus(status) ? status : 0,
                matched: Array.isArray(matched)
                  ? matched.filter((m): m is string => typeof m === "string")
                  : [],
                origin: typeof origin === "string" ? origin : "",
                path: typeof path === "string" ? path : "",
              };
            })
          ),
        requests: call(networkRead, { limit: 500, session_id }).pipe(
          Effect.map((out) => ({
            dropped: out.dropped,
            entries: out.entries.map((e): Requested => ({
              method: e.method,
              url: e.url,
              ...(typeof e.status === "number" ? { status: e.status } : {}),
              ...(typeof e.mime_type === "string"
                ? { mimeType: e.mime_type }
                : {}),
            })),
          })),
          Effect.mapError(failed("reading the tab's requests")),
          provide
        ),
        read: (each, fields, single) =>
          exec(session_id, script.read(each, fields, single)),
        setCookies: (cookies) =>
          cookies.length === 0
            ? Effect.void
            : call(cookiesSet, { cookies, session_id }).pipe(
                Effect.mapError(failed("restoring cookies")),
                Effect.flatMap(notHeld),
                Effect.asVoid,
                provide
              ),
        removeCheckStorage: (keys, refused) =>
          exec(session_id, script.removeCheckStorage(keys, refused)).pipe(
            Effect.map((ok) =>
              ok === "changed" ? ("changed" as const) : ok === true
            )
          ),
        hasCheckStorage: (keys) =>
          exec(session_id, script.hasCheckStorage(keys)).pipe(
            Effect.map((ok) => ok === true)
          ),
        setStorage: (area, entries, origin) =>
          Object.keys(entries).length === 0
            ? Effect.succeed(true)
            : exec(session_id, script.storageWrite(area, entries, origin)).pipe(
                Effect.map((wrote) => wrote === true)
              ),
        storage: (area, origin) =>
          exec(session_id, script.storageRead(area, origin)).pipe(
            Effect.map((v) =>
              v !== null && typeof v === "object" && !Array.isArray(v)
                ? Object.fromEntries(
                    Object.entries(v).filter(
                      (e): e is [string, string] => typeof e[1] === "string"
                    )
                  )
                : undefined
            )
          ),
        type: (text) =>
          call(act, { action: "type", session_id, text }).pipe(
            Effect.mapError(failed("typing")),
            Effect.flatMap(notHeld),
            Effect.asVoid,
            provide
          ),
      });

      const opened = (session_id: string, visible: boolean, ttlMs: number) =>
        Effect.gen(function* opening() {
          const short = { timeout: "3 seconds" } as const;
          const requests = requestsFor(
            session_id,
            worker,
            accepts(handoff.id, "handoff_id", true).pipe(provide),
            (input) =>
              call(handoff, input, { timeout: input.timeout_ms + 10_000 }).pipe(
                provide
              ),
            (input) => call(handoffConfirm, input, short).pipe(provide)
          );
          const expires = (yield* Clock.currentTimeMillis) + ttlMs;
          const release = visible
            ? closeTab(
                session_id,
                requests.confirm,
                call(stop, { session_id }, short).pipe(provide),
                call(sessionsList, {}, short).pipe(provide),
                expires
              ).pipe(
                Effect.forkIn(worker, { startImmediately: true }),
                Effect.asVoid
              )
            : call(stop, { session_id }).pipe(Effect.ignore, provide);
          return { tab: tab(session_id, requests), release };
        });

      return Browser.of({
        // A Chromium it can run, from a browser that answers within seconds; anything else is not.
        ready: call(chromiumStatus, {}, { timeout: "5 seconds" }).pipe(
          Effect.map((out) => out.found !== false),
          Effect.orElseSucceed(() => false),
          provide
        ),
        // Read from the engine's registry: a browser without per-tab proxies has no `proxy` field.
        takesProxy: accepts(start.id, "proxy", false).pipe(provide),
        open: ({ visible, ttlMs, proxy }) =>
          Effect.acquireRelease(
            call(
              start,
              // No address: the tab opens blank, so nothing is sent before the session is in it.
              // A route's proxy, when the account has one, carries every request of the tab.
              proxy === undefined
                ? { incognito: true, preview: visible, ttl_ms: ttlMs }
                : { incognito: true, preview: visible, proxy, ttl_ms: ttlMs },
              // The first tab launches Chromium, which takes longer than a call usually waits.
              { timeout: 90_000 }
            ).pipe(
              Effect.mapError(failed("opening a private tab")),
              Effect.flatMap(({ session_id, error }) =>
                error === undefined || error === null
                  ? opened(session_id, visible, ttlMs)
                  : Effect.fail(new BrowserFailed({ reason: error }))
              ),
              // No tab was opened. A start that comes once Chromium is gone launches a new one.
              Effect.retry({
                schedule: Schedule.spaced("1 second"),
                times: 1,
                while: ({ reason }) => reason.includes(CLOSING),
              }),
              provide
            ),
            ({ release }) => release
          ).pipe(Effect.map((resource) => resource.tab)),
      });
    })
  );
