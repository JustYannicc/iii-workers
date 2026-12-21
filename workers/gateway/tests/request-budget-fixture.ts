import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import { Effect, Layer, Redacted, Schema } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { layer as sqlLayer } from "iii-effect-adapters/sql-client";
import type { Route } from "pool-routing";

import { budgetedMessage } from "../src/request-budget-attempt.ts";
import { RequestBudget } from "../src/request-budget.ts";
import type {
  BudgetRequest,
  BudgetStore,
  QuotaRequest,
} from "../src/request-budget.ts";
import { routerWithStore } from "../src/routing/router.ts";
import type { Outcome, Ticket } from "../src/routing/router.ts";
import { meter } from "./routing-meter.ts";
import { replayStore } from "./routing-shadow.ts";

const open = () => Effect.void;
const now = 100_000;
const principal = {
  caller: "reader",
  credential: "fixture",
  team: "team",
  admin: false,
  entitlements: [],
  maxConcurrent: 4,
  expiresAt: now + 60_000,
};
const model = "version";
const provider = "lab";
type Endpoint = (typeof RequestBudget.Type)["routes"][number]["endpoint"];
const responses = "/v1/responses";
const quota = (account: string): Route => ({
  account,
  model,
  provider,
  billing: "quota",
  connected: true,
  healthy: true,
  aliases: [],
  restriction: null,
  maxStreams: 4,
  observedAt: now,
  windows: [
    {
      bucket: account,
      unit: "requests",
      kind: "quota",
      shared: false,
      limit: 20,
      remaining: 20,
      observedAt: now,
      resetAt: now + 60_000,
      periodMs: 60_000,
    },
  ],
});
export const first = quota("a");
export const second = quota("b");
export const outside = quota("c");
export const paid = meter(first, "paid", now);

export const create = (generate = true): BudgetRequest => ({
  method: "GET",
  target: responses,
  transport: "text",
  body: Buffer.from(
    JSON.stringify({
      type: "response.create",
      model,
      generate,
      event_id: "same",
    })
  ),
});

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(RequestBudget));
export const allowance = (
  requests?: number,
  path = ":memory:",
  endpoint: Endpoint = responses
) => {
  const db = new DatabaseSync(path);
  if (requests !== undefined) {
    db.exec("CREATE TABLE budget (value TEXT NOT NULL)");
    db.prepare("INSERT INTO budget VALUES (?)").run(
      JSON.stringify({
        requests,
        discovery: 1,
        routes: [{ endpoint, model, billing: "quota" }],
        debits: [],
      } satisfies typeof RequestBudget.Type)
    );
  }
  const read = () => {
    const value = db.prepare("SELECT value FROM budget").get()?.value;
    return Schema.is(Schema.String)(value) ? value : undefined;
  };
  const store: BudgetStore = {
    read: Effect.sync(read),
    swap: (expected, next) =>
      Effect.sync(
        () =>
          db
            .prepare("UPDATE budget SET value = ? WHERE value = ?")
            .run(next, expected).changes === 1
      ),
  };
  return {
    store,
    debits: () => decode(read()).debits,
    close: () => {
      db.close();
    },
  };
};

interface Recording {
  readonly ticket: Ticket;
  readonly request: QuotaRequest;
  readonly signal: AbortSignal;
}

export const fixture = (
  store: BudgetStore,
  routes: readonly Route[] = [first, second],
  endpoint: Endpoint = responses
) => {
  const sent: Recording[] = [];
  const control = {
    routes,
    current: (ticket: Ticket): Route | undefined =>
      control.routes.find((route) => route.account === ticket.account),
    reply: (_sent: Recording): Outcome | Promise<Outcome> => ({
      kind: "completed",
    }),
  };
  const options = {
    pool: "test",
    generation: 1,
    check: Effect.void,
    key: Redacted.make(randomUUID()),
    maxQueue: 2,
    maxWaitMs: 1000,
    pinMs: 1000,
    maxAgeMs: 60_000,
    inventory: Effect.sync(() => control.routes),
  };
  const db = replayStore(options);
  const router = routerWithStore(options, db);
  const verify = Effect.succeed(principal);
  const services = {
    store,
    router,
    verify: () => verify,
    slots: [first, second].map(
      ({ account }) => ({ account, provider, endpoint }) as const
    ),
    current: (ticket: Ticket) => control.current(ticket),
    send: async (
      ticket: Ticket,
      request: QuotaRequest,
      signal: AbortSignal
    ) => {
      const recording = { ticket, request, signal };
      sent.push(recording);
      return await control.reply(recording);
    },
  };
  const environment = Layer.merge(
    TestClock.layer(),
    sqlLayer().pipe(Layer.provide(testLayer()))
  );
  const run = async (
    input: BudgetRequest,
    signal = new AbortController().signal
  ) => {
    const message = budgetedMessage(services, input, signal);
    return await Effect.runPromise(
      Effect.gen(function* dispatch() {
        yield* TestClock.setTime(now);
        if (message.kind === "denied") {
          return message;
        }
        if (message.kind === "discovery") {
          return yield* message.read;
        }
        const request = {
          model: message.model,
          principal,
          verify,
          signal,
          metered: false,
          estimate: { requests: 1 },
        };

        let ticket = yield* router.admit(request, open);
        const attempt = (target: Ticket) =>
          message
            .attempt(target)
            .pipe(
              Effect.catch(() =>
                Effect.succeed({ kind: "unavailable" } as const)
              )
            );
        let result = yield* attempt(ticket);
        if (
          result.kind === "forwarded" &&
          result.value.kind === "rejected" &&
          !signal.aborted
        ) {
          ticket = yield* router.retry(
            ticket,
            result.value,
            request,
            open,
            Effect.void
          );
          result = yield* attempt(ticket);
        }
        yield* router.finish(
          ticket,
          result.kind === "forwarded" ? result.value : { kind: "interrupted" }
        );
        return result;
      }).pipe(
        Effect.catch(() => Effect.succeed({ kind: "refused" } as const)),
        Effect.provide(environment)
      )
    );
  };
  return { control, sent, run };
};
