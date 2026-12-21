// The vault's request rules over its real socket, without a database: which
// operation may write which slot, what a read may carry, the lease the swap
// needs, and the readiness probe's one-use tickets. The journal is a
// stand-in; the socket, the vault code and the SDK layer are real.
import "iii-effect/private";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";

import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { testLayer } from "iii-effect";
import { LeaseLost } from "iii-effect-adapters/generation";
import { onTestFinished, test } from "vitest";

import type { AccountAudit } from "../src/proxy/account-audit.ts";
import { serveVault, swapLeaseMs } from "../src/proxy/vault.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {}) {}

const envelope = () => randomBytes(48).toString("base64url");
const account = "slot-a";
const ttlMs = 30_000;

interface Body {
  readonly account: string;
  readonly expected: string;
  readonly value: string;
}
interface Reply {
  readonly status: number;
  readonly body: string;
}
type Ask = (body: Body, headers?: Record<string, string>) => Promise<Reply>;

const send =
  (socket: string, key: string): Ask =>
  async (body, headers = {}) => {
    const answer = Promise.withResolvers<Reply>();
    const req = httpRequest(
      {
        socketPath: socket,
        method: "POST",
        path: "/vault",
        headers: { authorization: `Bearer ${key}`, ...headers },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
        });
        response.on("end", () => {
          answer.resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf-8"),
          });
        });
        response.on("error", answer.reject);
      }
    );
    req.on("error", answer.reject);
    req.end(JSON.stringify(body));
    return await answer.promise;
  };

interface Setup {
  readonly service?: boolean;
  readonly current?: string;
  readonly available?: Effect.Effect<undefined, LeaseLost>;
  readonly isAvailable?: Effect.Effect<boolean, LeaseLost>;
  readonly holds?: (forMs: number) => Effect.Effect<void, Refused>;
  readonly onResolve?: Effect.Effect<void>;
  readonly readiness?: (ticket: string, ask: Ask) => Promise<boolean>;
}

