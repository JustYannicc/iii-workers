// Whether a request to connect's pages can carry headers nobody vouched for. A delivery is
// allowed, and a coding agent's key made, by a person's Tailscale login, a header `tailscale serve` sets for a browser on the
// tailnet and strips from anything else; that holds only while the http worker is reached through
// that front alone. Two things undo it, and connect checks both by asking itself:
//
// - http_exposed: the http worker also answers at one of this machine's own addresses (stock http
//   listens on every address), so any device that reaches the machine can go around the front
//   with headers of its choosing. Checked whether or not anyone may use those pages.
// - self_fetch: while deliveries are on or the operator named a person, iii's web worker fetches an address the http worker
//   answers at (its loopback address, public_url), so anything that can ask for a fetch (an agent
//   through web::fetch or the reader) could show such a page and answer it as the person.
//   Stock web allows loopback unless told otherwise; connect does not rest on that setting.
//
// Checked at start, every ten minutes and on every such page by someone allowed on it; the
// pages refuse while either holds, or while connect cannot tell (self_fetch_unknown).
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createConnection } from "node:net";
import { networkInterfaces } from "node:os";

import {
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  Ref,
  Schedule,
} from "effect";
import { call, implement, saidOnce, sayOnChange } from "iii-effect";

import { publicUrl } from "./accounts.ts";
import { functionsList, webFetch } from "./callees.ts";
import { markerPage } from "./contracts.ts";
import { Operator } from "./operator.ts";
import { notThroughHttp } from "./page-caller.ts";

/** Why deliveries are off: a code a person or a log can match, and the reason in words. */
export interface SelfFetchRefusal {
  readonly code: "http_exposed" | "self_fetch" | "self_fetch_unknown";
  readonly reason: string;
}

export interface PageTrust {
  /** Ask again now: why deliveries are off, if they are. */
  readonly check: Effect.Effect<Option.Option<SelfFetchRefusal>>;
  /** What the last check found, for the Accounts page. */
  readonly last: Effect.Effect<Option.Option<SelfFetchRefusal>>;
}

export class SelfFetch extends Context.Service<SelfFetch, PageTrust>()(
  "connect/SelfFetch"
) {}

/**
 * What this connect answers at MARKER_PATH through the http worker: made at start, so only this
 * process's own pages carry it. It proves an address is the http worker serving this connect, not
 * a TLS front on the same port, another service, or a redirect. Nothing secret.
 */
export const marker = randomUUID();
export const MARKER_PATH = "/connect/marker";

/**
 * What an address gave back: this connect's marker (the http worker serving it), anything else
 * (another listener, a refusal), a connection taken but no answer in time ("unknown", which tells
 * nothing), or a connection never taken in time ("unreached").
 */
export type Answer = "connect" | "other" | "unknown" | "unreached";

/** How the probe looks at this machine; tests stand in for both. */
export interface Machine {
  /** What `base` (an address, with public_url's path if it has one) gives back at MARKER_PATH. */
  readonly answers: (base: string) => Effect.Effect<Answer>;
  /** This machine's own addresses, other than loopback. */
  readonly addresses: Effect.Effect<readonly string[]>;
}

const ASK_MS = 3000;

/** The marker's address under `base`, as connect builds its links under public_url. */
export const markerUrl = (base: string) =>
  `${base.replace(/\/+$/u, "")}${MARKER_PATH}`;

const CONNECT_MS = 1500;

/**
 * Whether anything takes a connection at the address's host and port: taken, refused, or not in
 * time. Some of this machine's own addresses never take connect's own connection (a link-local
 * address, asked without its interface; a Tailscale IPv6 address on some systems) even where
 * other devices can reach them. A listener on every address is still caught at the addresses it
 * does take, and a listener too busy to take any is caught by loopback (exposedAt).
 */
const takesConnections = async (
  address: string
): Promise<"taken" | "refused" | "silent"> => {
  const url = new URL(address);
  const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
  const socket = createConnection({
    host: url.hostname.replaceAll(/^\[|\]$/gu, ""),
    port,
    timeout: CONNECT_MS,
  });
  const outcome = await Promise.race([
    once(socket, "connect").then(() => "taken" as const),
    once(socket, "timeout").then(() => "silent" as const),
    once(socket, "error").then(() => "refused" as const),
  ]).catch(() => "refused" as const);
  socket.destroy();
  return outcome;
};

