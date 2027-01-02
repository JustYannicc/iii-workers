import { isDeepStrictEqual } from "node:util";

import { Clock, Effect } from "effect";
import { SqlClient } from "effect/sql";
import { recordAdminAudit } from "events/admin";
import { consistentBuckets } from "pool-routing";
import type { Route } from "pool-routing";

import { accountLimit } from "./account-limit.ts";
import { compatibleBudget, completeMeter } from "./budgets.ts";
import { fallbackProof } from "./claude-fallback.ts";
import type { Persistence } from "./outage.ts";
import { ownHolds } from "./own-holds.ts";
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
import type { shareRead } from "./shared-read.ts";
import { digest, guarded, makeStore } from "./store.ts";
import type { Hold, State } from "./store.ts";
import type { CommitObserver } from "./transaction.ts";
import {
  RoutingError,
  anyProvider,
  blocks,
  ownLimit,
  refusal,
  reselectable,
} from "./types.ts";
import type {
  Exclusion,
  Hook,
  Model,
  Outcome,
  Principal,
  Rejection,
  Refused,
  Renewing,
  Request,
  RouterOptions,
  Slot,
  Ticket,
} from "./types.ts";

type AdmissionOptions = RouterOptions & {
  readonly joinInventory?: ReturnType<
    typeof shareRead<readonly Route[], unknown, never>
  >["join"];
};

export {
  reselectable,
  RoutingError,
  type Ticket,
  type RouterOptions,
  type Principal,
  type Outcome,
  type Request,
} from "./types.ts";
/** `now` is the database's clock, read under the lock that this is called under. */
type Dispatch = (ticket: Ticket, verified: Principal, now?: number) => Hook;
interface Settled {
  readonly hold: Hold;
  readonly now: number;
}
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

