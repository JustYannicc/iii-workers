import { isDeepStrictEqual } from "node:util";

import { Clock, Deferred, Effect, Exit, Fiber } from "effect";
import { SqlClient } from "effect/sql";
import { recordAdminAudit } from "events/admin";
import { consistentBuckets } from "pool-routing";
import type { Route } from "pool-routing";

import { accountLimit } from "./account-limit.ts";
import { compatibleBudget, completeMeter } from "./budgets.ts";
import { fallbackProof } from "./claude-fallback.ts";
import {
  authorized,
  catalog as visible,
  catalogSnapshot,
  matchesInactive,
  resolve,
  sameModel,
  verified,
} from "./policy.ts";
import { fairQueue } from "./queue.ts";
import {
  authorizationDigest,
  dispatchLimit,
  finish as release,
  recover,
  reservationValid,
  reserve,
  snapshot,
  unavailableReading,
  unreadable,
} from "./reservations.ts";
import { digest, guarded, makeStore } from "./store.ts";
import type { Hold, State } from "./store.ts";
import type { CommitObserver } from "./transaction.ts";
import { RoutingError, anyProvider, blocks, refusal } from "./types.ts";
import type {
  Hook,
  Model,
  Outcome,
  Principal,
  Rejection,
  Request,
  RouterOptions,
  Slot,
  Ticket,
} from "./types.ts";

interface InventoryRead {
  readonly result: Deferred.Deferred<readonly Route[], unknown>;
  users: number;
  worker?: Fiber.Fiber<void>;
  ready: boolean;
}

// Subscription and selection are one operation. Even a caller suspended
// before awaiting the answer keeps the same read alive. The last caller
// cancels the worker if the observation hasn't already finished.
export const shareInventory = (source: RouterOptions["inventory"]) => {
  let pending: InventoryRead | undefined;
  let completed: number | undefined;
  const subscribe = Effect.gen(function* subscribeReader() {
    while (pending?.users === 0 && pending.worker) {
      const leaving = pending;
      yield* Fiber.await(pending.worker);
      if (pending === leaving) {
        pending = undefined;
      }
    }
    if (pending) {
      pending.users += 1;
      return pending;
    }
    const batch: InventoryRead = {
      result: Deferred.makeUnsafe(),
      users: 1,
      ready: false,
    };
    pending = batch;
    batch.worker = yield* Effect.forkDetach(
      source.pipe(
        Effect.onExit((exit) =>
          Effect.sync(() => {
            // Clear before waking anyone. A later read must not inherit
            // this one's place in the fair rotation.
            if (pending === batch) {
              pending = undefined;
              if (Exit.isSuccess(exit)) {
                batch.ready = true;
                completed = Date.now();
              }
            }
            Deferred.doneUnsafe(batch.result, exit);
          })
        ),
        Effect.ignoreCause
      ),
      { startImmediately: true, uninterruptible: false }
    );
    return batch;
  });
  const unsubscribe = (batch: InventoryRead) =>
    Effect.suspend(() => {
      batch.users -= 1;
      if (batch.users === 0 && pending === batch && batch.worker) {
        return Fiber.interrupt(batch.worker);
      }
      return Effect.void;
    });
  const join = (selected?: (ready: () => boolean) => void) =>
    Effect.acquireUseRelease(
      subscribe,
      (batch) => {
        selected?.(() => batch.ready);
        return Deferred.await(batch.result);
      },
      unsubscribe
    );
  return { join, read: join(), lastSuccessAt: () => completed };
};

type AdmissionOptions = RouterOptions & {
  readonly joinInventory?: ReturnType<typeof shareInventory>["join"];
};

export {
  RoutingError,
  type Ticket,
  type RouterOptions,
  type Principal,
  type Outcome,
  type Request,
} from "./types.ts";
type Dispatch = (ticket: Ticket, verified: Principal) => Hook;
type Change = Model & { readonly enabled: boolean; readonly revision: number };

// The exclusion wildcard is never a provider of its own.
const wildcardFree = (routes: readonly Route[]) =>
  routes.every((r) => r.provider !== anyProvider);