/** What `base` gives back at MARKER_PATH. */
const askMarker = async (base: string): Promise<Answer> => {
  const taken = await takesConnections(base);
  if (taken !== "taken") {
    return taken === "silent" ? "unreached" : "other";
  }
  const signal = AbortSignal.timeout(ASK_MS);
  try {
    const response = await fetch(markerUrl(base), {
      redirect: "manual",
      signal,
    });
    const text = await response.text();
    return response.status === 200 && text.trim() === marker
      ? "connect"
      : "other";
  } catch {
    // A refused or failed connection is nothing there; running out of time tells nothing.
    return signal.aborted ? "unknown" : "other";
  }
};

export const servesConnect = (base: string) =>
  Effect.promise(async () => await askMarker(base));

/** The machine as it is: connect's own request, not following a redirect, and its interfaces. */
export const thisMachine: Machine = {
  addresses: Effect.sync(() =>
    Object.values(networkInterfaces())
      .flat()
      .flatMap((each) => {
        if (each === undefined) {
          return [];
        }
        // Loopback is asked about as CONNECT_HTTP_ADDRESS already.
        const { address, internal: loopback } = each;
        return loopback ? [] : [address];
      })
  ),
  answers: (url) => servesConnect(url),
};

// Any answer at all, a redirect included, means the address is reachable; only web's own address
// guard refusing it (blocked_host) means it is not.
const PROBE = {
  follow_redirects: false,
  max_bytes: 256,
  response_format: "text",
  timeout_ms: 5000,
} as const;

/** An address's root, which the http worker answers itself, so the probe never runs a page. */
const rootOf = (address: string) => {
  try {
    return Option.some(`${new URL(address).origin}/`);
  } catch {
    return Option.none<string>();
  }
};

/** The same port at another host, IPv6 in brackets. */
const atHost = (origin: string, host: string) => {
  const url = new URL(origin);
  url.hostname = host.includes(":") ? `[${host}]` : host;
  return url.origin;
};

const unknown = (why: string): Option.Option<SelfFetchRefusal> =>
  Option.some({
    code: "self_fetch_unknown",
    reason: `Connect could not tell whether iii's web worker can fetch this engine's own address (${why}), so nobody's word counts on connect's pages until it can: no sign-in is handed over and no key is made.`,
  });

type Verdict = "reached" | "refused" | "unknown";

/**
 * Why web::fetch settled nothing, as a kind: the call failed, or web answered with an error of its
 * own. Never the failure's message or web's error text, which may name the address it fetched or
 * pass on what answered there.
 */
type Unsettled = "call_failed" | "answered_error";

/** What a web::fetch call's end says: its verdict, and its kind when it is "unknown". */
interface Asked {
  readonly verdict: Verdict;
  readonly failure?: Unsettled;
}

const verdictOf = (
  exit: Exit.Exit<typeof webFetch.output.Type, unknown>
): Asked => {
  if (Exit.isFailure(exit)) {
    return { failure: "call_failed", verdict: "unknown" };
  }
  if (exit.value.ok) {
    return { verdict: "reached" };
  }
  if (exit.value.error === "blocked_host") {
    return { verdict: "refused" };
  }
  return { failure: "answered_error", verdict: "unknown" };
};

/** Which of this engine's addresses web::fetch is asked about: the http worker's, or the front. */
type Target = "own address" | "public_url";

/**
 * What web::fetch does with one address. A call that fails, or an answer that says neither, is
 * "unknown", and its kind is said once per change, under which address it was, never the address.
 */
const askWeb = ({
  target,
  url,
}: {
  readonly target: Target;
  readonly url: string;
}) =>
  Effect.gen(function* ask() {
    const exit = yield* Effect.exit(call(webFetch, { ...PROBE, url }));
    const verdict = verdictOf(exit);
    yield* sayOnChange(
      `Asking web::fetch about this engine's ${target}`,
      verdict.failure
    );
    return verdict.verdict;
  });

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/u;

