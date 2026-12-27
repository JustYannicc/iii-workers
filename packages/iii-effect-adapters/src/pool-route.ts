// The proof that the route leaves through a permitted exit. One background task
// makes it. Readiness and connections only read it, and wait where there is none.
import { isIP } from "node:net";

import { Clock, Deferred, Effect, Exit, Schema } from "effect";
import { call } from "iii-effect";

import { egressStatus, egressVerify } from "./egress-contracts.ts";

/** What is away outside the pool, by the route worker's own answer. */
const routeAway = Schema.Literals(["office_route", "address_check"]);
export type RouteAway = typeof routeAway.Type;
export const isAway = Schema.is(routeAway);

export class EgressUnavailable extends Schema.TaggedError<EgressUnavailable>()(
  "EgressUnavailable",
  {}
) {}
export const denied = Effect.fail(new EgressUnavailable());
// Inside the pool a check that found something away fails with its name.
const away = (what: RouteAway) => Effect.fail(what);

export interface RouteOptions {
  readonly route: string;
  readonly port: number;
  readonly exits: Readonly<Record<string, readonly string[]>>;
}

// A proof counts from the start of its fetch, on a clock nobody can set back.
const proofNanos = 15_000_000_000n;
// The next fetch follows a right one after this long,
const renewNanos = 5_000_000_000n;
// and any other sooner, also while it is still open: two lost in a row cost nobody
// a request. A new line may ask once ahead of that. One that keeps flickering asks
// no more often in the long run.
const againNanos = 3_000_000_000n;
// The worker fetches the page through the route and then directly, and gives
// each fifteen seconds. Only its answer says whether something is away.
const answerMs = 35_000;
// For each line, so that what hangs on a dead one never holds up the next.
const maxOpen = 3;
const lookMs = 1000;

const status = (o: RouteOptions) =>
  Effect.gen(function* inspectGate() {
    const state = yield* call(
      egressStatus,
      { route: o.route },
      { timeout: 3000 }
    );
    const exit = state.exit_node;
    if (
      !(
        state.route === o.route &&
        state.listening?.socks === true &&
        state.proxy === `socks5h://127.0.0.1:${o.port}` &&
        exit !== null &&
        exit !== undefined &&
        Object.hasOwn(o.exits, exit.name)
      )
    ) {
      return yield* denied;
    }
    // Its worker, its daemon and its gate are at work and only the line is not.
    if (!state.up && state.daemon === true) {
      return yield* away("office_route");
    }
    // Without its lock the route's own program can connect past the exit before anybody
    // hears of it, so such a route is never used.
    if (
      !(
        state.up &&
        state.locked === true &&
        exit.in_use &&
        exit.online &&
        state.since !== null &&
        state.since !== undefined
      )
    ) {
      return yield* denied;
    }
    return { name: exit.name, since: state.since };
  });

const missing = (address: string | null | undefined) =>
  address === null || address === undefined;

// No address at all, or the right one with nothing to compare it to. An address
// that is wrong, or this machine's own, is never an outage.
const unanswered = (
  o: RouteOptions,
  exit: string,
  result: typeof egressVerify.output.Type
) => {
  if (result.route !== o.route || result.exit_node !== exit) {
    return false;
  }
  const { address_seen: seen } = result;
  if (seen === null || seen === undefined) {
    return !result.ok;
  }
  return (
    result.expected_by === "list" &&
    o.exits[exit]?.includes(seen) === true &&
    missing(result.direct_address)
  );
};

const proven = (
  o: RouteOptions,
  exit: string,
  result: typeof egressVerify.output.Type
) =>
  result.ok &&
  result.route === o.route &&
  result.exit_node === exit &&
  result.expected_by === "list" &&
  result.address_seen !== null &&
  result.address_seen !== undefined &&
  result.direct_address !== null &&
  result.direct_address !== undefined &&
  isIP(result.direct_address) !== 0 &&
  result.direct_address !== result.address_seen &&
  o.exits[exit]?.includes(result.address_seen) === true;

const portBehind = /^\[?(?<address>[^\]]+)\]?:\d+$/u;
const isAddress = (text: string) =>
  isIP(text) !== 0 || isIP(portBehind.exec(text)?.groups?.address ?? "") !== 0;

// A page that broke off or answered with something else than an address. It says
// nothing about where the route leaves. An answer about another route or exit does.
const unreadable = (
  o: RouteOptions,
  exit: string,
  result: typeof egressVerify.output.Type
) => {
  if (result.route !== o.route || result.exit_node !== exit) {
    return false;
  }
  const { address_seen: seen, direct_address: direct } = result;
  return (
    !isAddress(seen ?? "") ||
    (result.expected_by === "list" &&
      o.exits[exit]?.includes(seen ?? "") === true &&
      !isAddress(direct ?? ""))
  );
};