const validated = (read: RouterOptions["inventory"]) =>
  guarded(
    read.pipe(
      Effect.flatMap((routes) =>
        wildcardFree(routes)
          ? Effect.succeed(routes)
          : Effect.fail(refusal("unavailable"))
      )
    )
  );

export const inventoryValid = (
  routes: readonly Route[],
  now: number,
  maxAgeMs: number,
  inactive: ReadonlySet<string>,
  provider?: string
) =>
  consistentBuckets(routes) &&
  wildcardFree(routes) &&
  routes.every(
    (r) =>
      r.billing !== "metered" ||
      (completeMeter(r) &&
        r.windows.every(
          (w) =>
            w.resetAt !== null &&
            w.resetAt > now &&
            w.observedAt <= now &&
            w.observedAt >= now - maxAgeMs
        ))
  ) &&
  matchesInactive(routes, inactive, provider) &&
  new Set(routes.map((r) => JSON.stringify([r.provider, r.model, r.account])))
    .size === routes.length;

const authenticate = (verify: Effect.Effect<Principal, unknown>) =>
  verify.pipe(
    Effect.mapError((failure) => {
      if (
        failure instanceof RoutingError &&
        (failure.reason === "denied" ||
          failure.reason === "forbidden" ||
          failure.reason === "rate_limited" ||
          failure.reason === "unavailable")
      ) {
        return failure;
      }
      // Only a confirmed denial can invalidate a credential. Do not propagate
      // verifier diagnostics or treat a transport or decoding failure as denial.
      return refusal("unavailable");
    })
  );

const activeTicket = (state: State, ticket: Ticket) =>
  state.active.find(
    (hold) =>
      hold.id === ticket.id &&
      hold.account === ticket.account &&
      hold.attempt === ticket.attempt &&
      sameModel(hold, ticket)
  );

const samePrincipal = (
  options: RouterOptions,
  hold: Hold,
  principal: Principal
) =>
  hold.caller === digest(options, "caller", principal.caller) &&
  hold.credential === digest(options, "credential", principal.credential) &&
  hold.team === digest(options, "team", principal.team);

const advertises = (route: Route, name: string) =>
  route.model === name || route.aliases.includes(name);

// A fallback proof also binds the window names. If those disappear, only
// the original spelling and restriction may receive an inventory refusal.
// A changed binding never grants permission to send.
const lostFallbackReading = (
  options: RouterOptions,
  hold: Hold,
  route: Route,
  requested: string,
  state: State,
  now: number,
  excluded: boolean
) => {
  if (
    hold.lastResort?.scope !== authorizationDigest(options, route, requested)
  ) {
    return refusal("model_unavailable");
  }
  const cooldown = state.cooldowns.find(
    (slot) =>
      slot.provider === route.provider &&
      slot.account === route.account &&
      slot.retryAt > now
  );
  if (cooldown) {
    const seconds = Math.ceil((cooldown.retryAt - now) / 1000);
    return excluded ? refusal("capacity", seconds) : accountLimit(seconds);
  }
  return unavailableReading(
    route,
    state,
    now,
    options.maxAgeMs,
    excluded,
    hold.id
  )
    ? unreadable()
    : refusal("model_unavailable");
};

const partitionRoutes = (
  eligible: readonly Route[],
  blocked: readonly Slot[],
  previous?: string
) => {
  const choices: Route[] = [];
  const excluded: Route[] = [];
  for (const r of eligible) {
    if (r.account !== previous) {
      const list = blocked.some((exclusion) => blocks(exclusion, r))
        ? excluded
        : choices;
      list.push(r);
    }
  }
  return { choices, excluded };
};

export const makeRouter = (options: AdmissionOptions) =>
  routerWithStore(options, makeStore(options));

/** Offline comparisons supply a virtual clock and an isolated state store.
 * The listener always uses makeRouter and its fenced PostgreSQL store. */
