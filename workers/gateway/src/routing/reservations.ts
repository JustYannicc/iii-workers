import { randomUUID } from "node:crypto";

import { select, validWindowReadings } from "pool-routing";
import type { Route, Selection, Snapshot } from "pool-routing";

import { accountLimit, constrained } from "./account-limit.ts";
import { binding, expires, validMeter } from "./budgets.ts";
import { fallbackRoute, lastResort } from "./claude-fallback.ts";
import { digest } from "./store.ts";
import type { State, Hold } from "./store.ts";
import { refusal, RoutingError } from "./types.ts";
import type { Outcome, Request, RouterOptions, Ticket } from "./types.ts";

export const snapshot = (state: State): Snapshot => {
  const streams = new Map<
    string,
    { provider: string; account: string; count: number; retryAt: number }
  >();
  const charges: Snapshot["charges"][number][] = state.settled.map(
    ({ provider, bucket, amount, resetAt, settledAt, unit, metered }) => ({
      unit,
      metered,
      provider,
      bucket,
      amount,
      resetAt,
      settledAt,
    })
  );
  for (const { provider, account, retryAt } of state.cooldowns) {
    streams.set(JSON.stringify([provider, account]), {
      provider,
      account,
      count: 0,
      retryAt,
    });
  }
  for (const { provider, account, estimates } of state.active) {
    const key = JSON.stringify([provider, account]);
    const stream = streams.get(key) ?? {
      provider,
      account,
      count: 0,
      retryAt: 0,
    };
    stream.count += 1;
    streams.set(key, stream);
    for (const { bucket, amount, resetAt, unit, metered } of estimates) {
      charges.push({
        provider,
        bucket,
        amount,
        resetAt,
        unit,
        metered,
        settledAt: null,
      });
    }
  }
  return { streams: [...streams.values()], charges };
};

