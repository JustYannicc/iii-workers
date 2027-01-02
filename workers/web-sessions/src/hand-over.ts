// A one-use sign-in tab whose selected cookies go straight to an operator-listed bridge.
import { randomUUID } from "node:crypto";

import {
  Clock,
  Context,
  Deferred,
  Effect,
  Fiber,
  Layer,
  Option,
  Redacted,
  Result,
  Schema,
} from "effect";
import { asUnit, call, callerName, EvlogLogger, implement } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";

import manifest from "../package.json" with { type: "json" };
import { GUEST, routeOf, siteFor } from "./account-of.ts";
import type { Tab } from "./browser.ts";
import { BrowserFailed } from "./browser.ts";
import {
  handOverCancel,
  handOverOnDone,
  handOverStart,
  handOverStatus,
} from "./contracts.ts";
import { NotAllowed as NotAllowedError, SiteUnavailable } from "./failures.ts";
import type { NotAllowed, RouteUnavailable } from "./failures.ts";
import { openTab, sendToBridge } from "./gate.ts";
import { NextStep } from "./hand-over-contracts.ts";
import type { HandOverEvent, HandOverNext } from "./hand-over-contracts.ts";
import { loginAllowed, vaultName } from "./logins.ts";
import { isHandOverOrigin, Operator } from "./owners.ts";
import { holdsControl, NO_CONTROL, pathMatches, plainPath } from "./rules.ts";
import { settings } from "./settings.ts";
import { watchTab } from "./sign-in-tab.ts";
import type { Site } from "./site-shape.ts";

type HandOverState = HandOverEvent["state"];

interface ValidatedCookieField {
  domain?: string;
  key: string;
  name: string;
}

interface HandOverEventData {
  errcode?: string;
  id: string;
  next?: HandOverNext;
  reason?: string;
  state: HandOverState;
  status?: number;
}

interface SafeHandOverNext {
  type: string;
  step_id?: string;
  user_login_id?: string;
}

interface HandOverRecord {
  readonly cancelled: Deferred.Deferred<true>;
  readonly caller: string;
  errcode?: string;
  expiresAt: number;
  readonly id: string;
  readonly site: string;
  readonly ttlMs: number;
  claimed: boolean;
  fiber?: Fiber.Fiber<void>;
  next?: HandOverNext;
  reason?: string;
  retainUntil: number;
  state: HandOverState;
  status?: number;
  tab?: string;
}

interface HandOverStore {
  readonly records: Map<string, HandOverRecord>;
}

export class HandOvers extends Context.Service<HandOvers, HandOverStore>()(
  "web-sessions/HandOvers"
) {}

/** The process-local store and its finalizer for hand-overs still waiting at shutdown. */
export const handOversLayer = Layer.effect(
  HandOvers,
  Effect.gen(function* handOvers() {
    const records = new Map<string, HandOverRecord>();
    yield* Effect.addFinalizer(() =>
      Effect.forEach(
        [...records.values()].flatMap((record) =>
          record.fiber === undefined ? [] : [record.fiber]
        ),
        (fiber) => Fiber.interrupt(fiber),
        { discard: true }
      )
    );
    return HandOvers.of({ records });
  })
);

interface Pattern {
  readonly origin: string;
  readonly path: string;
}

const siteUrl = (site: Site, value: string): URL | undefined => {
  try {
    const url = new URL(value);
    return site.origins.includes(url.origin) &&
      url.username === "" &&
      url.password === ""
      ? url
      : undefined;
  } catch {
    return undefined;
  }
};

const pathTraversal = (segment: string) =>
  segment === "." ||
  segment === ".." ||
  /^\.{1,2};/u.test(segment) ||
  segment.includes("/") ||
  segment.includes("\\");

