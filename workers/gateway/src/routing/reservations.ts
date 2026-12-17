import { randomUUID } from "node:crypto";

import { select } from "pool-routing";
import type { Route, Snapshot, Window } from "pool-routing";

import { digest } from "./store.ts";
import type { State, Hold } from "./store.ts";
import { refusal } from "./types.ts";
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
    return Math.min(...r.windows.map((w) => w.resetAt - now));
  });
  const seconds = Math.ceil(Math.min(...hints) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 1;
};

// The label of the project and the set of active keys can change. A pending
// or settled debit still binds the same provider-wide budget until reset.
const limitIdentity = (w: Window) =>
  JSON.stringify([
    w.bucket,
    w.kind,
    w.unit,
    w.limit,
    w.cadence,
    w.timeZone,
    w.cadence === "fixed" ? w.periodMs : null,
  ]);

const compatibleBudget = (state: State, route: Route, now: number) => {
  const { provider, windows } = route;
  const shared = windows.filter((w) => w.shared);
  if (
    !(
      (route.quotaScope?.trim().length ?? 0) > 0 &&
      shared.some((w) => w.kind === "rate") &&
      shared.some((w) => w.kind === "spend" && w.unit === "micros") &&
      windows.every(
        (w) => w.cadence !== undefined && (w.timeZone?.trim().length ?? 0) > 0
      )
    )
  ) {
    return false;
  }
  const compatible = (charge: Hold["estimates"][number]) =>
    charge.projectLimit === null ||
    shared.some(
      (w) =>
        limitIdentity(w) === charge.projectLimit &&
        (charge.resetAt <= now || w.resetAt === charge.resetAt)
    );
  return (
    state.active.every(
      (h) => h.provider !== provider || h.estimates.every(compatible)
    ) && state.settled.every((c) => c.provider !== provider || compatible(c))
  );
};

export const reserve = (
  options: RouterOptions,
  state: State,
  now: number,
  routes: readonly Route[],
  request: Request,
  attempt: 1 | 2
) => {
  const [first] = routes;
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
  const pin =
    sessionId !== undefined && sessionId.length > 0
      ? digest(options, "session", principal.caller, provider, model, sessionId)
      : null;
  const view = snapshot(state);
  const route = select({
    // Never spend against a reading older than one that already reconciled a debit.
    routes: routes.filter(
      (r) =>
        (!metered || compatibleBudget(state, r, now)) &&
        r.windows.every(
          (w) =>
            !state.settled.some(
              (c) =>
                c.provider === provider &&
                c.bucket === w.bucket &&
                (c.metered !== metered || c.observedAt > w.observedAt)
            )
        )
    ),
    now,
    maxAgeMs: options.maxAgeMs,
    estimate,
    snapshot: view,
    pin: state.pins.find((p) => p.key === pin)?.account,
  });
  if (!route) {
    return refusal("capacity", delay(routes, view, now));
  }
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
    estimates: route.windows.map((w) => ({
      bucket: w.bucket,
      projectLimit: metered && w.shared ? limitIdentity(w) : null,
      observedAt: w.observedAt,
      metered,
      unit: w.unit,
      resetAt: w.resetAt,
      amount: estimate[w.unit] ?? 0,
    })),
  };
  const pins =
    pin === null
      ? state.pins
      : [
          ...state.pins.filter((p) => p.key !== pin),
          { key: pin, account, until: now + options.pinMs },
        ];
  const settled = state.settled.filter(
    (c) =>
      !c.metered ||
      c.provider !== provider ||
      !route.windows.some(
        (w) => w.bucket === c.bucket && c.settledAt < w.resetAt - w.periodMs
      )
  );
  return {
    ticket,
    state: { ...state, pins, settled, active: [...state.active, hold] },
  };
};

const chargeKey = ({
  provider,
  bucket,
  unit,
  metered,
  resetAt,
  settledAt,
}: State["settled"][number]) =>
  JSON.stringify([
    provider,
    bucket,
    unit,
    metered,
    metered ? resetAt : null,
    metered && settledAt >= resetAt,
  ]);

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
    for (const {
      amount,
      bucket,
      projectLimit,
      resetAt,
      observedAt,
      unit,
      metered,
    } of estimates) {
      const actual =
        outcome.kind === "completed" ? outcome.actual?.[unit] : undefined;
      const debit =
        actual !== undefined && Number.isSafeInteger(actual) && actual >= 0
          ? actual
          : amount;
      const key = chargeKey({
        projectLimit,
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
        projectLimit,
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

/** Replacement accounts for uncertain work, without keeping a caller or credential
 * attached to it. Only a newer provider observation clears the estimate. */
export const recover = (state: State, now: number, generation: number): State =>
  state.generation === generation
    ? state
    : {
        ...state,
        generation,
        active: [],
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
      pins: state.pins.filter((p) => p.key !== pin || p.account !== account),
      cooldowns: [
        ...state.cooldowns.filter((c) => !same(c)),
        { account, provider, retryAt },
      ],
    };
  }
  const pins = state.pins.map((p) =>
    p.key === pin && p.account === account ? { ...p, until: now + pinMs } : p
  );
  return {
    ...state,
    active,
    pins,
    settled: settle(state.settled, [hold], now, outcome),
  };
};