export const routerWithStore = (
  options: AdmissionOptions,
  db: ReturnType<typeof makeStore>
) => {
  const { grantExclusions, admissionCheck } = options;
  const blockedSlots = Effect.gen(function* checkAdmission() {
    if (admissionCheck) {
      yield* admissionCheck;
    }
    return grantExclusions ? yield* grantExclusions : [];
  });
  const inactive = new Set(options.inactiveAccounts);
  const queue = fairQueue(options.maxQueue, options.maxWaitMs);
  const inventory = validated(options.inventory);
  const validProvider = (
    routes: readonly Route[],
    provider: string,
    now: number
  ) =>
    inventoryValid(
      routes.filter((r) => r.provider === provider),
      now,
      options.maxAgeMs,
      inactive,
      provider
    );

  const verifiedState = (routes: readonly Route[]) =>
    Effect.gen(function* verifyLimits() {
      const state = yield* db.current;
      const now = yield* Clock.currentTimeMillis;
      const providers = new Set(
        [...state.active, ...state.settled].map((c) => c.provider)
      );
      if (!inventoryValid(routes, now, options.maxAgeMs, inactive)) {
        return yield* refusal("unavailable");
      }
      for (const provider of providers) {
        if (!compatibleBudget(state, routes, provider, now)) {
          return yield* refusal("unavailable");
        }
      }
      return { state, now };
    });

  const enabledIn = (routes: readonly Route[], state: State, now: number) =>
    routes.filter(
      (route) =>
        route.inactive !== true &&
        route.restriction === null &&
        validProvider(routes, route.provider, now) &&
        compatibleBudget(state, routes, route.provider, now) &&
        !state.exclusions.some((m) => sameModel(m, route))
    );

  const readCatalog = (
    principal: Principal,
    view: "policy" | "default" | "quota"
  ) =>
    Effect.gen(function* readModels() {
      if (!verified(principal, yield* Clock.currentTimeMillis)) {
        return yield* refusal("forbidden");
      }
      const routes = yield* inventory;
      const state = yield* db.current;
      const { exclusions, revision } = state;
      const now = yield* Clock.currentTimeMillis;
      if (!verified(principal, now)) {
        return yield* refusal("forbidden");
      }
      return {
        revision,
        ...catalogSnapshot(
          routes,
          principal,
          now,
          exclusions,
          (provider) =>
            validProvider(routes, provider, now) &&
            compatibleBudget(state, routes, provider, now),
          view
        ),
      };
    });

  const resolveAuthorized = (
    principal: Principal,
    name: string,
    billing?: "quota"
  ) =>
    Effect.gen(function* resolveLabel() {
      if (!verified(principal, yield* Clock.currentTimeMillis)) {
        return yield* refusal("forbidden");
      }
      const routes = yield* inventory;
      const state = yield* db.current;
      const { exclusions } = state;
      const now = yield* Clock.currentTimeMillis;
      if (!verified(principal, now)) {
        return yield* refusal("forbidden");
      }
      const model = resolve(routes, name, undefined, billing);
      if (
        !model ||
        !validProvider(routes, model.provider, now) ||
        !compatibleBudget(state, routes, model.provider, now) ||
        !authorized(routes, principal, now, exclusions, model, name, billing)
          .length
      ) {
        return yield* refusal("model_unavailable");
      }
      return model;
    });

  const prepareChange = (verifyAdmin: Effect.Effect<Principal, unknown>) =>
    Effect.gen(function* verifyChange() {
      const admin = structuredClone(yield* authenticate(verifyAdmin));
      if (!verified(admin, yield* Clock.currentTimeMillis) || !admin.admin) {
        return yield* refusal("forbidden");
      }
      const routes = yield* inventory;
      // Inventory may have waited through a revocation. Repeat the private
      // lookup outside the transaction and keep the verified snapshot stable
      // across the lock wait and any database-only serialization retries.
      const fresh = yield* authenticate(verifyAdmin);
      if (
        !fresh.admin ||
        !verified(fresh, yield* Clock.currentTimeMillis) ||
        !isDeepStrictEqual(admin, fresh)
      ) {
        return yield* refusal("forbidden");
      }
      return { admin, routes };
    });

  const setEnabled = (
    verifyAdmin: Effect.Effect<Principal, unknown>,
    change: Change,
    control?: CommitObserver<number> & { readonly remainingMs: () => number }
  ) =>
    Effect.gen(function* changePolicy() {
      const prepare = prepareChange(verifyAdmin);
      const { admin, routes } = yield* control
        ? prepare.pipe(
            Effect.timeoutOrElse({
              duration: control.remainingMs(),
              orElse: () => Effect.fail(refusal("unavailable")),
            })
          )
        : prepare;
      if (control && control.remainingMs() <= 0) {
        return yield* refusal("unavailable");
      }
      return yield* db.update<number>(
        (state, now) =>
          Effect.gen(function* recordChange() {
            const { provider, model, enabled, revision } = change;
            if (!verified(admin, now) || !admin.admin) {
              return yield* refusal("forbidden");
            }
            if (state.revision !== revision) {
              return yield* refusal("conflict");
            }
            if (!validProvider(routes, provider, now)) {
              return yield* refusal("unavailable");
            }
            const models = visible(routes, admin, now, state.exclusions);
            const entry = models.find((m) => sameModel(m, change));
            if (!entry) {
              return yield* refusal("model_unavailable");
            }
            if (entry.enabled === enabled) {
              return [state, revision] as const;
            }
            const exclusions = enabled
              ? state.exclusions.filter((m) => !sameModel(m, change))
              : [...state.exclusions, { provider, model }];
            const sql = yield* SqlClient.SqlClient;
            yield* sql`INSERT INTO gateway_policy_audit(pool,revision,actor,provider,model,enabled)
          VALUES(${options.pool},${revision + 1},${admin.caller},${provider},${model},${enabled})`;
            yield* recordAdminAudit({
              operation: enabled ? "model.enable" : "model.disable",
              outcome: "applied",
            });
            return [
              { ...state, exclusions, revision: revision + 1 },
              revision + 1,
            ] as const;
          }),
        false,
        control
      );
    });

  const admit = (request: Request, onDispatch: Dispatch, previous?: Ticket) =>
    Effect.suspend(() => {
      let prepared: readonly Route[] | undefined;
      let isReady: (() => boolean) | undefined;
      const { joinInventory } = options;
      const prepare = joinInventory
        ? {
            read: Effect.gen(function* readBeforeTurn() {
              prepared = yield* validated(
                joinInventory((ready) => {
                  isReady = ready;
                })
              );
            }),
            ready: () => isReady?.() === true,
          }
        : undefined;
      const turn = Effect.gen(function* admitTurn() {
        const principal = yield* authenticate(request.verify);
        const initial = request.principal;
        if (
          !verified(principal, yield* Clock.currentTimeMillis) ||
          principal.caller !== initial.caller ||
          principal.credential !== initial.credential ||
          principal.team !== initial.team
        ) {
          return yield* refusal("forbidden");
        }
        const routes = prepared ?? (yield* inventory);
        return yield* db.update<Ticket>((state, now) =>
          Effect.gen(function* reserveTurn() {
            if (!verified(principal, now)) {
              return yield* refusal("forbidden");
            }
            const billing = request.metered === true ? undefined : "quota";
            const model = resolve(
              routes,
              request.model,
              request.provider,
              billing
            );
            if (!model || (previous && !sameModel(model, previous))) {
              return yield* refusal("model_unavailable");
            }
            if (!validProvider(routes, model.provider, now)) {
              return yield* refusal("unavailable");
            }
            const compatible = compatibleBudget(
              state,
              routes,
              model.provider,
              now
            );
            const eligible = authorized(
              routes,
              principal,
              now,
              state.exclusions,
              model,
              request.model,
              billing
            ).filter((route) => advertises(route, request.model));
            if (!eligible.length) {
              return yield* refusal("model_unavailable");
            }
            if (!compatible) {
              return yield* refusal("capacity");
            }
            // Inventory was read before acquiring the pool lock. A grant may
            // have started since then, even on a pinned or retry account.
            const blocked = yield* blockedSlots;
            const { choices, excluded } = partitionRoutes(
              eligible,
              blocked,
              previous?.account
            );
            if (!choices.length && previous) {
              const until =
                state.cooldowns.find(
                  (c) =>
                    c.account === previous.account &&
                    c.provider === previous.provider
                )?.retryAt ?? now;
              return yield* refusal(
                "capacity",
                Math.max(1, Math.ceil((until - now) / 1000))
              );
            }
            const decision = reserve(
              options,
              state,
              now,
              choices,
              { ...request, principal },
              previous ? 2 : 1,
              previous?.account ?? null,
              excluded
            );
            if (decision instanceof RoutingError) {
              return yield* decision;
            }
            yield* onDispatch(decision.ticket, principal);
            return [decision.state, decision.ticket] as const;
          })
        );
      });
      return queue(request.principal, turn, request.signal, prepare);
    });

  const finish = (
    ticket: Ticket,
    outcome: Outcome,
    onFinish: Hook = Effect.void,
    retryAs?: Principal
  ) =>
    db.update<undefined>((state, now) =>
      Effect.gen(function* settleTurn() {
        const hold = activeTicket(state, ticket);
        if (
          !hold ||
          (retryAs &&
            (hold.estimates.some((w) => w.metered) ||
              !samePrincipal(options, hold, retryAs)))
        ) {
          return yield* refusal("conflict");
        }
        yield* onFinish;
        return [
          release(state, now, hold, outcome, options.pinMs),
          undefined,
        ] as const;
      })
    );

  return {
    initialize: db.initialize,
    // Access is refreshed by the relay. Fetch inventory outside the transaction.
    // Only this ticket can pass, even when a sibling still offers the model.
    checkDispatch: (
      ticket: Ticket,
      principal: Principal,
      requestedModel: string
    ) =>
      Effect.gen(function* beforeSend() {
        if (!verified(principal, yield* Clock.currentTimeMillis)) {
          return yield* refusal("forbidden");
        }
        const routes = yield* inventory;
        return yield* db.inspect((state) =>
          Effect.gen(function* checkDispatch() {
            const hold = activeTicket(state, ticket);
            if (!hold) {
              return yield* refusal("conflict");
            }
            const blocked = yield* blockedSlots;
            const now = yield* Clock.currentTimeMillis;
            if (
              !verified(principal, now) ||
              !samePrincipal(options, hold, principal)
            ) {
              return yield* refusal("forbidden");
            }
            const billing = hold.estimates.some((w) => w.metered)
              ? undefined
              : "quota";
            const target = resolve(
              routes,
              requestedModel,
              hold.qualified === true ? ticket.provider : undefined,
              billing
            );
            if (!target || !sameModel(target, ticket)) {
              return yield* refusal("model_unavailable");
            }
            if (!validProvider(routes, ticket.provider, now)) {
              return yield* refusal("unavailable");
            }
            const candidates = authorized(
              routes,
              principal,
              now,
              state.exclusions,
              target,
              requestedModel,
              billing
            ).filter((r) => advertises(r, requestedModel));
            const route = candidates.find((r) => r.account === ticket.account);
            if (!route) {
              return yield* refusal("model_unavailable");
            }
            const excluded = blocked.some((exclusion) =>
              blocks(exclusion, ticket)
            );
            if (
              hold.authorization !==
              authorizationDigest(
                options,
                route,
                requestedModel,
                hold.lastResort !== undefined
              )
            ) {
              return yield* lostFallbackReading(
                options,
                hold,
                route,
                requestedModel,
                state,
                now,
                excluded
              );
            }
            if (!compatibleBudget(state, routes, ticket.provider, now)) {
              return yield* refusal("capacity");
            }
            const alternatives = hold.lastResort
              ? candidates.filter(
                  (r) =>
                    r.account !== hold.lastResort?.previous &&
                    !blocked.some((exclusion) => blocks(exclusion, r))
                )
              : [];
            if (
              excluded ||
              !reservationValid(
                route,
                hold,
                state,
                now,
                options.maxAgeMs,
                alternatives
              )
            ) {
              if (
                unavailableReading(
                  route,
                  state,
                  now,
                  options.maxAgeMs,
                  excluded,
                  ticket.id
                )
              ) {
                return yield* unreadable();
              }
              return yield* !excluded && dispatchLimit(route, state, hold, now)
                ? accountLimit()
                : refusal("capacity");
            }
            return hold.lastResort ? fallbackProof(route) : undefined;
          })
        );
      }),
    // Only the durable intent write belongs here. The provider call must run
    // after commit, when new admissions see the exclusion.
    withIdleAccount: <A>(
      slot: Slot,
      write: Effect.Effect<A, unknown, SqlClient.SqlClient>
    ) =>
      db.update<A>((state) =>
        Effect.gen(function* prepareGrant() {
          if (
            !grantExclusions ||
            !slot.provider.trim() ||
            !slot.account.trim()
          ) {
            return yield* refusal("unavailable");
          }
          if (state.active.some((hold) => blocks(slot, hold))) {
            return yield* refusal("capacity");
          }
          const result = yield* write;
          return [state, result] as const;
        })
      ),
    verifyInventory: (routes: readonly Route[]) =>
      Effect.asVoid(verifiedState(routes)),
    // One row version supplies every decision, even at READ COMMITTED.
    quotaView: (routes: readonly Route[]) =>
      Effect.map(verifiedState(routes), ({ state, now }) => {
        // A provider's checks scan its entire inventory. Reuse the result
        // only within this row version, clock reading and set of routes.
        const providers = new Map<string, boolean>();
        const enabled = routes.filter((route) => {
          if (route.inactive === true || route.restriction !== null) {
            return false;
          }
          const { provider } = route;
          let valid = providers.get(provider);
          if (valid === undefined) {
            valid =
              validProvider(routes, provider, now) &&
              compatibleBudget(state, routes, provider, now);
            providers.set(provider, valid);
          }
          return valid && !state.exclusions.some((m) => sameModel(m, route));
        });
        return {
          pool: options.pool,
          maxAgeMs: options.maxAgeMs,
          policy: {
            generation: state.generation,
            revision: state.revision,
            exclusions: state.exclusions,
          },
          enabled,
          snapshot: snapshot(state),
        };
      }),
    recover: db.update<undefined>(
      (state, now) =>
        Effect.succeed([
          recover(state, now, options.generation),
          undefined,
        ] as const),
      true
    ),
    snapshot: db.current.pipe(Effect.map(snapshot)),
    enabled: (routes: readonly Route[]) =>
      Effect.gen(function* enabled() {
        if (!wildcardFree(routes)) {
          return yield* refusal("unavailable");
        }
        const state = yield* db.current;
        return enabledIn(routes, state, yield* Clock.currentTimeMillis);
      }),
    catalog: (principal: Principal) => readCatalog(principal, "policy"),
    resolveAuthorized,
    discover: (principal: Principal, billing?: "quota") =>
      Effect.map(readCatalog(principal, billing ?? "default"), ({ models }) =>
        models
          .filter((m) => m.enabled)
          .map(({ model, provider }) => ({ model, provider }))
      ),
    setEnabled,
    admit: (request: Request, onDispatch: Dispatch) =>
      admit(request, onDispatch),
    finish: (ticket: Ticket, outcome: Outcome, onFinish?: Hook) =>
      finish(ticket, outcome, onFinish),
    retry: (
      ticket: Ticket,
      rejection: Rejection,
      request: Request,
      onDispatch: Dispatch,
      onFinish: Hook,
      onSettled: Effect.Effect<void, RoutingError> = Effect.void
    ) =>
      Effect.gen(function* reselect() {
        if (
          request.metered === true ||
          ticket.attempt !== 1 ||
          rejection.kind !== "rejected"
        ) {
          return yield* refusal("conflict");
        }
        yield* finish(ticket, rejection, onFinish, request.principal);
        // A refusal here leaves a committed throttle and no second hold.
        yield* onSettled;
        return yield* admit(request, onDispatch, ticket);
      }),
  };
};

export type Router = ReturnType<typeof makeRouter>;
