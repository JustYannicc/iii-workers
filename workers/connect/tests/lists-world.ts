// Connect with a worker behind each list of its page that says something of other workers: Slack's says
// who it acts as (accounts), one has a key of its own (connections), one works without an account
// (services). All answer alike, as a test has them.
import assert from "node:assert/strict";

import { Clock, Effect, Exit, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import {
  connectionsContract,
  defineFunction,
  implement,
  serve,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { onTestFinished } from "vitest";

import { workersList } from "../src/callees.ts";
import { listConnectionsLive } from "../src/connections-list.ts";
import { isServiceAccount, listServices } from "../src/contracts.ts";
import type { Service } from "../src/contracts.ts";
import { Declared, judge } from "../src/declared-entries.ts";
import { registerDeclared } from "../src/declared.ts";
import { listAccountsLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { listServicesLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";
import { caller, notes, PAGE, register } from "./refusal-fixture.ts";

const provider = await startProvider();
provider.keys.set("key-of-ada", { email: "ada@example.com", id: "U0ADA" });
provider.keys.set("another-key-of-ada", {
  email: "ada@example.com",
  id: "U0ADA",
});
provider.keys.set("key-of-bo", { email: "bo@example.com", id: "U0BO" });

const slack: Service = {
  api: { base_url: provider.service.api.base_url },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  connecting: { key_from: { url: "https://slack.example.com/keys" } },
  id: "slack",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Slack",
};
const declaredWith = (secret: string) => ({
  entries: judge(
    [
      {
        acts_as: { people: "ids.*", read: "slack::who" },
        description: slack,
        owner: "slack",
        store_as: { readers: ["slack"], secret },
      },
    ],
    true
  ),
  file: "read" as const,
  loopback: true,
  outcomes: new Map(),
  suiteRefused: new Map(),
  workerRefused: new Set<string>(),
});

type Connect = Layer.Success<ReturnType<typeof makeWorld>["layer"]>;
/** How often the service was asked who a key is of. */
export const checks = () =>
  provider.apiCalls.filter((call) => call.includes("/api/me")).length;

/** Every service is away until what this gives is called, or the test is over. */
export const servicesAway = () => {
  provider.meStatus = 503;
  const back = () => {
    provider.meStatus = undefined;
  };
  onTestFinished(back);
  return back;
};

/** How long a worker takes for its answer, and what that is: none when it never comes. */
export type Answers = (times: number) => {
  readonly after: number;
  /** Whom Slack's acts as, in place of what `works` says. */
  readonly ids?: readonly string[];
  readonly works?: boolean;
};

const ownRead = (id: string) =>
  defineFunction({
    description: "Reads something of the worker's own.",
    id,
    input: Schema.Struct({}),
    output: Schema.Json,
    readOnly: true,
  });

/** A worker that says it needs a key of its own, and which read tells whether that works. */
const declaring = (worker: string, read: string) =>
  implement(connectionsContract(worker), () =>
    Effect.succeed({
      needs: [{ key: { setting: "api_key" } }],
      works: { not_set: [], read, refused: [] },
    })
  );

/**
 * A worker for each list, all answering alike, and what connect asked and told. With `alsoOwnKey` the
 * read of the one that works without an account says too whether its key works.
 */
export const world = (
  answers: Answers,
  { alsoOwnKey = false, secret = "SLACK_{ACCOUNT}_USER_TOKEN" } = {}
) => {
  const called: string[] = [];
  /** What connect keeps can't be read while this is so. */
  const records = { away: false };
  const made = makeWorld({}, ({ functionId }, proceed) => {
    called.push(functionId);
    return records.away && functionId === "state::get"
      ? Effect.die(new Error("not now"))
      : proceed;
  });
  const { close, run } = open(made);
  onTestFinished(close);
  const times = new Map<string, number>();
  let clock: Clock.Clock | undefined;
  const answering = (id: string) =>
    implement(ownRead(id), () =>
      Effect.gen(function* answer() {
        const before = times.get(id) ?? 0;
        times.set(id, before + 1);
        const { after, ids, works } = answers(before);
        // By the test's clock: the engine beside it has its own.
        yield* Effect.sleep(after).pipe(
          Effect.provideService(Clock.Clock, clock ?? (yield* Clock.Clock))
        );
        if (id === "slack::who" && ids !== undefined) {
          return { ids };
        }
        if (works === undefined) {
          return yield* Effect.never;
        }
        // Slack's says who it acts as: somebody else where its settings are wrong.
        return id === "slack::who"
          ? { ids: works ? ["U0ADA"] : ["U0ELSE"] }
          : works || (yield* Effect.die(new Error("not now")));
      })
    );
  const engine = serve(
    answering("slack::who"),
    answering("keyed::status"),
    answering("notes::own"),
    declaring("keyed", "keyed::status"),
    ...(alsoOwnKey ? [declaring("notes", "notes::own")] : []),
    implement(workersList, () =>
      Effect.succeed({
        workers: ["slack", "keyed", "notes"].map((name) => ({
          id: name,
          name,
          status: "connected",
        })),
      })
    )
  );
  const exercise = async (
    scenario: Effect.Effect<void, unknown, Connect | IIIWorker>
  ) => {
    const exit = await run(
      Effect.gen(function* start() {
        yield* TestClock.setTime(Date.parse("2026-12-01T00:00:00.000Z"));
        clock = yield* Clock.Clock;
        yield* registerDeclared;
        yield* register({
          ...notes,
          connecting: {
            adds: "sharing",
            key_from: { url: "https://notes.example.com/keys" },
            without: { has: "Notes", read: "notes::own" },
          },
        });
        yield* linkNewKeyLive.handler({ key: "key-of-ada", service: "slack" });
        called.length = 0;
        yield* scenario;
      }).pipe(
        Effect.provideService(Declared, declaredWith(secret)),
        Effect.provide(Layer.merge(engine, TestClock.layer()))
      )
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
  };
  const count = (...ids: readonly string[]) =>
    called.filter((id) => ids.includes(id)).length;
  return { called, count, exercise, made, records };
};

export const accounts = listAccountsLive.handler({}).pipe(
  Effect.map(({ accounts: rows }) => {
    const row = rows
      .filter(isServiceAccount)
      .find(({ service }) => service === "slack");
    return row?.use_checking === true
      ? "checking"
      : (row?.not_used_by ?? row?.proof);
  })
);
export const services = listServicesLive.handler({}).pipe(
  caller(listServices.id, PAGE),
  Effect.map(({ services: rows }) => {
    const without = rows.find(({ id }) => id === "notes")?.without;
    return without?.checking === true ? "checking" : without?.state;
  })
);
export const connections = listConnectionsLive.handler({}).pipe(
  Effect.map(({ workers }) => {
    const status = workers.find(({ worker }) => worker === "keyed")?.status;
    return status?.checking === true ? "checking" : status?.state;
  })
);