// Whether an open renewal is all that holds the account. A last resort is
// refused as before: it is no ordinary choice to repeat.
const onlyRenewing = (hold: Hold, holds: readonly Exclusion[]) =>
  holds.length > 0 &&
  !hold.lastResort &&
  holds.every((exclusion) => exclusion.renewing);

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
  // For a store that asks no exclusions itself.
  const blockedSlots = Effect.gen(function* checkAdmission() {
    if (admissionCheck) {
      yield* admissionCheck;
    }
    return grantExclusions ? yield* grantExclusions : [];
  });
  const inactive = new Set(options.inactiveAccounts);
  const queue = fairQueue(options.maxQueue, options.maxWaitMs);
  const running = ownHolds();
  // Models switched off, as of the last look under the lock.
  let switchedOff: State["exclusions"] = [];
  // What this router read last, for a refusal that must not wait for a new one.
  let known: readonly Route[] | undefined;
  /** Which model a refused request meant, at this moment and without asking
   * anybody. `no_model` if this caller has none by that name, undefined if this
   * router has read no models yet. */
  const label = ({ principal, model: name, metered }: Request, now: number) => {
    if (!known) {
      return;
    }
    const billing = metered === true ? undefined : "quota";
    const model = resolve(known, name, undefined, billing);
    return model &&
      authorized(known, principal, now, switchedOff, model, name, billing)
        .length > 0
      ? { model: model.model, provider: model.provider }
      : ("no_model" as const);
  };
  // Whether this caller already has all they may, without asking anybody. Only
  // for a model they could use now: for any other the answer is that it is not
  // available, and the ordinary way says so.
  const atOwnLimit = (
    { principal, model: name, provider, metered }: Request,
    routes: readonly Route[] | undefined,
    now: number
  ) => {
    if (!routes || running.count(principal.caller) < principal.maxConcurrent) {
      return false;
    }
    const billing = metered === true ? undefined : "quota";
    const model = resolve(routes, name, provider, billing);
    return (
      model !== undefined &&
      authorized(
        routes,
        principal,
        now,
        switchedOff,
        model,
        name,
        billing
      ).some((route) => advertises(route, name))
    );
  };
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

  const admit = (
    request: Request,
    onDispatch: Dispatch,
    previous?: Ticket,
    renewing = false,
    persistence?: Persistence
  ) =>
    Effect.suspend(() => {
      const left = previous?.account;
      // Whether a choice reached its hooks, and the one whose COMMIT got no answer.
      let begun = false;
      let unsure: Ticket | undefined;
      // Under the row lock the lost transaction is over, either way. Only this
      // caller could have ended its ticket in this generation.
      const savedChoice = (state: State) => {
        const saved = unsure && activeTicket(state, unsure) && unsure;
        if (begun && !saved) {
          begun = false;
          unsure = undefined;
          persistence?.again();
        }
        return saved;
      };
      let prepared: readonly Route[] | undefined;
      let isReady: (() => boolean) | undefined;
      let checked = request.prepare === undefined;
      const { joinInventory } = options;
      // Both reads cover every account. They are shared, and the caller checks
      // again before it sends, so neither is made inside the turn.
      const check = (request.prepare ?? Effect.void).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            checked = true;
          })
        )
      );
      const read = joinInventory
        ? Effect.gen(function* readBeforeTurn() {
            prepared = yield* validated(
              joinInventory((ready) => {
                isReady = ready;
              })
            );
            known = prepared;
          })
        : Effect.void;
      const prepare = {
        read: Effect.all([read, check], { concurrency: 2, discard: true }),
        ready: () => checked && (!joinInventory || isReady?.() === true),
      };
      const turn = Effect.gen(function* admitTurn() {
        // Only now, not at the door: an answer may have ended during the wait.
        // The lock decides the same again for whoever gets past this.
        if (atOwnLimit(request, prepared, yield* Clock.currentTimeMillis)) {
          return yield* ownLimit();
        }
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
        known = routes;
        const reserveTurn = (
          state: State,
          now: number,
          exclusions = blockedSlots
        ) =>
          Effect.gen(function* reserveOnce() {
            switchedOff = state.exclusions;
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
            options.costs?.read(
              routes.filter((route) => route.provider === model.provider)
            );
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
            const blocked = yield* exclusions;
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
              // An account that comes back at once still beats a last resort.
              renewing ? null : left,
              excluded,
              renewing ? left : undefined
            );
            if (decision instanceof RoutingError) {
              return yield* decision;
            }
            begun = true;
            yield* onDispatch(decision.ticket, principal, now);
            return [decision.state, decision.ticket] as const;
          });
        const chosen = yield* db
          .update<Ticket>(
            (state, now, exclusions) => {
              const saved = savedChoice(state);
              return saved
                ? Effect.succeed([state, saved] as const)
                : reserveTurn(state, now, exclusions);
            },
            false,
            undefined,
            persistence && {
              open: persistence.open,
              unsure: (ticket) => {
                unsure = ticket;
              },
            },
            true
          )
          .pipe(
            Effect.tapError((error) =>
              Effect.sync(() => {
                if (
                  error instanceof RoutingError &&
                  error.reason === "capacity"
                ) {
                  options.onDecided?.();
                }
              })
            )
          );
        running.add(chosen.id, principal.caller);
        options.onDecided?.();
        return chosen;
      });
      return queue(request.principal, turn, request.signal, prepare);
    });

  const finish = (
    ticket: Ticket,
    outcome: Outcome,
    onFinish: Hook = Effect.void,
    persistence?: Pick<Persistence, "open">,
    retryAs?: Principal
  ) =>
    Effect.suspend(() => {
      running.drop(ticket.id);
      let unsure: Settled | undefined;
      const settleTurn = (state: State, now: number) =>
        Effect.gen(function* settleOnce() {
          const hold = activeTicket(state, ticket);
          // This row lock was the lost transaction's until its end. In this
          // generation only that one can have removed the ticket.
          if (!hold && unsure) {
            return [state, unsure] as const;
          }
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
            { hold, now },
          ] as const;
        });
      return db.update<Settled>(
        settleTurn,
        false,
        undefined,
        persistence && {
          open: persistence.open,
          unsure: (settled) => {
            unsure = settled;
          },
        }
      );
    }).pipe(
      // Only once the settlement has committed, and only for a whole answer.
      Effect.tap(({ hold, now }) =>
        Effect.sync(() => {
          options.onDecided?.();
          if (outcome.kind === "completed") {
            options.costs?.answered(hold, now);
          }
        })
      ),
      Effect.asVoid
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
        return yield* db.inspect((state, exclusions = blockedSlots) =>
          Effect.gen(function* checkDispatch() {
            const hold = activeTicket(state, ticket);
            if (!hold) {
              return yield* refusal("conflict");
            }
            const blocked = yield* exclusions;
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
            const holds = blocked.filter((exclusion) =>
              blocks(exclusion, ticket)
            );
            const excluded = holds.length > 0;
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
                alternatives,
                options.costs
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
                return yield* unreadable(onlyRenewing(hold, holds));
              }
              return yield* !excluded &&
              dispatchLimit(route, state, hold, now, options.costs)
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
    label,
    discover: (principal: Principal, billing?: "quota") =>
      Effect.map(readCatalog(principal, billing ?? "default"), ({ models }) =>
        models
          .filter((m) => m.enabled)
          .map(({ model, provider }) => ({ model, provider }))
      ),
    setEnabled,
    // With `persistence`, both outlast a short outage of the database.
    admit: (
      request: Request,
      onDispatch: Dispatch,
      persistence?: Persistence
    ) => admit(request, onDispatch, undefined, false, persistence),
    finish: (
      ticket: Ticket,
      outcome: Outcome,
      onFinish?: Hook,
      persistence?: Pick<Persistence, "open">
    ) => finish(ticket, outcome, onFinish, persistence),
    retry: (
      ticket: Ticket,
      rejection: Rejection | Renewing | Refused,
      request: Request,
      onDispatch: Dispatch,
      onFinish: Hook,
      onSettled: Effect.Effect<void, RoutingError> = Effect.void,
      persistence?: {
        readonly settle: Pick<Persistence, "open">;
        readonly admit: Persistence;
      }
    ) =>
      Effect.gen(function* reselect() {
        if (
          request.metered === true ||
          ticket.attempt !== 1 ||
          !reselectable(rejection)
        ) {
          return yield* refusal("conflict");
        }
        yield* finish(
          ticket,
          rejection,
          onFinish,
          persistence?.settle,
          request.principal
        );
        // A refusal here leaves the first settlement committed and no second hold.
        yield* onSettled;
        return yield* admit(
          request,
          onDispatch,
          ticket,
          rejection.kind !== "rejected",
          persistence?.admit
        );
      }),
  };
};

export type Router = ReturnType<typeof makeRouter>;