const delay = (routes: readonly Route[], view: Snapshot, now: number) => {
  const hints = routes.map((r) => {
    const stream = view.streams.find(
      (s) => s.provider === r.provider && s.account === r.account
    );
    if (stream && stream.retryAt > now) {
      return stream.retryAt - now;
    }
    if (
      !r.healthy ||
      !r.connected ||
      !r.windows.length ||
      (stream && stream.count >= r.maxStreams)
    ) {
      return 1000;
    }
    return Math.min(
      ...r.windows.map((w) => (w.resetAt === null ? 1000 : w.resetAt - now))
    );
  });
  const seconds = Math.ceil(Math.min(...hints) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 1;
};

/** Bind the requested spelling and exact restriction to this hold. A newly
 * unrestricted slot must not silently substitute for a restricted one. */
export const authorizationDigest = (
  options: RouterOptions,
  route: Route,
  requested: string,
  fallback = false
) => {
  const scope = route.restriction;
  return digest(
    options,
    fallback
      ? JSON.stringify([
          "claude-fallback",
          route.windows.map((w) => w.bucket).toSorted(),
        ])
      : "dispatch",
    requested,
    route.billing,
    JSON.stringify(
      scope === null
        ? null
        : [
            scope.organization,
            scope.workspace,
            scope.project,
            scope.product,
            scope.group,
            scope.expiresAt,
          ]
    )
  );
};

// An older balance may predate usage already folded into a newer reading.
// Compare every participant in a shared bucket before excluding this ticket
// from the spendable calculation. An active sibling may have seen a lower balance.
export const currentReadings = (route: Route, state: State) => {
  const metered = route.billing === "metered";
  if (metered && !validMeter(route)) {
    return false;
  }
  return route.windows.every((window) => {
    const newer = (charge: Hold["estimates"][number]) =>
      charge.bucket === window.bucket &&
      (charge.metered !== metered || charge.observedAt > window.observedAt);
    return (
      !state.settled.some(
        (charge) => charge.provider === route.provider && newer(charge)
      ) &&
      !state.active.some(
        (hold) => hold.provider === route.provider && hold.estimates.some(newer)
      )
    );
  });
};

export const chooseRoute = (selection: Selection) => {
  const ordinary = select(selection);
  if (ordinary) {
    return { route: ordinary, full: ordinary, fallback: false };
  }
  const candidate = lastResort(selection);
  return candidate && { ...candidate, fallback: true };
};

// Only diagnose a refusal after normal and last-resort selection failed.
// A cooldown or a full stream count independently rules the slot out.
export const unavailableReading = (
  route: Route,
  state: State,
  now: number,
  maxAgeMs: number,
  blocked: boolean,
  heldId?: string
) => {
  if (route.billing !== "quota" || route.inactive === true) {
    return false;
  }
  const same = (slot: { account: string; provider: string }) =>
    slot.provider === route.provider && slot.account === route.account;
  if (
    state.cooldowns.some((c) => same(c) && c.retryAt > now) ||
    state.active.filter((h) => h.id !== heldId && same(h)).length >=
      route.maxStreams
  ) {
    return false;
  }
  const fresh = (at: number) => at > 0 && at <= now && now - at <= maxAgeMs;
  return (
    blocked ||
    !route.connected ||
    !route.healthy ||
    !fresh(route.observedAt) ||
    !route.windows.some((w) => w.kind === "quota") ||
    new Set(route.windows.map((w) => w.bucket)).size !== route.windows.length ||
    !validWindowReadings(route, { now, maxAgeMs }) ||
    !currentReadings(route, state)
  );
};

export const unreadable = (renewing = false) =>
  new RoutingError({
    reason: "capacity",
    inventory: renewing ? "renewing" : "unreadable",
    retryAfterSeconds: 5,
  });

export const dispatchLimit = (
  route: Route,
  state: State,
  hold: Hold,
  now: number
) =>
  constrained(
    route,
    snapshot({
      ...state,
      active: state.active.filter((h) => h.id !== hold.id),
    }),
    now,
    hold
  );

const selectionFailure = (
  routes: readonly Route[],
  excluded: readonly Route[],
  state: State,
  now: number,
  maxAgeMs: number,
  attempt: 1 | 2,
  view: Snapshot,
  estimate: Request["estimate"]
) => {
  if (
    attempt === 1 &&
    (excluded.some((r) => unavailableReading(r, state, now, maxAgeMs, true)) ||
      routes.some((r) => unavailableReading(r, state, now, maxAgeMs, false)))
  ) {
    return unreadable();
  }
  const seconds = delay(routes.length ? routes : excluded, view, now);
  // An excluded account can supply a retry delay, never demand evidence.
  return attempt === 1 &&
    routes.length > 0 &&
    routes.every((r) => constrained(r, view, now, { estimate }))
    ? accountLimit(seconds)
    : refusal("capacity", seconds);
};

export const reserve = (
  options: RouterOptions,
  state: State,
  now: number,
  routes: readonly Route[],
  request: Request,
  attempt: 1 | 2,
  previous: string | null = null,
  excluded: readonly Route[] = [],
  // The account this turn leaves only while its sign-in is renewed.
  renewing?: string
) => {
  const first = routes[0] ?? excluded[0];
  if (!first) {
    return refusal("model_unavailable");
  }
  const { principal, estimate, sessionId } = request;
  const caller = digest(options, "caller", principal.caller);
  const credential = digest(options, "credential", principal.credential);
  const team = digest(options, "team", principal.team);
  if (
    state.active.filter(
      (h) => h.caller === caller || h.credential === credential
    ).length >= principal.maxConcurrent
  ) {
    return refusal("capacity");
  }
  const { provider, model } = first;
  const metered = first.billing === "metered";
  if (
    metered !== (request.metered === true) ||
    (metered &&
      (attempt !== 1 ||
        request.provider !== provider ||
        request.model !== model))
  ) {
    return refusal("model_unavailable");
  }
  const affinity =
    sessionId !== undefined && sessionId.length > 0
      ? digest(options, "session", principal.caller, provider, model, sessionId)
      : null;
  const view = snapshot(state);
  // A live attempt keeps its provisional binding for settlement even
  // after the preference has expired for subsequent requests.
  const pinned = state.pins.find(
    (p) => p.key === affinity && p.until > now
  )?.account;
  const selection = {
    routes: routes.filter((candidate) => currentReadings(candidate, state)),
    now,
    maxAgeMs: options.maxAgeMs,
    estimate,
    snapshot: view,
    pin: pinned,
  };
  const chosen = chooseRoute(selection);
  if (!chosen) {
    return selectionFailure(
      routes,
      excluded,
      state,
      now,
      options.maxAgeMs,
      attempt,
      view,
      estimate
    );
  }
  const { route, full, fallback } = chosen;
  // The conversation still belongs to an account that is back in a moment.
  const away = pinned !== undefined && pinned === renewing;
  const pin = fallback || away ? null : affinity;
  const { account } = route;
  const id = randomUUID();
  const ticket: Ticket = {
    provider,
    model,
    account,
    id,
    attempt,
    peakStreams: state.active.filter((h) => h.team === team).length + 1,
  };
  const hold: Hold = {
    provider,
    model,
    account,
    id,
    attempt,
    caller,
    credential,
    team,
    pin,
    ...(fallback && {
      lastResort: {
        previous,
        scope: authorizationDigest(options, full, request.model),
      },
    }),
    authorization: authorizationDigest(options, full, request.model, fallback),
    qualified: request.provider !== undefined,
    estimates: route.windows.map((w) => ({
      bucket: w.bucket,
      meter: metered ? binding(account, w) : null,
      observedAt: w.observedAt,
      metered,
      unit: w.unit,
      // The private store requires an integer. Zero means undated here
      // only. Quota holds reconcile by observation, never by this field.
      resetAt: w.resetAt ?? 0,
      amount: estimate[w.unit] ?? 0,
    })),
  };
  const pins =
    pin === null
      ? state.pins
      : [
          // Newest first. Keep the prior binding until this attempt is known
          // to have reached dispatch, including overlapping turns on one pin.
          { key: pin, account, until: now + options.pinMs, pending: id },
          ...state.pins,
        ];
  const settled = state.settled.filter(
    (c) =>
      !c.metered ||
      c.provider !== provider ||
      !route.windows.some(
        (w) =>
          w.bucket === c.bucket &&
          w.resetAt !== null &&
          c.settledAt < w.resetAt - w.periodMs
      )
  );
  return {
    ticket,
    state: { ...state, pins, settled, active: [...state.active, hold] },
  };
};

/** Revalidate just this account without counting the ticket twice. */
export const reservationValid = (
  route: Route,
  hold: Hold,
  state: State,
  now: number,
  maxAgeMs: number,
  alternatives: readonly Route[] = []
) => {
  const input = {
    now,
    maxAgeMs,
    estimate: Object.fromEntries(hold.estimates.map((e) => [e.unit, e.amount])),
    snapshot: snapshot({
      ...state,
      active: state.active.filter((h) => h.id !== hold.id),
    }),
  };
  if (!currentReadings(route, state)) {
    return false;
  }
  const checked = hold.lastResort ? fallbackRoute(route, input) : route;
  if (
    !checked ||
    checked.windows.length !== hold.estimates.length ||
    !checked.windows.every((w) =>
      hold.estimates.some(
        (e) =>
          e.bucket === w.bucket &&
          e.unit === w.unit &&
          e.observedAt <= w.observedAt
      )
    )
  ) {
    return false;
  }
  if (hold.lastResort) {
    // Never swap a committed hold. If a normal route has reopened,
    // refuse this exception before it can leave the Gateway.
    return !select({
      ...input,
      routes: alternatives.filter((r) => currentReadings(r, state)),
    });
  }
  return select({ ...input, routes: [route] }) !== undefined;
};

const chargeKey = ({
  provider,
  bucket,
  unit,
  metered,
  resetAt,
}: State["settled"][number]) =>
  JSON.stringify([provider, bucket, unit, metered, metered ? resetAt : null]);

// One anonymous adjustment per bucket and billing period. Fold overlapping completions together
// until a provider observation covers the entire adjustment. If a reading
// falls between completions, double-count conservatively until the next one.
const settle = (
  previous: State["settled"],
  holds: readonly Hold[],
  now: number,
  outcome: Outcome
) => {
  const totals = new Map(previous.map((c) => [chargeKey(c), c]));
  for (const { provider, estimates } of holds) {
    for (const estimate of estimates) {
      const { amount, bucket, meter, observedAt, unit, metered } = estimate;
      const resetAt = expires(estimate, now);
      const actual =
        outcome.kind === "completed" ? outcome.actual?.[unit] : undefined;
      const debit =
        actual !== undefined && Number.isSafeInteger(actual) && actual >= 0
          ? actual
          : amount;
      const key = chargeKey({
        meter,
        provider,
        bucket,
        unit,
        metered,
        amount,
        observedAt,
        resetAt,
        settledAt: now,
      });
      const old = totals.get(key);
      const outstanding =
        old && (metered || old.settledAt >= observedAt) ? old.amount : 0;
      totals.set(key, {
        meter,
        unit,
        metered,
        bucket,
        provider,
        resetAt: Math.max(resetAt, old?.resetAt ?? 0),
        observedAt: Math.max(observedAt, old?.observedAt ?? 0),
        settledAt: now,
        amount: Math.min(Number.MAX_SAFE_INTEGER, outstanding + debit),
      });
    }
  }
  return [...totals.values()];
};

// After a crash any admitted turn might have reached the provider. Keep
// the latest unexpired binding per session without retaining a ticket identifier.
const recoveredPins = (pins: State["pins"], now: number) => {
  const seen = new Set<string>();
  return pins.flatMap(({ key, account, until }) => {
    if (until <= now || seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [{ key, account, until }];
  });
};

/** Replacement accounts for uncertain work, without keeping a caller or credential
 * attached to it. Only a newer provider observation clears the estimate. */
export const recover = (state: State, now: number, generation: number): State =>
  state.generation === generation
    ? state
    : {
        ...state,
        generation,
        active: [],
        pins: recoveredPins(state.pins, now),
        settled: settle(state.settled, state.active, now, {
          kind: "interrupted",
        }),
      };

export const finish = (
  state: State,
  now: number,
  hold: Hold,
  outcome: Outcome,
  pinMs: number
): State => {
  const { provider, account, pin } = hold;
  const active = state.active.filter((h) => h.id !== hold.id);
  if (outcome.kind === "never_dispatched") {
    return {
      ...state,
      active,
      pins: state.pins.filter((p) => p.pending !== hold.id),
    };
  }
  const index = state.pins.findIndex((p) => p.pending === hold.id);
  if (outcome.kind === "rejected") {
    const same = (c: State["cooldowns"][number]) =>
      c.provider === provider && c.account === account;
    // This is an absolute deadline, not a JavaScript timer. Long valid
    // provider delays must never become shorter than a malformed hint.
    const seconds = outcome.retryAfterSeconds;
    const until =
      Number.isSafeInteger(seconds) && seconds >= 0
        ? Math.min(Number.MAX_SAFE_INTEGER, now + Math.max(1, seconds) * 1000)
        : now + 60_000;
    const retryAt = Math.max(state.cooldowns.find(same)?.retryAt ?? 0, until);
    return {
      ...state,
      active,
      // Nothing was sent, so an earlier turn's preference still stands.
      pins: state.pins.filter(
        (p, i) =>
          p.pending !== hold.id &&
          (outcome.unsent === true ||
            index === -1 ||
            i < index ||
            p.key !== pin ||
            p.account !== account)
      ),
      cooldowns: [
        ...state.cooldowns.filter((c) => !same(c)),
        { account, provider, retryAt },
      ],
    };
  }
  // A newer completion already superseded this hold if its pin is gone.
  // Preserve newer provisional bindings, discard only older fallbacks.
  // An error status renews nothing, so an account that only returns errors
  // stops being preferred once its last served turn is older than the pin.
  const failed = outcome.kind === "interrupted" && outcome.failed === true;
  const pins = state.pins.flatMap((p, i) => {
    if (failed) {
      return p.pending === hold.id ? [] : [p];
    }
    if (index === -1 || i < index || p.key !== pin) {
      return [p];
    }
    return i === index ? [{ key: p.key, account, until: now + pinMs }] : [];
  });
  return {
    ...state,
    active,
    pins,
    settled: settle(state.settled, [hold], now, outcome),
  };
};