/** Encodes each path segment while refusing traversal before and after repeated decoding. */
const encodedPath = (path: string): string | undefined => {
  if (
    !path.startsWith("/") ||
    path.startsWith("//") ||
    /[?#\\]/u.test(path) ||
    !plainPath(path)
  ) {
    return undefined;
  }
  const segments = path.slice(1).split("/");
  const encoded: string[] = [];
  for (const segment of segments) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return undefined;
    }
    let scan = decoded;
    let settled = false;
    for (let depth = 0; depth < 8; depth += 1) {
      if (pathTraversal(scan)) {
        return undefined;
      }
      try {
        const next = decodeURIComponent(scan);
        if (next === scan) {
          settled = true;
          break;
        }
        scan = next;
      } catch {
        settled = true;
        break;
      }
    }
    if (!settled || pathTraversal(scan)) {
      return undefined;
    }
    encoded.push(encodeURIComponent(decoded));
  }
  return `/${encoded.join("/")}`;
};

const donePattern = (site: Site, value: string): Pattern | undefined => {
  const url = siteUrl(site, value);
  if (
    url === undefined ||
    !plainPath(url.pathname) ||
    (url.pathname.includes("**") && !url.pathname.endsWith("/**"))
  ) {
    return undefined;
  }
  return { origin: url.origin, path: url.pathname };
};

const matches = (pattern: Pattern, current: { origin: string; path: string }) =>
  pattern.origin === current.origin && pathMatches(pattern.path, current.path);

const domainFor = (site: Site, domain: string): string | undefined => {
  const normalized = domain.replace(/^\./u, "").toLowerCase();
  if (
    normalized === "" ||
    normalized.endsWith(".") ||
    /[/:?#\s]/u.test(normalized) ||
    normalized.includes("..")
  ) {
    return undefined;
  }
  const siteHosts = site.origins.map((origin) =>
    new URL(origin).hostname.toLowerCase()
  );
  return siteHosts.some(
    (host) => host === normalized || host.endsWith(`.${normalized}`)
  )
    ? normalized
    : undefined;
};

const refuse = (site: string, reason: string) =>
  Effect.fail(new NotAllowedError({ reason, site }));

const safeOriginFor = (caller: string, origin: string, site: string) =>
  isHandOverOrigin(origin)
    ? Effect.gen(function* allowed() {
        const operator = yield* Operator;
        if (!(operator.handOver[caller] ?? []).includes(origin)) {
          return yield* refuse(
            site,
            `the operator has not listed this origin for ${caller} in WEB_SESSIONS_HAND_OVER`
          );
        }
      })
    : refuse(
        site,
        "to.origin must be an HTTPS origin or HTTP on a loopback host"
      );

const destinationUrl = (
  origin: string,
  path: string,
  query: Readonly<Record<string, string>> | undefined
): URL | undefined => {
  const encoded = encodedPath(path);
  if (encoded === undefined) {
    return undefined;
  }
  const target = new URL(origin);
  target.pathname = encoded;
  target.search = new URLSearchParams(Object.entries(query ?? {})).toString();
  return target;
};

const validatedFields = (
  site: Site,
  fields: (typeof handOverStart.input.Type)["fields"]
) => {
  const names = new Set<string>();
  const validated: {
    readonly domain?: string;
    readonly key: string;
    readonly name: string;
  }[] = [];
  for (const field of fields) {
    if (field.from !== "cookie") {
      return { error: `field ${field.name}: this source is not supported yet` };
    }
    if (field.name.trim() === "" || field.key.trim() === "") {
      return { error: "cookie field names and keys must not be empty" };
    }
    if (names.has(field.name)) {
      return { error: "cookie field names must be distinct" };
    }
    names.add(field.name);
    const domain =
      field.domain === undefined ? undefined : domainFor(site, field.domain);
    if (field.domain !== undefined && domain === undefined) {
      return {
        error: `field ${field.name}: domain must match one of the site's origins`,
      };
    }
    const validatedField: ValidatedCookieField = {
      key: field.key,
      name: field.name,
    };
    if (domain !== undefined) {
      validatedField.domain = domain;
    }
    validated.push(validatedField);
  }
  return { fields: validated };
};

const secretValue = (site: Site, account: string, ref: string) => {
  const name = vaultName(ref);
  if (
    name === undefined ||
    !/^[a-z_][a-z\d_.-]{0,127}$/iu.test(ref.slice("secret://".length))
  ) {
    return refuse(site.id, "auth must be a secret://NAME reference");
  }
  if (name.startsWith(manifest.name.toLowerCase())) {
    return refuse(
      site.id,
      "auth cannot name a secret web-sessions keeps for itself"
    );
  }
  return Effect.gen(function* resolve() {
    yield* loginAllowed(site, account, { password: ref, username: ref }, true);
    const bearer = yield* resolveSecret(ref).pipe(
      Effect.mapError(
        ({ code }) =>
          new SiteUnavailable({
            kind: [
              "SECRET_NOT_FOUND",
              "SECRET_FORBIDDEN",
              "INVALID_REFERENCE",
            ].includes(code)
              ? "setup"
              : "temporary",
            reason: "the bridge credential could not be resolved",
            site: site.id,
          })
      )
    );
    return Redacted.value(bearer);
  });
};

const scrub = (text: string, secrets: readonly string[]) => {
  let safe = text;
  for (const secret of secrets) {
    if (secret !== "") {
      safe = safe.split(secret).join("[withheld]");
    }
  }
  return safe;
};

const containsSecret = (text: string, secrets: readonly string[]) =>
  secrets.some((secret) => secret !== "" && text.includes(secret));

const ErrorAnswer = Schema.Struct({
  errcode: Schema.String,
  error: Schema.String,
});

const eventOf = (record: HandOverRecord): HandOverEvent => {
  const event: HandOverEventData = { id: record.id, state: record.state };
  if (record.errcode !== undefined) {
    event.errcode = record.errcode;
  }
  if (record.next !== undefined) {
    event.next = record.next;
  }
  if (record.reason !== undefined) {
    event.reason = record.reason;
  }
  if (record.status !== undefined) {
    event.status = record.status;
  }
  return event;
};

const transition = (
  record: HandOverRecord,
  next: {
    readonly errcode?: string;
    readonly next?: HandOverNext;
    readonly reason?: string;
    readonly state: Exclude<HandOverState, "waiting">;
    readonly status?: number;
  },
  allowClaimed = true
) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      if (record.state !== "waiting" || (record.claimed && !allowClaimed)) {
        return false;
      }
      record.state = next.state;
      if (next.reason === undefined) {
        delete record.reason;
      } else {
        record.reason = next.reason;
      }
      if (next.errcode === undefined) {
        delete record.errcode;
      } else {
        record.errcode = next.errcode;
      }
      if (next.status === undefined) {
        delete record.status;
      } else {
        record.status = next.status;
      }
      if (next.next === undefined) {
        delete record.next;
      } else {
        record.next = next.next;
      }
      record.retainUntil = now + record.ttlMs;
      return true;
    }),
    Effect.flatMap((changed) =>
      changed && record.tab !== undefined
        ? call(handOverOnDone, eventOf(record)).pipe(
            Effect.ignore,
            Effect.as(true)
          )
        : Effect.succeed(changed)
    )
  );