const vault = (setup: Setup = {}) =>
  Effect.gen(function* openVault() {
    const dir = mkdtempSync("/tmp/vault-rules-");
    onTestFinished(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const socket = `${dir}/vault`;
    const key = randomBytes(32).toString("hex");
    const records = new Map([
      [`pool.${account}`, setup.current ?? envelope()],
      [`pool-key.${account}`, "service-key"],
    ]);
    const performed: string[] = [];
    const state = { swaps: 0, performed };
    const audit: AccountAudit = {
      available: () => setup.available ?? Effect.undefined,
      isAvailable: () => setup.isAvailable ?? Effect.succeed(true),
      perform: (_account, operation, swap) =>
        Effect.gen(function* recordIntent() {
          const outcome = yield* swap.pipe(
            Effect.catchCause(() => Effect.succeed("uncertain" as const))
          );
          state.performed.push(`${operation}:${outcome}`);
          if (outcome !== "applied") {
            return yield* new LeaseLost();
          }
        }),
    };
    const named = Schema.decodeUnknownSync(
      Schema.Struct({ name: Schema.String })
    );
    const backend = testLayer({
      name: "gateway",
      intercept: ({ functionId, payload }) => {
        if (functionId === "secrets::status") {
          return Effect.succeed({ key: { ok: true } });
        }
        if (functionId === "secrets::get") {
          const { name } = named(payload);
          return Effect.succeed({
            name,
            ref: `secret://${name}`,
            store: "vault",
            backend: "fixture",
            consumers: ["gateway"],
          });
        }
        if (functionId === "secrets::resolve") {
          const { ref } = Schema.decodeUnknownSync(
            Schema.Struct({ ref: Schema.String })
          )(payload);
          const name = ref.slice("secret://".length);
          return (setup.onResolve ?? Effect.void).pipe(
            Effect.andThen(
              Effect.sync(() => ({ name, value: records.get(name) ?? "" }))
            )
          );
        }
        if (functionId === "secrets::compare-and-set") {
          const write = Schema.decodeUnknownSync(
            Schema.Struct({
              name: Schema.String,
              expected: Schema.String,
              value: Schema.String,
            })
          )(payload);
          state.swaps += 1;
          const swapped = records.get(write.name) === write.expected;
          if (swapped) {
            records.set(write.name, write.value);
          }
          return Effect.succeed({ swapped });
        }
        return Effect.die("unexpected operation");
      },
    });
    const ask = send(socket, key);
    const { verify } = yield* serveVault({
      ttlMs,
      audit,
      check: Effect.void,
      holds: setup.holds ?? (() => Effect.void),
      socket,
      key,
      accounts: [account],
      serviceAccounts: setup.service === true ? [account] : [],
      expectedBackend: "fixture",
      readiness: async (_signal, ticket) =>
        (await setup.readiness?.(ticket, ask)) ?? false,
    }).pipe(Effect.provide(backend));
    return { ask, records, state, verify };
  });

const run = async <A>(effect: Effect.Effect<A, unknown>) =>
  await Effect.runPromise(effect);
const wait = <A>(promise: Promise<A>) =>
  Effect.promise(async () => await promise);
const read: Body = { account, expected: "", value: "" };

const claim = { "x-pool-operation": "refresh", "x-pool-step": "claim" };
const operations = [
  "refresh",
  "account.enroll",
  "account.sign_in",
  "account.retire",
  "something.else",
  undefined,
] as const;
const allowed = (
  operation: (typeof operations)[number],
  service: boolean,
  empty: boolean
) =>
  (operation === "refresh" && !service && !empty) ||
  (operation === "account.enroll" && service && empty) ||
  (operation === "account.sign_in" && !service);

for (const service of [false, true]) {
  for (const empty of [false, true]) {
    for (const operation of operations) {
      const ok = allowed(operation, service, empty);
      const slot = service ? "a service slot" : "an account slot";
      const from = empty ? "empty" : "a record";
      test(`${operation ?? "no operation"} on ${slot} from ${from}: ${ok ? "swaps once" : "refused, nothing sent"}`, async () => {
        const current = empty ? "empty" : envelope();
        const value = envelope();
        const result = await run(
          Effect.gen(function* writeOnce() {
            const opened = yield* vault({ service, current });
            const headers: Record<string, string> =
              operation === undefined ? {} : { "x-pool-operation": operation };
            const reply = yield* wait(
              opened.ask(
                { account, expected: current, value },
                operation === "refresh" ? claim : headers
              )
            );
            return {
              status: reply.status,
              swaps: opened.state.swaps,
              stored: opened.records.get(`pool.${account}`),
            };
          }).pipe(Effect.scoped)
        );
        assert.deepEqual(
          result,
          ok
            ? { status: 200, swaps: 1, stored: value }
            : { status: 403, swaps: 0, stored: current }
        );
      });
    }
  }
}

test("a read carrying an operation is refused, and a plain read answers", async () => {
  const current = envelope();
  const replies = await run(
    Effect.gen(function* readTwice() {
      const { ask } = yield* vault({ current });
      const marked = yield* wait(ask(read, claim));
      const plain = yield* wait(ask(read));
      return [marked, plain];
    }).pipe(Effect.scoped)
  );
  assert.deepEqual(replies, [
    { status: 403, body: "" },
    { status: 200, body: current },
  ]);
});

test("a step header outside a refresh is refused, and nothing is sent", async () => {
  const step = { "x-pool-step": "claim" };
  const result = await run(
    Effect.gen(function* askWithStep() {
      const plain = yield* vault({ current: envelope() });
      const current = plain.records.get(`pool.${account}`) ?? "";
      const signIn = yield* wait(
        plain.ask(
          { account, expected: current, value: envelope() },
          { ...step, "x-pool-operation": "account.sign_in" }
        )
      );
      const reading = yield* wait(plain.ask(read, step));
      const service = yield* vault({ service: true, current: "empty" });
      const enroll = yield* wait(
        service.ask(
          { account, expected: "empty", value: envelope() },
          { ...step, "x-pool-operation": "account.enroll" }
        )
      );
      return {
        replies: [signIn, reading, enroll],
        swaps: plain.state.swaps + service.state.swaps,
      };
    }).pipe(Effect.scoped)
  );
  assert.deepEqual(result, {
    replies: [
      { status: 403, body: "" },
      { status: 403, body: "" },
      { status: 403, body: "" },
    ],
    swaps: 0,
  });
});

test("a slot the journal holds refuses reads and writes, and nothing is sent", async () => {
  const current = envelope();
  const result = await run(
    Effect.gen(function* askHeld() {
      const { ask, state } = yield* vault({
        current,
        available: Effect.fail(new LeaseLost()),
      });
      const plain = yield* wait(ask(read));
      const write = yield* wait(
        ask(
          { account, expected: current, value: envelope() },
          { "x-pool-operation": "account.sign_in" }
        )
      );
      return [plain.status, write.status, state.swaps];
    }).pipe(Effect.scoped)
  );
  assert.deepEqual(result, [403, 403, 0]);
});

const attempt = (lease: boolean) =>
  Effect.gen(function* writeWithLease() {
    const asked: number[] = [];
    const current = envelope();
    const { ask, state } = yield* vault({
      current,
      holds: (forMs) =>
        Effect.suspend(() => {
          asked.push(forMs);
          return lease ? Effect.void : Effect.fail(new Refused());
        }),
    });
    const reply = yield* wait(
      ask(
        { account, expected: current, value: envelope() },
        { "x-pool-operation": "account.sign_in" }
      )
    );
    return {
      status: reply.status,
      swaps: state.swaps,
      asked,
      performed: state.performed,
    };
  }).pipe(Effect.scoped);

test("the swap needs the lease to outlast its timeout, and sends nothing without it", async () => {
  const lease = swapLeaseMs(ttlMs);
  assert.equal(lease, 11_000);
  assert.deepEqual(await run(attempt(false)), {
    status: 403,
    swaps: 0,
    asked: [lease],
    performed: ["account.sign_in:denied"],
  });
  assert.deepEqual(await run(attempt(true)), {
    status: 200,
    swaps: 1,
    asked: [lease],
    performed: ["account.sign_in:applied"],
  });
});

const slowLease = (tookMs: number) =>
  Effect.gen(function* writeAfterSlowCheck() {
    const current = envelope();
    const { ask, state } = yield* vault({
      current,
      holds: () => TestClock.adjust(tookMs),
    });
    const reply = yield* wait(
      ask(
        { account, expected: current, value: envelope() },
        { "x-pool-operation": "account.sign_in" }
      )
    );
    return {
      status: reply.status,
      swaps: state.swaps,
      performed: state.performed,
    };
  }).pipe(Effect.scoped, Effect.provide(TestClock.layer()));

test("a lease check slower than half the margin sends nothing", async () => {
  const margin = swapLeaseMs(ttlMs) - 10_000;
  assert.equal(margin, 1000);
  const budget = margin / 2;
  assert.deepEqual(await run(slowLease(budget)), {
    status: 403,
    swaps: 0,
    performed: ["account.sign_in:denied"],
  });
  assert.deepEqual(await run(slowLease(budget - 1)), {
    status: 200,
    swaps: 1,
    performed: ["account.sign_in:applied"],
  });
});

test("a readiness ticket reads each slot once, never writes, and ends with the call", async () => {
  const seen: Reply[] = [];
  let issued = "";
  const result = await run(
    Effect.gen(function* probe() {
      const opened = yield* vault({
        service: true,
        current: "empty",
        readiness: async (ticket, ask) => {
          issued = ticket;
          const ticketed = { "x-pool-probe": ticket };
          seen.push(
            await ask(read, ticketed),
            await ask(read, ticketed),
            await ask(
              { account, expected: "empty", value: envelope() },
              { ...ticketed, "x-pool-operation": "account.enroll" }
            )
          );
          return true;
        },
      });
      yield* opened.verify;
      const swapsDuringProbe = opened.state.swaps;
      // The service key was never read during the call, so only the
      // ticket's end can refuse it now.
      const late = yield* wait(
        opened.ask(
          { account, expected: "", value: "key" },
          { "x-pool-probe": issued }
        )
      );
      const write = yield* wait(
        opened.ask(
          { account, expected: "empty", value: envelope() },
          { "x-pool-operation": "account.enroll" }
        )
      );
      return { swapsDuringProbe, late: late.status, write: write.status };
    }).pipe(Effect.scoped)
  );
  assert.deepEqual(
    seen.map((reply) => reply.status),
    [200, 403, 403]
  );
  assert.equal(seen[0]?.body, "empty");
  assert.deepEqual(result, { swapsDuringProbe: 0, late: 403, write: 200 });
});

const probeOnce = (setup: Setup) =>
  Effect.gen(function* probeWith() {
    const statuses: number[] = [];
    const opened = yield* vault({
      ...setup,
      readiness: async (ticket, ask) => {
        const reply = await ask(read, { "x-pool-probe": ticket });
        statuses.push(reply.status);
        return reply.status === 200;
      },
    });
    const ready = yield* Effect.isSuccess(opened.verify);
    return { ready, statuses };
  }).pipe(Effect.scoped);

test("a probe read needs the journal's answer, but not an idle slot", async () => {
  assert.deepEqual(
    await run(probeOnce({ isAvailable: Effect.fail(new LeaseLost()) })),
    { ready: false, statuses: [403] }
  );
  assert.deepEqual(
    await run(
      probeOnce({
        available: Effect.fail(new LeaseLost()),
        isAvailable: Effect.succeed(false),
      })
    ),
    { ready: true, statuses: [200] }
  );
});

test("a probe read still running when readiness ends is cancelled", async () => {
  const started = Promise.withResolvers<undefined>();
  const interrupted = Promise.withResolvers<undefined>();
  let pending: Promise<Reply> | undefined;
  const outcome = await run(
    Effect.gen(function* cancelInFlight() {
      const opened = yield* vault({
        onResolve: Effect.sync(() => {
          started.resolve(undefined);
        }).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() =>
            Effect.sync(() => {
              interrupted.resolve(undefined);
            })
          )
        ),
        readiness: async (ticket, ask) => {
          pending = ask(read, { "x-pool-probe": ticket });
          await started.promise;
          return true;
        },
      });
      yield* opened.verify;
      yield* wait(interrupted.promise);
      const reply = pending ?? Promise.reject(new Error("no read was sent"));
      return yield* wait(
        reply
          .then((answer) => `answered ${answer.status}`)
          .catch(() => "closed")
      );
    }).pipe(Effect.scoped)
  );
  assert.equal(outcome, "closed");
});
