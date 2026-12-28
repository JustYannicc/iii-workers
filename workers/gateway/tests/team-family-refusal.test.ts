import "iii-effect/private";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Redacted } from "effect";
import { SqlClient } from "effect/sql";
import { test } from "vitest";

import { fallbackProof } from "../src/routing/claude-fallback.ts";
import type { TeamConfig } from "../src/team/config.ts";
import { socketDoor } from "../src/team/managed.ts";
import { opus, route } from "./claude-routes.ts";
import { header, send } from "./team-claude-proxy.ts";
import { owner } from "./team-managed-owner.ts";
import { ordinaryConfig } from "./team-ordinary-sidecar.ts";
import { postgres } from "./team-postgres.ts";
import { accepting } from "./team-socket-fixture.ts";
import { directory, vaultFixture } from "./team-vault-fixture.ts";

const fable = "claude-fable-5-2";
const hour = 3600;
const alone = { "x-pool-rests": "family" };

// How many hours each account's Fable week is empty for, once Claude has
// refused it there. Until then every limit has room.
type Weeks = Readonly<Record<string, number>>;

// A proxy whose Fable weeks run out on the first request. From then on its
// readings show that, as the real one's do, and it serves the other families.
const proxy = (
  config: TeamConfig,
  weeks: Weeks,
  headers: Readonly<Record<string, string>>
) =>
  Effect.gen(function* listen() {
    const calls: string[] = [];
    const empty = new Set<string>();
    const observedAt = Date.now() - 100;
    const row = (account: string, model: string) => {
      // With the larger balance and the week that ends first, one is asked first.
      const r = route(model, account, [], account === "one" ? 9000 : 8000);
      const [, week] = r.windows;
      assert.ok(week);
      const reset = observedAt + (weeks[account] ?? 100) * hour * 1000;
      return {
        ...r,
        aliases: [],
        observedAt,
        windows: [
          ...r.windows.map((w) => ({
            ...w,
            observedAt,
            resetAt: observedAt + hour * 1000,
          })),
          {
            ...week,
            bucket: `${account}-seven_day_fable`,
            remaining: empty.has(account) ? 0 : week.remaining,
            observedAt,
            resetAt: reset,
          },
        ],
      };
    };
    const server = createServer((req, res) => {
      req.resume();
      if (req.url === "/vault-ready") {
        res.end(JSON.stringify(config.slots));
        return;
      }
      if (req.url === "/accounting") {
        res.end("[]");
        return;
      }
      if (req.url === "/inventory") {
        res.end(
          JSON.stringify(
            config.accounts.flatMap((account) => [
              row(account, opus),
              row(account, fable),
            ])
          )
        );
        return;
      }
      const account = String(req.headers["x-pool-account"]);
      const model = String(req.headers["x-pool-model"]);
      const proof = empty.has(account)
        ? Redacted.value(fallbackProof(row(account, model)))
        : undefined;
      const proven = req.headers[header] === proof;
      calls.push(
        `${account} ${model === fable ? "fable" : "opus"}${proven ? "" : " unproven"}`
      );
      if (model === fable && account in weeks) {
        empty.add(account);
        res
          .writeHead(429, {
            ...headers,
            "retry-after": String((weeks[account] ?? 0) * hour),
          })
          .end();
        return;
      }
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(
          '{"content":[{"type":"text","text":"ok"}],"usage":{"input_tokens":2,"output_tokens":1}}'
        );
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        server.closeAllConnections();
        server.close();
      })
    );
    server.listen(config.proxySocket);
    yield* Effect.promise(async () => {
      await once(server, "listening");
    });
    return calls;
  });