const resultOf = (record: HandOverRecord): HandOverEvent => eventOf(record);

const prune = (records: Map<string, HandOverRecord>, now: number) => {
  for (const [id, record] of records) {
    if (record.state !== "waiting" && record.retainUntil <= now) {
      records.delete(id);
    }
  }
};

const ownerOnly = (record: HandOverRecord | undefined) =>
  Effect.gen(function* check() {
    const caller = yield* callerName;
    return record !== undefined && caller === record.caller
      ? record
      : yield* new NotAllowedError({
          reason: "only the worker that started this hand-over may use it",
          site: record?.site ?? "web-sessions",
        });
  });

const currentCookieDomain = (domain: string | undefined, currentHost: string) =>
  (domain ?? currentHost).replace(/^\./u, "").toLowerCase();

const cookiesFor = (
  site: Site,
  currentHost: string,
  cookies: readonly {
    readonly domain?: string;
    readonly name: string;
    readonly value: string;
  }[],
  fields: readonly {
    readonly domain?: string;
    readonly key: string;
    readonly name: string;
  }[]
) => {
  const siteHosts = site.origins.map((origin) =>
    new URL(origin).hostname.toLowerCase()
  );
  const payload: [string, string][] = [];
  const missing: string[] = [];
  for (const field of fields) {
    const found = cookies.filter((cookie) => {
      const cookieDomain = currentCookieDomain(cookie.domain, currentHost);
      const onSite = siteHosts.some(
        (host) => host === cookieDomain || host.endsWith(`.${cookieDomain}`)
      );
      return (
        onSite &&
        cookie.name === field.key &&
        (field.domain === undefined || cookieDomain === field.domain)
      );
    });
    const [one, ...more] = found;
    if (one === undefined || more.length > 0) {
      missing.push(field.name);
    } else {
      payload.push([field.name, one.value]);
    }
  }
  return { missing, payload: Object.fromEntries(payload) };
};