const exposed = (where: readonly string[]): Option.Option<SelfFetchRefusal> =>
  Option.some({
    code: "http_exposed",
    reason: `The http worker answers at ${where.join(", ")}, not only on loopback, so any device that reaches this machine can call connect's pages around tailscale serve, with a Tailscale login of its choosing. Bind the http worker to 127.0.0.1 (its host setting); connect checks again within ten minutes.`,
  });

/** Where, besides loopback, the http worker answers connect's own request, and where it cannot tell. */
const exposedAt = (machine: Machine, httpAddress: string) =>
  Effect.gen(function* whereExposed() {
    if (!LOOPBACK.test(new URL(httpAddress).hostname)) {
      return { at: [httpAddress], unclear: [] };
    }
    const others = [
      ...new Set(
        (yield* machine.addresses)
          .map((host) => atHost(httpAddress, host))
          .filter((url) => url !== httpAddress)
      ),
    ];
    // Loopback in the same round: when even it takes no connection in time, the listener may be
    // too busy for any, and an address that took none is not believed closed.
    const [atLoopback, ...answers] = yield* Effect.forEach(
      [httpAddress, ...others],
      machine.answers,
      { concurrency: "unbounded" }
    );
    const busy = atLoopback === "unknown" || atLoopback === "unreached";
    return {
      at: others.filter((_, at) => answers[at] === "connect"),
      unclear: others.filter(
        (_, at) =>
          answers[at] === "unknown" || (busy && answers[at] === "unreached")
      ),
    };
  });

/** Whether web::fetch can reach the http worker, asked only while a person's word counts here. */
const selfFetching = (machine: Machine, httpAddress: string) =>
  Effect.gen(function* webReaches() {
    const listed = yield* call(functionsList, {}).pipe(
      saidOnce("Listing the engine's functions")
    );
    if (Option.isNone(listed)) {
      return unknown("the engine did not list its functions");
    }
    if (
      !listed.value.functions.some((each) => each.function_id === webFetch.id)
    ) {
      return Option.none<SelfFetchRefusal>();
    }
    if ((yield* machine.answers(httpAddress)) !== "connect") {
      return unknown(
        `connect's own marker does not come back from CONNECT_HTTP_ADDRESS, ${httpAddress}`
      );
    }
    const own = `${httpAddress}/`;
    // public_url is the front; asked about too when connect's marker comes back through it, under
    // its path as connect's links are, in case web reaches it.
    const base = yield* publicUrl;
    const front = Option.filter(rootOf(base), (url) => url !== own);
    const throughFront = Option.isSome(front)
      ? yield* machine.answers(base)
      : "other";
    if (throughFront === "unknown") {
      return unknown(`public_url, ${base}, did not answer in time`);
    }
    const asked = [
      { target: "own address" as const, url: own },
      ...(Option.isSome(front) && throughFront === "connect"
        ? [{ target: "public_url" as const, url: front.value }]
        : []),
    ];
    const targets = asked.map(({ url }) => url);
    const verdicts = yield* Effect.forEach(asked, askWeb, {
      concurrency: "unbounded",
    });
    const reached = targets.filter((_, at) => verdicts[at] === "reached");
    if (reached.length > 0) {
      return Option.some<SelfFetchRefusal>({
        code: "self_fetch",
        reason: `iii's web worker fetches this engine's own address (${reached.join(", ")}), so anything that can ask it to fetch could answer connect's pages as a person. Set web's allow_loopback to false; they come back on by themselves within ten minutes.`,
      });
    }
    const unclear = targets.filter((_, at) => verdicts[at] === "unknown");
    return unclear.length > 0
      ? unknown(`web::fetch neither reached nor refused ${unclear.join(", ")}`)
      : Option.none<SelfFetchRefusal>();
  });