const pool = (
  accounts: readonly string[],
  weeks: Weeks,
  headers: Readonly<Record<string, string>> = alone
) =>
  Effect.gen(function* start() {
    const dir = yield* directory;
    const config = ordinaryConfig(dir, accounts);
    const calls = yield* proxy(config, weeks, headers);
    const active = yield* owner(config, yield* vaultFixture, 1);
    const socket = `${dir}/models`;
    const failed = yield* socketDoor(socket, accepting).open(active.door);
    const ask = (model: string) =>
      Effect.raceFirst(send(socket, model, "caller"), failed).pipe(
        Effect.map((reply) => {
          const at = reply.headers.findIndex(
            (name) => name.toLowerCase() === "retry-after"
          );
          return {
            status: reply.status,
            wait: at === -1 ? undefined : Number(reply.headers[at + 1]),
          };
        })
      );
    const sql = yield* SqlClient.SqlClient;
    // Until when each account rests for every model.
    const rests = sql<{
      account: string;
      retryAt: string;
    }>`SELECT c->>'account' AS account, c->>'retryAt' AS "retryAt"
      FROM gateway_route_state,
      jsonb_array_elements(body::jsonb->'cooldowns') c ORDER BY account`.pipe(
      Effect.map((rows) =>
        rows.map(({ account, retryAt }) => ({
          account,
          seconds: (Number(retryAt) - Date.now()) / 1000,
        }))
      )
    );
    // The account is back a second after the refusal.
    const rested = rests.pipe(
      Effect.repeat({ while: (rows) => rows.some((row) => row.seconds > 0) })
    );
    return { ask, calls, rested, rests };
  });

const run = async <A, E>(
  task: Effect.Effect<A, E, Effect.Services<ReturnType<typeof pool>>>
) =>
  await Effect.runPromise(
    task.pipe(Effect.scoped, Effect.provide(postgres), Effect.timeout(10_000))
  );

const near = (got: number | undefined, hours: number) => {
  assert.ok(
    got !== undefined && Math.abs(got - hours * hour) <= 60,
    `told to wait ${got} seconds, not ${hours} hours`
  );
};

test("a refusal for Fable's week leaves the account to the other families", async () => {
  await run(
    Effect.gen(function* single() {
      const { ask, calls, rested, rests } = yield* pool(["one"], { one: 33 });
      const first = yield* ask(fable);
      assert.equal(first.status, 429);
      near(first.wait, 33);
      const [rest] = yield* rests;
      assert.ok(rest && rest.seconds <= 1);
      yield* rested;
      assert.deepEqual(yield* ask(opus), { status: 200, wait: undefined });
      // Known by now, so Claude is not asked again.
      const second = yield* ask(fable);
      assert.equal(second.status, 429);
      near(second.wait, 33);
      assert.deepEqual(calls, ["one fable", "one opus"]);
    })
  );
});

test("the next Fable request goes to an account that has some left", async () => {
  await run(
    Effect.gen(function* another() {
      const { ask, calls, rested } = yield* pool(["one", "two"], { one: 33 });
      assert.equal((yield* ask(fable)).status, 200);
      yield* rested;
      assert.equal((yield* ask(fable)).status, 200);
      assert.equal((yield* ask(opus)).status, 200);
      // The other families prefer an account without an empty week.
      assert.deepEqual(calls, [
        "one fable",
        "two fable",
        "two fable",
        "two opus",
      ]);
    })
  );
});

test("with every Fable week empty the caller waits for the first to end", async () => {
  await run(
    Effect.gen(function* both() {
      const { ask, calls, rested } = yield* pool(["one", "two"], {
        one: 33,
        two: 20,
      });
      // The second time both are known to be empty, and Claude is not asked.
      for (const _ of [1, 2]) {
        const refused = yield* ask(fable);
        assert.equal(refused.status, 429);
        near(refused.wait, 20);
        assert.deepEqual(calls.toSorted(), ["one fable", "two fable"]);
      }
      yield* rested;
      assert.equal((yield* ask(opus)).status, 200);
    })
  );
});

// An older proxy, a word nobody knows, and one said twice.
test.each([
  {},
  { "x-pool-rests": "other" },
  { "x-pool-rests": "family, family" },
])(
  "without the proxy's exact word the account rests for every model (%o)",
  async (headers) => {
    await run(
      Effect.gen(function* whole() {
        const { ask, calls, rests } = yield* pool(
          ["one"],
          { one: 33 },
          headers
        );
        near((yield* ask(fable)).wait, 33);
        const [rest] = yield* rests;
        near(rest?.seconds, 33);
        const refused = yield* ask(opus);
        assert.equal(refused.status, 429);
        near(refused.wait, 33);
        assert.deepEqual(calls, ["one fable"]);
      })
    );
  }
);