const matchesDone = (tab: Tab, pattern: Pattern, site: string) =>
  tab.probe({}).pipe(
    Effect.mapError(
      () =>
        new SiteUnavailable({
          kind: "temporary",
          reason: "the tab's address could not be checked",
          site,
        })
    ),
    Effect.map((current) => ({
      matched: matches(pattern, current),
      origin: current.origin,
      path: current.path,
    }))
  );

/**
 * A look that fails ends nothing by itself: the page can be on its way, or hold a login the person is
 * about to send. Only a tab that is closed, or that nobody here may look at any more, does.
 */
const waitForDone = (tab: Tab, pattern: Pattern, site: string) =>
  Effect.gen(function* wait() {
    const watched = watchTab(tab);
    while (true) {
      const look = yield* Effect.result(matchesDone(watched, pattern, site));
      if (Result.isSuccess(look)) {
        if (look.success.matched) {
          return look.success;
        }
      } else if ((yield* watched.status) !== "open") {
        return yield* look.failure;
      }
      yield* Effect.sleep(500);
    }
  });

type HandOverFailure = NotAllowed | RouteUnavailable | SiteUnavailable;
type StartReady = Deferred.Deferred<
  | { readonly failure: HandOverFailure; readonly tag: "failed" }
  | { readonly tab: string; readonly tag: "opened" }
>;

interface HandOverArgs {
  readonly account: string;
  readonly bearer: string;
  readonly cancelled: Deferred.Deferred<true>;
  readonly destination: URL;
  readonly done: Pattern;
  readonly fields: readonly {
    readonly domain?: string;
    readonly key: string;
    readonly name: string;
  }[];
  readonly ready: StartReady;
  readonly record: HandOverRecord;
  readonly signInUrl: string;
  readonly site: Site;
}

interface SubmissionArgs extends HandOverArgs {
  readonly tab: Tab;
}

interface DoneLocation {
  readonly origin: string;
  readonly path: string;
}

type WaitOutcome =
  | { readonly tag: "cancelled" }
  | { readonly tag: "expired" }
  | { readonly current: DoneLocation; readonly tag: "done" };

const startFailure = (
  record: HandOverRecord,
  ready: StartReady,
  failure: HandOverFailure
) =>
  Effect.gen(function* failed() {
    yield* Deferred.succeed(ready, { failure, tag: "failed" });
    yield* transition(record, {
      reason: "the private tab could not be opened",
      state: "refused",
    });
  });

const waitForOutcome = (
  args: SubmissionArgs
): Effect.Effect<WaitOutcome, SiteUnavailable> =>
  Effect.gen(function* wait() {
    const remainingMs = Math.max(
      0,
      args.record.expiresAt - (yield* Clock.currentTimeMillis)
    );
    return yield* Effect.raceFirst(
      waitForDone(args.tab, args.done, args.site.id).pipe(
        Effect.map((current) => ({ current, tag: "done" as const }))
      ),
      Effect.raceFirst(
        Deferred.await(args.cancelled).pipe(
          Effect.as({ tag: "cancelled" as const })
        ),
        Effect.sleep(remainingMs).pipe(Effect.as({ tag: "expired" as const }))
      )
    );
  });

const claimSubmission = (record: HandOverRecord) =>
  Clock.currentTimeMillis.pipe(
    Effect.map((now) => {
      if (
        record.state !== "waiting" ||
        record.claimed ||
        now >= record.expiresAt
      ) {
        return false;
      }
      record.claimed = true;
      return true;
    })
  );