/** The probe against a machine; `probe` is it against this one. */
export const probeOn = (machine: Machine) =>
  Effect.gen(function* probe() {
    const { allowLogins, deliverTo, httpAddress } = yield* Operator;
    // A person the operator named can make a coding agent's key with no delivery set up.
    const trusting =
      Object.keys(deliverTo).length > 0 || allowLogins.length > 0;
    if (httpAddress === null) {
      return trusting
        ? unknown("CONNECT_HTTP_ADDRESS is not an address")
        : Option.none<SelfFetchRefusal>();
    }
    const outside = yield* exposedAt(machine, httpAddress);
    if (outside.at.length > 0) {
      return exposed(outside.at);
    }
    // An address that did not answer in time might be the http worker: not believed open.
    if (outside.unclear.length > 0) {
      return unknown(
        `whether the http worker answers at ${outside.unclear.join(", ")}: no answer in time`
      );
    }
    return trusting
      ? yield* selfFetching(machine, httpAddress)
      : Option.none<SelfFetchRefusal>();
  }).pipe(
    // A defect is no reason to believe anyone: the pages stay off until the next check.
    Effect.catchCause(() => Effect.succeed(unknown("the check itself failed")))
  );

export const probe = probeOn(thisMachine);

/**
 * Checks at start and every ten minutes, and when a delivery page asks; logs what it finds.
 * Requests that ask while a check runs share it, so many requests start one check.
 */
export const selfFetchLayerOn = (machine: Machine) =>
  Layer.effect(
    SelfFetch,
    Effect.gen(function* selfFetch() {
      const context = yield* Effect.context<Effect.Services<typeof probe>>();
      const scope = yield* Effect.scope;
      const found = yield* Ref.make(Option.none<SelfFetchRefusal>());
      const running = yield* Ref.make(
        Option.none<Deferred.Deferred<Option.Option<SelfFetchRefusal>>>()
      );
      const checkOnce = probeOn(machine).pipe(
        Effect.provideContext(context),
        Effect.tap((refusal) => Ref.set(found, refusal)),
        Effect.tap((refusal) =>
          Option.isSome(refusal)
            ? Effect.logWarning(
                `connect's pages refuse (${refusal.value.code}): ${refusal.value.reason}`
              )
            : Effect.void
        )
      );
      // Whatever ends the check (an answer, a defect, the worker stopping, even before the check
      // began), every request waiting on it gets an answer, and the next request starts a new one.
      const stopped = yield* Deferred.make<Option.Option<SelfFetchRefusal>>();
      yield* Effect.addFinalizer(() =>
        Deferred.succeed(stopped, unknown("connect is stopping"))
      );
      const finish = (
        mine: Deferred.Deferred<Option.Option<SelfFetchRefusal>>,
        exit: Exit.Exit<Option.Option<SelfFetchRefusal>>
      ) =>
        Ref.set(running, Option.none()).pipe(
          Effect.andThen(
            Deferred.succeed(
              mine,
              Exit.isSuccess(exit)
                ? exit.value
                : unknown("the check itself failed")
            )
          )
        );
      const check = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* shared() {
          const mine = yield* Deferred.make<Option.Option<SelfFetchRefusal>>();
          const current = yield* Ref.modify(running, (now) =>
            Option.isSome(now) ? [now.value, now] : [mine, Option.some(mine)]
          );
          if (current === mine) {
            // Run outside the request, so a request that goes away leaves the others their answer.
            yield* checkOnce.pipe(
              Effect.onExit((exit) => finish(mine, exit)),
              Effect.forkIn(scope)
            );
          }
          return yield* restore(
            Effect.race(Deferred.await(current), Deferred.await(stopped))
          );
        })
      );
      yield* check.pipe(
        Effect.delay("5 seconds"),
        Effect.repeat(Schedule.spaced("10 minutes")),
        Effect.forkScoped
      );
      return { check, last: Ref.get(found) };
    })
  );

export const selfFetchLayer = selfFetchLayerOn(thisMachine);

/** The marker, through the http worker only, like every page. */
export const markerPageLive = implement(markerPage, () =>
  Effect.gen(function* markerPageHandler() {
    const refused = yield* notThroughHttp;
    if (Option.isSome(refused)) {
      return refused.value;
    }
    return {
      body: marker,
      headers: { "cache-control": "no-store", "content-type": "text/plain" },
      status_code: 200,
    };
  })
);
