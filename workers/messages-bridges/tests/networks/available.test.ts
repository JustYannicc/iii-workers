// Whether a network's sign-in can start, as connect asks it before drawing the row's start. The
// stand-ins answer as the real ones do:
// - `engine::functions::list` and `engine::workers::list` as iii 0.28.0's scratch engine answered
//   them (`pnpm engine`, then `pnpm call`): a function's `function_id`, `worker_name`,
//   `description`, `metadata`, `namespace` and `observer_count`; a worker's `name` and `status`
//   (`connected`, or `available` when known and not connected) among its other fields, the command
//   line itself listed as `iii-cli:call`;
// - `web-sessions::accounts::can-sign-in` as its contract answers (workers/web-sessions/src/
//   account-contracts.ts) and its handler refuses a site it does not know (src/sign-in-ready.ts);
// - the bridge's `/login/flows` as mautrix-twitter v0.2609.0 lists its one flow (pkg/connector/
//   login.go), behind bridgev2's provisioning API.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Layer, Predicate, Schema } from "effect";
import {
  call,
  defineFunction,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import { onTestFinished, test } from "vitest";
import { canSignIn, handOverStart, UnknownSite } from "web-sessions/contracts";

import { plain } from "../../../connect/src/steps-words.ts";
import { available } from "../../src/contracts.ts";
import { Machine } from "../../src/machine.ts";
import {
  availableLive,
  functionsList,
  workersList,
} from "../../src/sign-in-available.ts";
import { sessionReached } from "../../src/sign-in-left.ts";
import { secretGet } from "../../src/sign-in-waiting.ts";
import { X_SESSION_LEFT } from "../../src/sign-in-words.ts";

const SECRET = "bridge-secret-never-logged";
const X = "messages-bridges-twitter";
/** X's row as connect keeps it, for connect's own check of the words a row shows. */
const xRow = {
  accounts: "one",
  id: X,
  kept: "on_machine",
  name: "X",
  worker: "messages-bridges",
} as const;

const resolve = defineFunction({
  description: "Stand-in for iii's secrets worker.",
  id: "secrets::resolve",
  input: Schema.Struct({ ref: Schema.String }),
  output: Schema.Struct({ name: Schema.String, value: Schema.String }),
});

type Bridge = "answers" | "never_answers" | "refuses";

/** X's bridge on loopback: it lists its flow, refuses every request, or holds it unanswered. */
const bridgeAt = async (bridge: Bridge) => {
  const server = createServer((request, response) => {
    if (bridge === "never_answers") {
      return;
    }
    const allowed =
      bridge === "answers" &&
      request.headers.authorization === `Bearer ${SECRET}` &&
      request.url?.startsWith("/_matrix/provision/v3/login/flows") === true;
    response.writeHead(allowed ? 200 : 403, {
      "content-type": "application/json",
    });
    response.end(
      JSON.stringify(
        allowed
          ? {
              flows: [
                {
                  description: "Log in with your X account using your cookies",
                  id: "cookies",
                  name: "Cookies",
                },
              ],
            }
          : { errcode: "M_FORBIDDEN", error: "no" }
      )
    );
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(Predicate.isNotNull(address) && !Predicate.isString(address));
  return `http://127.0.0.1:${address.port}`;
};

const fn = (function_id: string, worker_name: string) => ({
  description: "",
  function_id,
  metadata: {},
  namespace: "default",
  observer_count: 0,
  worker_name,
});

const worker = (name: string, status: "connected" | "available") => ({
  function_count: 0,
  id: name,
  name,
  status,
});

interface World {
  readonly bridge: Bridge;
  readonly handOver: boolean;
  readonly browser: "connected" | "available" | "gone";
  readonly site: typeof canSignIn.output.Type | "unknown";
  /** Who may read a sign-in from the person's own browser that waits; none waits when left out. */
  readonly ownReaders?: readonly string[];
  /** The network an earlier sign-in reached a session of, and did not finish; none when left out. */
  readonly left?: string;
}

const everythingThere: World = {
  bridge: "answers",
  browser: "connected",
  handOver: true,
  site: { ready: true },
};

/** Asks, as connect does, whether a row's sign-in can start in `world`. */
const ask = async (world: Partial<World>, service = X, network = "twitter") => {
  const { bridge, browser, handOver, left, ownReaders, site } = {
    ...everythingThere,
    ...world,
  };
  const url = await bridgeAt(bridge);
  const functions = [
    fn("web-sessions::hand-over::status", "web-sessions"),
    ...(handOver ? [fn(handOverStart.id, "web-sessions")] : []),
  ];
  const workers = [
    worker("iii-cli:call", "connected"),
    worker("web-sessions", "connected"),
    ...(browser === "gone" ? [] : [worker("browser", browser)]),
  ];
  const served = serve(
    availableLive,
    implement(functionsList, () => Effect.succeed({ functions })),
    implement(workersList, () => Effect.succeed({ workers })),
    implement(canSignIn, ({ site: id }) =>
      site === "unknown"
        ? Effect.fail(new UnknownSite({ site: id }))
        : Effect.succeed(site)
    ),
    // A name iii's secrets does not hold answers null (secrets 0.2.4 on a scratch engine).
    implement(secretGet, () =>
      Effect.succeed(
        ownReaders === undefined ? null : { consumers: ownReaders }
      )
    ),
    implement(resolve, ({ ref }) =>
      Effect.succeed({ name: ref, value: ref === "secret://X" ? SECRET : "" })
    )
  ).pipe(
    Layer.provide(
      Layer.succeed(Machine, {
        bridges: [{ network, secret: "secret://X", url }],
        homeserver: url,
        token: "secret://MATRIX",
        user: "@owner:example.org",
      })
    ),
    Layer.provideMerge(
      testLayer({ caller: { worker: "connect" }, state: memoryState() })
    )
  );
  const started = Date.now();
  const answer = await Effect.runPromise(
    (left === undefined
      ? Effect.void
      : sessionReached("tab", "earlier", left)
    ).pipe(Effect.andThen(call(available, { service })), Effect.provide(served))
  );
  return { answer, took: Date.now() - started };
};

/** A false answer's words, checked as connect checks what a row shows. */
const why = (answer: typeof available.output.Type) => {
  assert.ok(!answer.available);
  assert.ok(plain(answer.why, xRow), answer.why);
  return answer.why;
};

/** Said on either answer, before an account is removed. */
const REMOVING =
  "If iii uses the sign-in from your own browser, X may sign you out there too.";

test("what removing an X account does elsewhere is plain enough for connect to say, startable or not", async () => {
  assert.ok(plain(REMOVING, xRow));
  const { answer } = await ask({ browser: "gone" });
  assert.equal(answer.removing, REMOVING);
});

test("a session an earlier sign-in left at X is said on either answer, and one of another network is not", async () => {
  const startable = await ask({ left: "twitter" });
  assert.ok(startable.answer.available);
  assert.equal(startable.answer.note, X_SESSION_LEFT);
  const blocked = await ask({ browser: "gone", left: "twitter" });
  assert.ok(!blocked.answer.available);
  assert.equal(blocked.answer.note, X_SESSION_LEFT);
  const other = await ask({ left: "another" });
  assert.equal(other.answer.note, undefined);
});

test("X's sign-in can start when its bridge answers and web-sessions, iii's browser and X's site are there", async () => {
  const { answer } = await ask({});
  assert.deepEqual(answer, {
    available: true,
    brings: ["x.com"],
    removing: REMOVING,
  });
});

for (const [world, words] of [
  [
    { handOver: false },
    "X's browser sign-in isn't available on this machine right now.",
  ],
  [
    { browser: "available" },
    "iii's browser isn't running on this machine right now, so X can't be signed in.",
  ],
  [
    { browser: "gone" },
    "iii's browser isn't running on this machine right now, so X can't be signed in.",
  ],
  [
    { site: "unknown" },
    "X's browser sign-in isn't set up on this machine yet.",
  ],
  [
    {
      site: {
        ready: false,
        reason: "not described",
        why: "unknown_site",
      },
    },
    "X's browser sign-in isn't set up on this machine yet.",
  ],
  [
    {
      site: {
        ready: false,
        reason: "iii's browser does not answer",
        why: "browser_unavailable",
      },
    },
    "iii's browser isn't running on this machine right now, so X can't be signed in.",
  ],
  [
    {
      site: {
        ready: false,
        reason: "route down",
        route_state: "down",
        why: "route_unavailable",
      },
    },
    "X's sign-in page can't be opened in iii's browser right now.",
  ],
  [
    { bridge: "refuses" },
    "X can't be signed in on this machine right now; try again in a moment.",
  ],
] as const satisfies readonly (readonly [Partial<World>, string])[]) {
  test(`X's row says it cannot start before anyone presses: ${words}`, async () => {
    const { answer } = await ask(world);
    assert.equal(why(answer), words);
  });
}

const noBrowser = {
  browser: "gone",
  handOver: false,
  site: "unknown",
} as const;

test("a sign-in from the person's own browser can start without iii's, but not without the bridge", async () => {
  const waiting = { ...noBrowser, ownReaders: ["messages-bridges"] };
  const started = await ask(waiting);
  assert.deepEqual(started.answer, {
    available: true,
    brings: ["x.com"],
    removing: REMOVING,
  });
  const { answer } = await ask({ ...waiting, bridge: "refuses" });
  assert.match(why(answer), /try again in a moment/u);
});

test("a waiting sign-in this worker may not read is none", async () => {
  const { answer } = await ask({ ...noBrowser, ownReaders: ["another"] });
  assert.ok(!answer.available);
});

test("a bridge that never answers is told as unavailable well within connect's 3 seconds", async () => {
  const { answer, took } = await ask({ bridge: "never_answers" });
  assert.equal(
    why(answer),
    "X can't be signed in on this machine right now; try again in a moment."
  );
  assert.ok(took < 2500, `answered after ${took} ms`);
});

test("a network that signs in without a browser asks only its bridge", async () => {
  const { answer } = await ask(
    { browser: "gone", handOver: false, site: "unknown" },
    "messages-bridges-whatsapp",
    "whatsapp"
  );
  assert.deepEqual(answer, { available: true });
});
