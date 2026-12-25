// A Google of one project for the tests: which APIs are on, who may read and change it, what it
// refuses, and how many times an operation is read before it is done. Beside it connect's lists,
// and the worker on Effect's TestClock. No engine, no connect, no Google.
import {
  listAccounts,
  listClients,
  listServices,
  request,
} from "connect/contracts";
import type { ServiceAccountRow } from "connect/contracts";
import { asSent, wentTo } from "connect/testing";
import type { Sent } from "connect/testing";
import { Effect, Fiber, Layer, Logger, Schema } from "effect";
import { TestClock } from "effect/testing";
import type { WideEvent } from "evlog";
import {
  CallFailed,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import type { IIIWorker, ObserveOptions, ObserveSource } from "iii-effect";
import { DeliveryPending, notify, withdraw } from "notify/contracts";

import { keeping, tick } from "../src/apis-when.ts";
import { Looks } from "../src/apis.ts";
import { functions } from "../src/functions.ts";
import { settings } from "../src/settings.ts";

export const NUMBER = "415104041262";
export const CLIENT_ID = `${NUMBER}-abc123.apps.googleusercontent.com`;
export const CHECK_MINUTES = 60;

const Batch = Schema.Struct({ serviceIds: Schema.Array(Schema.String) });
const batchOf = Schema.decodeUnknownSync(Batch);

type Client = (typeof listClients.output.Type.clients)[number];
type Listed = (typeof listServices.output.Type.services)[number];

export const client = (client_id: string, suite = "google"): Client => ({
  accounts_bound: [],
  client_id,
  default: true,
  name: suite,
  redirect_uri: "https://example.com/connect/callback",
  secret_set: true,
  services: [],
  state: "set",
  suite,
});

export const account = (
  name: string,
  more: Partial<ServiceAccountRow> = {}
): ServiceAccountRow => ({
  account: name,
  connected_at: "2026-01-01T00:00:00.000Z",
  default: false,
  display_name: name,
  identity: { id: name, name: `${name}@example.com` },
  labels: [],
  scopes: [],
  service: "google-cloud",
  services: ["google-cloud-enable", "google-cloud-services"],
  sign_in_url: "http://127.0.0.1:3111/connect/start",
  status: "connected",
  ...more,
});

const listed = (id: string): Listed => ({
  accounts: [],
  id,
  name: id,
  sign_in_url: "http://127.0.0.1:3111/connect/start",
  suite: "google",
  suite_name: "Google",
  takes: "sign_in",
});

/** Lets forked work and its calls run, without moving the clock. */
export const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 99 }));

interface Its {
  accounts: ServiceAccountRow[];
  clients: Client[];
  connectAnswers: boolean;
  /** Whether Google answers nothing but a 503. */
  down: boolean;
  /** Whether the notify worker is there. */
  notifies: boolean;
  /** The person's device does not take a notice yet, and notify keeps trying. */
  waits: boolean;
  /** Accounts Google lets change the project; every one unless given. */
  may?: readonly string[];
  on: Set<string>;
  /** Reads of an operation before it is done. */
  reads: number;
  /** APIs Google does not switch on, with what it answers. */
  refuses: Map<string, { code: string; status: number }>;
  services: string[];
  /** Whether Google refuses to say which APIs are on, to everyone. */
  unread: boolean;
}