const readSelectedCookies = (args: SubmissionArgs, before: DoneLocation) =>
  Effect.gen(function* read() {
    if (
      !args.site.origins.includes(before.origin) ||
      !matches(args.done, before)
    ) {
      yield* transition(args.record, {
        reason: "the tab left the site's sign-in page before cookies were read",
        state: "refused",
      });
      return;
    }
    const cookies = yield* args.tab.cookies.pipe(
      Effect.mapError(
        () =>
          new SiteUnavailable({
            kind: "temporary",
            reason: "the tab's cookies could not be read",
            site: args.site.id,
          })
      )
    );
    const after = yield* args.tab.probe({}).pipe(
      Effect.mapError(
        () =>
          new SiteUnavailable({
            kind: "temporary",
            reason: "the tab's address could not be checked",
            site: args.site.id,
          })
      )
    );
    if (
      after.origin !== before.origin ||
      after.path !== before.path ||
      !args.site.origins.includes(after.origin) ||
      !matches(args.done, after)
    ) {
      yield* transition(args.record, {
        reason: "the tab left the site's sign-in page before cookies were sent",
        state: "refused",
      });
      return;
    }
    return {
      ...cookiesFor(
        args.site,
        new URL(after.origin).hostname.toLowerCase(),
        cookies,
        args.fields
      ),
      secrets: cookies.map((cookie) => cookie.value),
    };
  });

const receiveBridgeAnswer = (
  record: HandOverRecord,
  answer: {
    readonly body: Schema.Json;
    readonly notJson: boolean;
    readonly status: number;
    readonly tooLarge: boolean;
  },
  secrets: readonly string[]
) =>
  Effect.gen(function* receive() {
    const bridgeError = Schema.decodeUnknownOption(ErrorAnswer)(answer.body);
    if (Option.isSome(bridgeError)) {
      const errcode =
        /^[A-Z][A-Z0-9_]{0,63}$(?![\s\S])/u.test(bridgeError.value.errcode) &&
        !containsSecret(bridgeError.value.errcode, secrets)
          ? bridgeError.value.errcode
          : undefined;
      const refusal = {
        reason: `the bridge refused the sign-in (HTTP ${answer.status})`,
        state: "refused",
        status: answer.status,
      } as const;
      yield* transition(
        record,
        errcode === undefined ? refusal : { ...refusal, errcode }
      );
      return;
    }
    if (answer.status < 200 || answer.status >= 300) {
      yield* transition(record, {
        reason: `the bridge refused the sign-in (HTTP ${answer.status})`,
        state: "refused",
        status: answer.status,
      });
      return;
    }
    if (answer.notJson || answer.tooLarge) {
      yield* transition(record, {
        reason: "the bridge's answer was not a step",
        state: "refused",
        status: answer.status,
      });
      return;
    }
    const decoded = Schema.decodeUnknownOption(NextStep)(answer.body);
    if (Option.isNone(decoded)) {
      yield* transition(record, {
        reason: "the bridge's answer was not a step",
        state: "refused",
        status: answer.status,
      });
      return;
    }
    const nextValues = [
      decoded.value.type,
      decoded.value.step_id,
      decoded.value.user_login_id,
      decoded.value.complete?.user_login_id,
    ].filter((value): value is string => value !== undefined);
    if (nextValues.some((value) => containsSecret(value, secrets))) {
      yield* transition(record, {
        reason: "the bridge's answer was not a step",
        state: "refused",
        status: answer.status,
      });
      return;
    }
    const safeNext: SafeHandOverNext = {
      type: decoded.value.type,
    };
    if (decoded.value.step_id !== undefined) {
      safeNext.step_id = decoded.value.step_id;
    }
    // bridgev2 removes a completed process before a caller can read its step again.
    const login =
      decoded.value.complete?.user_login_id ?? decoded.value.user_login_id;
    if (login !== undefined) {
      safeNext.user_login_id = login;
    }
    yield* transition(record, {
      next: safeNext,
      state: "submitted",
      status: answer.status,
    });
  });

