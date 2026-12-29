// One generation of the managed writer, opened in the runtime's own order (managed-recovery.ts,
// `recover`), without its sockets. A stand-in answers for the vault.
import { randomBytes, randomUUID } from "node:crypto";

import { Clock, Effect, Redacted } from "effect";

import type { Route } from "../../../../packages/pool-routing/src/index.ts";
import type { Principal } from "../../../gateway/src/routing/router.ts";
import { meter } from "../../../gateway/tests/routing-meter.ts";
import { configFor } from "../../../gateway/tests/team-vault-fixture.ts";
import { file, pool } from "./database.ts";
import { current } from "./release.ts";
import type { Release } from "./release.ts";
import { secrets, vaultBackend } from "./vault.ts";

export const provider = "codex";
// Every generation of a pool shares the routing key, as a restarted gateway does.
const key = Redacted.make(randomBytes(32).toString("hex"));
const hour = 3_600_000;
export const quarter = 900_000;

export const principal = (now: number, caller = "caller"): Principal => ({
  caller,
  credential: `credential-of-${caller}`,
  team: "team",
  admin: true,
  maxConcurrent: 10,
  expiresAt: now + 24 * hour,
  entitlements: [],
});

// Each account serves a model of its own name, so a request names the one account it may get.
export const route = (account: string, now: number): Route => ({
  account,
  provider,
  model: account,
  aliases: [],
  billing: "quota",
  connected: true,
  healthy: true,
  maxStreams: 10,
  restriction: null,
  observedAt: now,
  windows: [
    {
      bucket: `${account}-week`,
      unit: "requests",
      kind: "quota",
      shared: false,
      limit: 100,
      remaining: 70,
      observedAt: now,
      resetAt: now + 24 * hour,
      periodMs: 7 * 24 * hour,
    },
  ],
});

/** The limits of a Claude subscription with 1% left in the week of Fable. */
export const claudeLimits = (account: string, now: number): Route["windows"] =>
  (
    [
      ["five_hour", 5 * hour, 9000],
      ["seven_day", 7 * 24 * hour, 9000],
      ["seven_day_fable", 7 * 24 * hour, 100],
    ] as const
  ).map(([name, periodMs, remaining]) => ({
    bucket: `${account}-${name}`,
    unit: "basis_points",
    kind: "quota",
    cadence: "fixed",
    shared: false,
    limit: 10_000,
    remaining,
    observedAt: now,
    resetAt: now + hour,
    periodMs,
  }));
/** A Claude subscription for Opus. */
export const claude = { account: "claude", model: "claude-opus-5-6" };
const claudeRoute = (now: number, account = claude.account): Route => ({
  ...route(account, now),
  provider: "claude",
  model: claude.model,
  windows: claudeLimits(account, now),
});
/** A Claude seat without a weekly limit for all models. */
export const seat = { account: "seat", model: claude.model };
// Only this release's proxy proves that the week is missing. The previous one's cannot read such a
// seat and gives it no limits.
const seatRoute = (release: Release, now: number): Route => {
  const full = claudeRoute(now, seat.account);
  return release === current
    ? {
        ...full,
        noWeek: true,
        windows: full.windows.filter(
          ({ bucket }) => bucket !== `${seat.account}-seven_day`
        ),
      }
    : { ...full, healthy: false, windows: [] };
};

// One key of a paid project, with limits of its own and of the project.
export const metered = { account: "metered", provider: "gemini-api" };
const routes = (
  release: Release,
  accounts: readonly string[],
  now: number,
  readAt: number
) =>
  accounts.map((account) => {
    if (account === metered.account) {
      return meter({ ...route(account, now), ...metered }, account, now);
    }
    if (account === seat.account) {
      return seatRoute(release, readAt);
    }
    return account === claude.account
      ? claudeRoute(readAt)
      : route(account, readAt);
  });

export const openWriter = (
  release: Release,
  accounts: readonly string[],
  {
    tools = false,
    record = "",
    // When the provider was last asked for the balances.
    readAt = (now: number) => now,
  } = {}
) =>
  Effect.gen(function* startWriter() {
    const { generation, grants, recovery, audit, drain, router, outbox } =
      release;
    const token = yield* generation.acquire(pool, randomUUID(), 24 * 24 * hour);
    const wiring = yield* grants.wireGrants(token, { accounts, drainMs: 5000 });
    const slots = {
      accounts,
      drainMs: 5000,
      liveHolds: drain.liveHolds,
      grantPhases: wiring.phases,
    };
    const exclusions = yield* recovery.managedExclusions(
      token,
      token,
      wiring.feed
    );
    const journal = yield* audit.accountAudit(token, slots);
    const commits = release.commits.refreshCommits(
      token,
      {
        ...configFor(file("")),
        pool,
        routing: key,
        accounts: [...accounts],
        serviceAccounts: [],
        inactiveAccounts: [],
        expectedBackend: vaultBackend,
        slots: accounts.map((account) => ({
          account,
          provider,
          service: false,
          inactive: false,
        })),
      },
      slots,
      async () => await Promise.resolve(true)
    );
    const routing = router.makeRouter({
      pool,
      generation: token.generation,
      check: generation.check(token),
      ...(wiring.admissionCheck && { admissionCheck: wiring.admissionCheck }),
      grantExclusions: exclusions,
      inactiveAccounts: [],
      key,
      inventory: Clock.currentTimeMillis.pipe(
        Effect.map((now) => routes(release, accounts, now, readAt(now)))
      ),
      maxQueue: 4,
      maxWaitMs: 1000,
      pinMs: hour,
      maxAgeMs: 120_000,
    });
    yield* routing.initialize;
    yield* wiring.recover;
    yield* routing.recover;
    yield* commits.recover.pipe(Effect.provide(secrets(release, record)));
    const usage = yield* outbox.openOutbox(token, tools);
    return {
      token,
      journal,
      commits,
      routing,
      usage,
      drain: wiring.drain,
      close: generation.release(token),
    };
  });
export type Writer = Effect.Success<ReturnType<typeof openWriter>>;

export const ask = (now: number, model: string, caller?: string) => {
  const person = principal(now, caller);
  return {
    principal: person,
    verify: Effect.succeed(person),
    model,
    provider,
    estimate: { requests: 1 },
  };
};

/** Which accounts this writer sends a request to. Every request is taken back unsent. */
export const serving = (writer: Writer, accounts: readonly string[]) =>
  Effect.all(
    accounts.map((account) =>
      Effect.gen(function* tryAccount() {
        const now = yield* Clock.currentTimeMillis;
        const ticket = yield* writer.routing.admit(
          ask(now, account),
          () => Effect.void
        );
        yield* writer.routing.finish(ticket, { kind: "never_dispatched" });
        return [ticket.account];
      }).pipe(Effect.orElseSucceed((): string[] => []))
    )
  ).pipe(Effect.map((served) => served.flat()));