/** The line as last seen, never put back once it was replaced: whoever still holds
 * the old one, a fetch included, holds nothing. */
interface Line {
  readonly name: string;
  readonly since: number;
  /** When the newest right fetch began, and how long it took. */
  proof?: bigint;
  took?: bigint;
  /** What the last finished fetch found, where it was not right. */
  found?: RouteAway | EgressUnavailable | undefined;
  due: bigint;
  open: number;
}

/** Serve one per route. Its task ends with the scope. */
export const routeProof = (o: RouteOptions) =>
  Effect.gen(function* watchRoute() {
    const clock = yield* Clock.Clock;
    const scope = yield* Effect.scope;
    const now = () => clock.monotonicTimeNanosUnsafe();
    let line: Line | undefined;
    let paidUntil = 0n;
    let landing = Deferred.makeUnsafe<RouteAway | undefined>();

    const stands = (at: Line) =>
      at === line && at.proof !== undefined && now() - at.proof < proofNanos;

    /** The line as its worker says it is now. Anything it says but that the line is
     * up ends the proof, whoever asked. A question without an answer refuses only
     * the one who asked. The worker keeps `since` when only its gate has closed, so
     * the line that follows is a new one even if it reads the same. */
    const look = status(o).pipe(
      Effect.tapError((failure) =>
        Effect.sync(() => {
          if (failure instanceof EgressUnavailable || isAway(failure)) {
            line = undefined;
          }
        })
      ),
      Effect.map((seen): Line => {
        if (line?.name !== seen.name || line.since !== seen.since) {
          line = { ...seen, due: now(), open: 0 };
        }
        return line;
      })
    );

    /** Waits for a line like this one with a proof, and never asks for one. */
    const wait = (
      seen: Pick<Line, "name" | "since">
    ): Effect.Effect<Line, RouteAway | EgressUnavailable> =>
      Effect.suspend(() => {
        if (line === undefined) {
          return Effect.andThen(Deferred.await(landing), wait(seen));
        }
        if (line.name !== seen.name || line.since !== seen.since) {
          return denied;
        }
        if (stands(line)) {
          return Effect.succeed(line);
        }
        return line.found === undefined
          ? Effect.andThen(Deferred.await(landing), wait(seen))
          : Effect.fail(line.found);
      });

    const land = (
      asked: Line,
      began: bigint,
      end: Exit.Exit<typeof egressVerify.output.Type, unknown>
    ) => {
      asked.open -= 1;
      // Only a fetch that began on this very line says something about it.
      if (asked !== line) {
        return;
      }
      let word: RouteAway | undefined;
      if (Exit.isFailure(end)) {
        asked.found = new EgressUnavailable();
      } else if (unanswered(o, asked.name, end.value)) {
        word = "address_check";
        asked.found = word;
      } else if (proven(o, asked.name, end.value)) {
        // For those who waited in vain, the right address too late is an outage too.
        word = "address_check";
        if (asked.proof === undefined || asked.proof < began) {
          asked.proof = began;
          asked.took = now() - began;
          asked.found = stands(asked) ? undefined : word;
          asked.due = began + renewNanos;
        }
      } else if (unreadable(o, asked.name, end.value)) {
        asked.found = new EgressUnavailable();
      } else {
        line = {
          name: asked.name,
          since: asked.since,
          due: asked.due,
          found: new EgressUnavailable(),
          open: 0,
        };
      }
      const landed = landing;
      landing = Deferred.makeUnsafe();
      Deferred.doneUnsafe(landed, Effect.succeed(word));
    };

    const fetchWhenDue = (at: Line) =>
      Effect.suspend(() => {
        const began = now();
        const early = began + againNanos < paidUntil;
        if (at !== line || early || began < at.due || at.open >= maxOpen) {
          return Effect.void;
        }
        paidUntil = (paidUntil > began ? paidUntil : began) + againNanos;
        at.due = began + againNanos;
        at.open += 1;
        return call(
          egressVerify,
          { route: o.route },
          { timeout: answerMs }
        ).pipe(
          Effect.onExit((end) =>
            Effect.sync(() => {
              land(at, began, end);
            })
          ),
          Effect.forkIn(scope, { startImmediately: true }),
          Effect.asVoid
        );
      });

    yield* look.pipe(
      Effect.flatMap(fetchWhenDue),
      // Swallowed on purpose: every readiness check asks the same and reports it.
      Effect.exit,
      Effect.andThen(Effect.sleep(lookMs)),
      Effect.forever,
      Effect.forkIn(scope)
    );

    return {
      look,
      stands,
      wait,
      /** What the next fetch to end says is away, for those it kept waiting. */
      landed: Effect.suspend(() => Deferred.await(landing)),
    };
  });

export type RouteProof = Effect.Success<ReturnType<typeof routeProof>>;
