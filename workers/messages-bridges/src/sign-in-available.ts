// Whether a network's sign-in can start on this machine now, for connect's row: connect asks as
// its page reads the list, within a few seconds, and only false hides the row's start, showing
// why in its place. False, in plain words, for what this worker can tell beforehand: the network's
// bridge does not answer a quick read, or, for a network that signs in in iii's browser (X),
// web-sessions' hand-over is not registered, iii's browser is not connected, or the network's site
// is not registered with web-sessions (or its sign-in page cannot open there now). A check that got
// no answer in time counts as available: an engine that did not say is never read as "cannot".
// Every read stays on this machine: the engine, web-sessions and the bridge on loopback.
import { fromConnect } from "connect/worker-steps";
import { Effect, Option, Schema } from "effect";
import { call, implement } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { canSignIn, handOverStart } from "web-sessions/contracts";

import { flowsOf } from "./bridges.ts";
import { available } from "./contracts.ts";
import { Machine } from "./machine.ts";
import { networkOf } from "./networks/index.ts";
import type { BrowserSignIn } from "./networks/network.ts";
import { note } from "./shared.ts";
import { bridgeForRow } from "./sign-in.ts";

/** How long the bridge's read may take: connect waits 3 seconds for the whole answer. */
const BRIDGE_SECONDS = 1.5;
/** How long each read of the engine or web-sessions may take, run beside the bridge's. */
const READ_BOUND = "1500 millis";
/** iii's stock browser worker, by its name on the engine (scripts/stock-workers.ts). */
const BROWSER = "browser";

/**
 * The engine's functions with the worker serving each, as iii 0.28 answers `engine::functions::list`
 * (`function_id`, `worker_name`, beside fields not read here).
 */
export const functionsList = defineFunction({
  description: "Lists the functions registered with the engine.",
  id: "engine::functions::list",
  input: Schema.Struct({
    include_internal: Schema.optionalKey(Schema.Boolean),
  }),
  output: Schema.Struct({
    functions: Schema.Array(
      Schema.Struct({
        function_id: Schema.String,
        worker_name: Schema.NullOr(Schema.String),
      })
    ),
  }),
});

/**
 * The workers on the engine, as iii 0.28 answers `engine::workers::list`: each with its `name` and
 * its `status` (`connected`, or `available` for one known but not connected), beside fields not
 * read here.
 */
export const workersList = defineFunction({
  description: "Lists the workers known to the engine.",
  id: "engine::workers::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    workers: Schema.Array(
      Schema.Struct({
        name: Schema.NullOr(Schema.String),
        status: Schema.String,
      })
    ),
  }),
});

/** Why a sign-in cannot start, as the row says it, in the network's name. */
const WHY = {
  bridge: (label: string) =>
    `${label} can't be signed in on this machine right now; try again in a moment.`,
  browser: (label: string) =>
    `iii's browser isn't running on this machine right now, so ${label} can't be signed in.`,
  handOver: (label: string) =>
    `${label}'s browser sign-in isn't available on this machine right now.`,
  site: (label: string) =>
    `${label}'s browser sign-in isn't set up on this machine yet.`,
  tab: (label: string) =>
    `${label}'s sign-in page can't be opened in iii's browser right now.`,
} as const;
type Cannot = keyof typeof WHY;

/** A read's answer, or none when it failed or took longer than READ_BOUND. */
const bounded = <A, E, R>(read: Effect.Effect<A, E, R>) =>
  read.pipe(
    Effect.option,
    Effect.timeoutOption(READ_BOUND),
    Effect.map(Option.flatten)
  );

/** What web-sessions says of the network's site: ready, or which of WHY it comes to. */
const siteReadiness = (site: string) =>
  call(canSignIn, { site }).pipe(
    Effect.map((answer): Cannot | "ready" => {
      if (answer.ready) {
        return "ready";
      }
      if (answer.why === "browser_unavailable") {
        return "browser";
      }
      return answer.why === "route_unavailable" ? "tab" : "site";
    }),
    // A site web-sessions does not know, or that is not this worker's, is not set up for it.
    Effect.catchTags({
      NotAllowed: () => Effect.succeed("site" as const),
      UnknownSite: () => Effect.succeed("site" as const),
    })
  );

/** What of a browser sign-in is missing on this machine; none when nothing is, or none could be told. */
const browserCannot = (signIn: BrowserSignIn) =>
  Effect.gen(function* missing() {
    const [functions, workers, site] = yield* Effect.all(
      [
        bounded(call(functionsList, { include_internal: true })),
        bounded(call(workersList, {})),
        bounded(siteReadiness(signIn.site)),
      ],
      { concurrency: "unbounded" }
    );
    if (
      Option.isSome(functions) &&
      !functions.value.functions.some(
        (each) => each.function_id === handOverStart.id
      )
    ) {
      return "handOver" as const;
    }
    if (
      Option.isSome(workers) &&
      !workers.value.workers.some(
        (each) => each.name === BROWSER && each.status === "connected"
      )
    ) {
      return "browser" as const;
    }
    return Option.isSome(site) && site.value !== "ready"
      ? site.value
      : undefined;
  });

export const availableLive = implement(available, ({ service }) =>
  Effect.gen(function* answering() {
    yield* fromConnect;
    const { bridges } = yield* Machine;
    const bridge = bridgeForRow(bridges, service);
    if (bridge === undefined) {
      yield* note({ available: false, cannot: "no_bridge" });
      return {
        available: false,
        why: "This network can't be signed in on this machine.",
      } as const;
    }
    const network = networkOf(bridge.network);
    const { browserSignIn } = network;
    const [answers, browser] = yield* Effect.all(
      [
        // Any answer but a list of its ways to sign in, in time, is a bridge that cannot sign in now.
        flowsOf(bridge, BRIDGE_SECONDS).pipe(
          Effect.timeoutOption(READ_BOUND),
          Effect.map(Option.isSome),
          Effect.orElseSucceed(() => false)
        ),
        browserSignIn === undefined
          ? Effect.succeed(undefined)
          : browserCannot(browserSignIn),
      ],
      { concurrency: "unbounded" }
    );
    const cannot: Cannot | undefined = answers ? browser : "bridge";
    yield* note({
      available: cannot === undefined,
      cannot,
      network: bridge.network,
    });
    return cannot === undefined
      ? ({ available: true } as const)
      : ({ available: false, why: WHY[cannot](network.label) } as const);
  })
);