export const world = () => {
  /** What the tests change: connect's lists, and Google. */
  const its: Its = {
    accounts: [account("work")],
    clients: [client(CLIENT_ID)],
    connectAnswers: true,
    down: false,
    notifies: true,
    on: new Set(["serviceusage.googleapis.com"]),
    reads: 0,
    refuses: new Map<string, { code: string; status: number }>(),
    services: ["gmail", "google-calendar", "google-cloud-enable"],
    unread: false,
    waits: false,
  };
  const sent: Sent[] = [];
  const events: WideEvent[] = [];
  const said: string[] = [];
  /** What reached the person. */
  const told: (typeof notify.input.Type)[] = [];
  /** The notices taken back, by their id. */
  const takenBack: string[] = [];
  // One state for every run, as a restart finds it.
  const state = memoryState();
  const observed: {
    readonly options: ObserveOptions;
    readonly source: ObserveSource;
    readonly target: string;
  }[] = [];
  const running = new Map<string, { apis: readonly string[]; left: number }>();

  const start = (apis: readonly string[]) => {
    const name = `operations/op-${running.size + 1}`;
    if (its.reads === 0) {
      for (const api of apis) {
        its.on.add(api);
      }
      return { body: { done: true, name, response: {} }, status: 200 };
    }
    running.set(name, { apis, left: its.reads });
    return { body: { name }, status: 200 };
  };
  const refusal = (status: number, code: string) => ({
    body: {
      error: { message: `private words about ${CLIENT_ID}`, status: code },
    },
    status,
  });
  const enable = (apis: readonly string[]) => {
    const refused = apis
      .map((api) => its.refuses.get(api))
      .find((each) => each !== undefined);
    return refused === undefined
      ? start(apis)
      : refusal(refused.status, refused.code);
  };
  const google = (asked: Sent) => {
    const [where = "", query = ""] = asked.path.split("?");
    if (its.down) {
      return refusal(503, "UNAVAILABLE");
    }
    if (where.startsWith("/v1/operations/")) {
      const name = where.slice("/v1/".length);
      const operation = running.get(name);
      if (operation === undefined) {
        return refusal(404, "NOT_FOUND");
      }
      operation.left -= 1;
      if (operation.left > 0) {
        return { body: { name }, status: 200 };
      }
      for (const api of operation.apis) {
        its.on.add(api);
      }
      return { body: { done: true, name, response: {} }, status: 200 };
    }
    if (its.may !== undefined && !its.may.includes(asked.account ?? "")) {
      return refusal(403, "PERMISSION_DENIED");
    }
    if (where.endsWith("services:batchGet")) {
      if (its.unread) {
        return refusal(403, "PERMISSION_DENIED");
      }
      return {
        body: {
          services: new URLSearchParams(query).getAll("names").map((name) => ({
            name,
            state: its.on.has(name.split("/").at(-1) ?? "")
              ? "ENABLED"
              : "DISABLED",
          })),
        },
        status: 200,
      };
    }
    return enable(
      where.endsWith("services:batchEnable")
        ? batchOf(asked.body).serviceIds
        : [where.split("/").at(-1)?.replace(":enable", "") ?? ""]
    );
  };

  const connect = serve(
    implement(listClients, () => Effect.succeed({ clients: its.clients })),
    implement(listServices, () =>
      its.connectAnswers
        ? Effect.succeed({ services: its.services.map(listed) })
        : Effect.die(new Error("connect is away"))
    ),
    implement(notify, (message) =>
      Effect.sync(() => {
        told.push(message);
        return { chat: "own", message: String(told.length) };
      }).pipe(
        Effect.filterOrFail(
          () => !its.waits,
          () => new DeliveryPending({})
        )
      )
    ),
    implement(withdraw, ({ deliveryId }) =>
      Effect.sync(() => {
        takenBack.push(deliveryId);
        return { status: "withdrawn" as const };
      })
    ),
    implement(listAccounts, () => Effect.succeed({ accounts: its.accounts })),
    implement(request, (input) =>
      Effect.sync(() => {
        const asked = asSent(input);
        sent.push(asked);
        return { account: input.account ?? "default", ...google(asked) };
      })
    )
  );
  const logs = Logger.layer([
    Logger.make(({ message }) => {
      said.push(String(message));
    }),
  ]);
  const layerOf = (byItself: boolean) =>
    (byItself
      ? Layer.mergeAll(keeping, tick.layer).pipe(Layer.provideMerge(functions))
      : functions
    ).pipe(
      Layer.provide(Looks.layer),
      Layer.provide(
        settings.of({ checkEveryMinutes: CHECK_MINUTES, pageSize: 25 })
      ),
      Layer.provideMerge(connect),
      Layer.provideMerge(
        testLayer({
          intercept: ({ functionId }, proceed) =>
            (functionId === notify.id || functionId === withdraw.id) &&
            !its.notifies
              ? Effect.fail(
                  new CallFailed({
                    code: "function_not_found",
                    functionId,
                    message: "notify is not running",
                  })
                )
              : proceed,
          onEvent: (event) => {
            events.push(event);
          },
          onObserve: (observer) => {
            observed.push(observer);
          },
          state,
        })
      ),
      Layer.provideMerge(logs),
      Layer.provideMerge(TestClock.layer())
    );

  return {
    events,
    its,
    observed,
    /** Runs on one worker, `byItself` with its observers, its fiber and its schedule. */
    run: async <A, E>(
      effect: Effect.Effect<A, E, IIIWorker | TestClock.TestClock>,
      byItself = false
    ) =>
      await Effect.runPromise(effect.pipe(Effect.provide(layerOf(byItself)))),
    said,
    sent,
    takenBack,
    told,
    /** Each request as one line, with the APIs a batch names. */
    asked: () =>
      sent.map((each) => {
        const line = `${each.account} ${wentTo(each).split("?")[0]}`;
        return each.path.endsWith(":batchEnable")
          ? `${line} ${batchOf(each.body).serviceIds.join(" ")}`
          : line;
      }),
  };
};

/** Moves the clock on, a second at a time, letting each due timer run. */
export const pass = (seconds: number) =>
  TestClock.adjust("1 second").pipe(
    Effect.andThen(settle),
    Effect.repeat({ times: seconds - 1 }),
    Effect.asVoid
  );

/** Runs `effect` with the clock moving `seconds` on beside it, and answers what it answers. */
export const during = <A, E, R>(
  seconds: number,
  effect: Effect.Effect<A, E, R>
) =>
  Effect.gen(function* moving() {
    const fiber = yield* Effect.forkChild(effect);
    yield* settle;
    yield* pass(seconds);
    return yield* Fiber.join(fiber);
  });