const submitAtDone = (args: SubmissionArgs, before: DoneLocation) =>
  Effect.gen(function* submit() {
    const claimed = yield* claimSubmission(args.record);
    if (!claimed) {
      if (args.record.state === "waiting") {
        yield* transition(args.record, { state: "expired" }, false);
      }
      return;
    }
    const selected = yield* readSelectedCookies(args, before);
    if (selected === undefined) {
      return;
    }
    const secrets = [...selected.secrets, args.bearer];
    if (selected.missing.length > 0) {
      yield* transition(args.record, {
        reason: scrub(
          `missing or ambiguous cookie fields: ${selected.missing.join(", ")}`,
          secrets
        ),
        state: "refused",
      });
      return;
    }
    const sent = yield* Effect.result(
      sendToBridge(
        args.site.id,
        args.destination,
        args.bearer,
        selected.payload
      )
    );
    if (sent._tag === "Failure") {
      yield* transition(args.record, {
        reason: "the bridge could not be reached",
        state: "refused",
      });
      return;
    }
    yield* receiveBridgeAnswer(args.record, sent.success, secrets);
  });

const runHandOver = (args: HandOverArgs) =>
  Effect.scoped(
    Effect.gen(function* handOver() {
      const tab = yield* openTab(args.site, args.account, {
        ttlMs: args.record.ttlMs,
        visible: true,
      }).pipe(
        Effect.mapError((failure) =>
          failure instanceof BrowserFailed
            ? new SiteUnavailable({
                kind: "temporary",
                reason: "the private tab could not be opened",
                site: args.site.id,
              })
            : failure
        )
      );
      args.record.tab = tab.id;
      args.record.expiresAt = yield* Clock.currentTimeMillis.pipe(
        Effect.map((now) => now + args.record.ttlMs)
      );
      yield* tab.go(args.signInUrl).pipe(
        Effect.mapError(
          () =>
            new SiteUnavailable({
              kind: "temporary",
              reason: "the sign-in page could not be opened",
              site: args.site.id,
            })
        )
      );
      yield* Deferred.succeed(args.ready, { tab: tab.id, tag: "opened" });

      const submissionArgs: SubmissionArgs = { ...args, tab };
      yield* Effect.gen(function* waitAndSubmit() {
        const outcome = yield* waitForOutcome(submissionArgs);
        if (outcome.tag === "cancelled") {
          return;
        }
        if (outcome.tag === "expired") {
          yield* transition(args.record, { state: "expired" }, false);
          return;
        }
        yield* submitAtDone(submissionArgs, outcome.current);
      }).pipe(
        Effect.catchCause(() =>
          transition(args.record, {
            reason: "the hand-over could not be completed",
            state: "refused",
          }).pipe(Effect.asVoid)
        )
      );
    })
  );

export const handOverOnDoneLive = implement(handOverOnDone, (event) =>
  Effect.gen(function* announce() {
    const caller = yield* callerName;
    return caller === manifest.name
      ? event
      : yield* new NotAllowedError({
          reason: "only web-sessions announces hand-over events",
          site: "web-sessions",
        });
  })
);

export const startHandOver = (input: typeof handOverStart.input.Type) =>
  Effect.gen(function* start() {
    const site = yield* siteFor(input.site, "site");
    const caller = yield* callerName;
    if (caller === undefined) {
      return yield* refuse(
        input.site,
        "this call names no worker; only the worker that owns the site may start a hand-over"
      );
    }
    yield* safeOriginFor(caller, input.to.origin, site.id);
    for (const [name, path] of [
      ["to.path", input.to.path],
      ["sign_in.url", siteUrl(site, input.sign_in.url)?.pathname ?? ""],
      ["sign_in.done", siteUrl(site, input.sign_in.done)?.pathname ?? ""],
    ] as const) {
      if (holdsControl(path)) {
        return yield* refuse(site.id, `${name} ${NO_CONTROL}`);
      }
    }
    const destination = destinationUrl(
      input.to.origin,
      input.to.path,
      input.to.query
    );
    if (destination === undefined) {
      return yield* refuse(
        site.id,
        "to.path must be a path with encoded segments and no query, fragment or dot segment"
      );
    }
    const signInUrl = siteUrl(site, input.sign_in.url);
    if (signInUrl === undefined) {
      return yield* refuse(
        site.id,
        "sign_in.url must use one of the site's origins"
      );
    }
    const done = donePattern(site, input.sign_in.done);
    if (done === undefined) {
      return yield* refuse(
        site.id,
        "sign_in.done must be a URL pattern on one of the site's origins"
      );
    }
    const fieldSet = validatedFields(site, input.fields);
    if ("error" in fieldSet) {
      return yield* refuse(site.id, fieldSet.error);
    }
    const current = yield* settings.get;
    const account = input.account ?? GUEST;
    yield* routeOf(site, account, current);
    const bearer = yield* secretValue(site, account, input.auth);
    if (bearer === "") {
      return yield* new SiteUnavailable({
        kind: "setup",
        reason: "the bridge credential is empty",
        site: site.id,
      });
    }

    const ttlMs = current.sign_in_minutes * 60_000;
    const record: HandOverRecord = {
      cancelled: yield* Deferred.make<true>(),
      caller,
      expiresAt: 0,
      id: randomUUID(),
      site: site.id,
      ttlMs,
      claimed: false,
      retainUntil: 0,
      state: "waiting",
    };
    const store = yield* HandOvers;
    prune(store.records, yield* Clock.currentTimeMillis);
    store.records.set(record.id, record);
    const ready = yield* Deferred.make<
      | {
          readonly failure: NotAllowed | RouteUnavailable | SiteUnavailable;
          readonly tag: "failed";
        }
      | { readonly tab: string; readonly tag: "opened" }
    >();
    const background = runHandOver({
      account,
      bearer,
      cancelled: record.cancelled,
      destination,
      done,
      fields: fieldSet.fields,
      ready,
      record,
      signInUrl: signInUrl.href,
      site,
    }).pipe(
      Effect.matchEffect({
        onFailure: (failure) => startFailure(record, ready, failure),
        onSuccess: () => Effect.void,
      }),
      Effect.catchCause(() =>
        Effect.gen(function* defect() {
          yield* Deferred.succeed(ready, {
            failure: new SiteUnavailable({
              kind: "temporary",
              reason: "the private tab could not be opened",
              site: site.id,
            }),
            tag: "failed",
          });
          yield* transition(record, {
            reason: "the hand-over could not be completed",
            state: "refused",
          });
        })
      )
    );
    // Its own wide event: this call's is emitted when it answers, while the hand-over runs on.
    record.fiber = yield* Effect.forkDetach(
      background.pipe(
        asUnit(`${handOverStart.id}#run`, {
          web: { hand_over: { id: record.id, site: site.id } },
        })
      )
    );
    const opened = yield* Deferred.await(ready);
    if (opened.tag === "failed") {
      return yield* Effect.fail(opened.failure);
    }
    const log = yield* EvlogLogger;
    log.set({ web: { hand_over: { id: record.id, site: site.id } } });
    return { id: record.id, tab: opened.tab };
  });

export const handOverStartLive = implement(handOverStart, startHandOver);

export const readHandOver = ({ id }: typeof handOverStatus.input.Type) =>
  Effect.gen(function* status() {
    const store = yield* HandOvers;
    prune(store.records, yield* Clock.currentTimeMillis);
    const record = yield* ownerOnly(store.records.get(id));
    const log = yield* EvlogLogger;
    log.set({ web: { hand_over: { id, state: record.state } } });
    return resultOf(record);
  });

export const handOverStatusLive = implement(handOverStatus, readHandOver);

export const cancelHandOver = ({ id }: typeof handOverCancel.input.Type) =>
  Effect.gen(function* cancel() {
    const store = yield* HandOvers;
    prune(store.records, yield* Clock.currentTimeMillis);
    const record = yield* ownerOnly(store.records.get(id));
    const cancelled = yield* transition(record, { state: "cancelled" }, false);
    if (cancelled) {
      yield* Deferred.succeed(record.cancelled, true);
      if (record.fiber !== undefined) {
        yield* Fiber.interrupt(record.fiber);
      }
    }
    const log = yield* EvlogLogger;
    log.set({ web: { hand_over: { cancelled, id } } });
    return { cancelled };
  });

export const handOverCancelLive = implement(handOverCancel, cancelHandOver);
