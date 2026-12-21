import assert from "node:assert/strict";

import { PgClient } from "@effect/sql-pg";
import { Effect, Layer, Redacted, Schema } from "effect";
import type { WideEvent } from "evlog";
import {
  call,
  CurrentInvocation,
  defineFunction,
  eventText,
  implement,
  memoryState,
  serve,
  testLayer,
} from "iii-effect";
import { test, vi } from "vitest";

import { status } from "../src/contracts.ts";
import { WatchUnavailable } from "../src/failure.ts";
import { pageStatus } from "../src/page-status.ts";
import type { PageReading } from "../src/page-status.ts";
import { readPageStatus } from "../src/queries.ts";
import { StatusView } from "../src/report.ts";
import { offlineStatus, statusLive } from "../src/status.ts";
import {
  now,
  start,
  quarter,
  history,
  direct,
  synthetic,
  route,
} from "./status-data.ts";

const serveWith = (
  read: Effect.Effect<PageReading, WatchUnavailable>,
  caller: string,
  events: WideEvent[] = [],
  state = memoryState()
) =>
  serve(statusLive(read)).pipe(
    Layer.provideMerge(
      testLayer({
        caller: {
          worker: caller,
          function: "gateway::status",
          invocation: "test-call",
        },
        name: "watch",
        state,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );

const checkEvents = (
  events: readonly WideEvent[],
  outcome: "ok" | "refused" | "unavailable",
  count: number
) => {
  const calls = events.filter((event) => event.action === status.id);
  assert.equal(calls.length, count);
  for (const event of calls) {
    assert.equal(event.page, outcome);
  }
  // eventText removes runtime timestamps, durations and trace identifiers.
  assert.doesNotMatch(
    eventText(events),
    /asOf|incidents|providers|count|time|alpha|canary|":"?-?\d/iu
  );
};

test("the gateway forwards the builder's bytes without account labels, readiness or incident times", async () => {
  const state = memoryState();
  const events: WideEvent[] = [];
  const watch = serveWith(Effect.succeed(synthetic), "gateway", events, state);
  const pass = defineFunction({
    id: "gateway::test-status",
    description: "Read shared status.",
    input: status.input,
    output: StatusView,
    error: status.error,
    readOnly: true,
  });
  // The two layers have separate registries. Cross the boundary with the
  // gateway as Watch's external caller, outside the page invocation.
  const gateway = serve(
    implement(pass, () =>
      call(status, {}).pipe(
        Effect.catchTag("CallFailed", Effect.die),
        Effect.provideService(CurrentInvocation, undefined),
        Effect.provide(watch)
      )
    )
  ).pipe(Layer.provideMerge(testLayer({ name: "gateway", state })));
  const answer = await Effect.runPromise(
    call(pass, {}).pipe(Effect.provide(gateway))
  );
  assert.equal(JSON.stringify(answer), JSON.stringify(pageStatus(synthetic)));
  assert.equal(answer.asOf, now);
  assert.equal(answer.providers[0]?.level, "tight");
  assert.deepEqual(Object.keys(answer.providers[0] ?? {}).toSorted(), [
    "deficit",
    "exactAt",
    "exhaustionAt",
    "healthy",
    "level",
    "nextResetAt",
    "paid",
    "provider",
    "unit",
  ]);
  for (const row of answer.providers) {
    assert.deepEqual(
      [row.deficit, row.exactAt, row.exhaustionAt, row.unit],
      [null, null, null, null]
    );
  }
  assert.deepEqual(
    answer.incidents.map((row) => row.kind),
    direct.toSorted()
  );
  assert.ok(
    answer.incidents.every(
      (row) => row.openedAt === null && row.updatedAt === null
    )
  );
  assert.deepEqual(
    answer.providers.map((row) => [row.provider, row.paid, row.healthy]),
    [
      ["alpha", 4, 4],
      ["beta", 2, 2],
      ["gamma", 3, 3],
    ]
  );
  assert.ok(!("readiness" in answer));
  assert.ok(JSON.stringify(history).includes("account-canary"));
  assert.doesNotMatch(
    JSON.stringify(answer),
    /canary|account|bucket|count|readiness|stream|hold|reserved|request/u
  );
  checkEvents(events, "ok", 1);
});

test("any caller but the gateway is refused before the read", async () => {
  let reads = 0;
  const read = Effect.sync(() => {
    reads += 1;
    return synthetic;
  });
  const events: WideEvent[] = [];
  const callers = ["harness", "browser:console", "iii-cli:call", ""];
  const refusals = await Effect.runPromise(
    Effect.all(
      callers.map((caller) =>
        Effect.flip(
          call(status, {}).pipe(Effect.provide(serveWith(read, caller, events)))
        )
      )
    )
  );
  assert.deepEqual(
    refusals.map((failure) => [failure._tag, failure.message]),
    callers.map(() => [
      "StatusRefused",
      "watch::status answers the gateway only",
    ])
  );
  assert.equal(reads, 0);
  checkEvents(events, "refused", callers.length);
});

for (const [worker, tag, message] of [
  ["gateway", "WatchUnavailable", "Provider status unavailable"],
  ["other", "StatusRefused", "watch::status answers the gateway only"],
] as const) {
  test(`unconfigured Watch answers ${worker} with ${tag}`, async () => {
    const live = serve(offlineStatus).pipe(
      Layer.provideMerge(testLayer({ name: "watch", caller: { worker } }))
    );
    const failure = await Effect.runPromise(
      call(status, {}).pipe(Effect.flip, Effect.provide(live))
    );
    assert.equal(failure._tag, tag);
    assert.equal(failure.message, message);
  });
}

// Nothing listens on port 1 of the loopback address: connecting is refused.
const unusedPort = 1;

test("a database that cannot be reached answers WatchUnavailable and nothing of the driver", async () => {
  const db = PgClient.layer({
    acquireTimeout: "2 seconds",
    database: "postgres",
    host: "127.0.0.1",
    password: Redacted.make("unused"),
    port: unusedPort,
    username: "postgres",
  });
  const failure = await Effect.runPromise(
    Effect.flip(
      call(status, {}).pipe(
        Effect.provide(
          serveWith(
            readPageStatus().pipe(Effect.provide(Layer.orDie(db))),
            "gateway"
          )
        )
      )
    )
  );
  assert.equal(failure._tag, "WatchUnavailable");
  assert.equal(failure.message, "Provider status unavailable");
  assert.ok(!JSON.stringify(failure).includes("127.0.0.1"));
});

const neighbour = (draw: readonly number[], busy: boolean, held: boolean) => ({
  ...synthetic,
  now: start + 4 * quarter,
  history: draw.map((used, i) => {
    const at = start + (i + 1) * quarter - 45_000;
    const r = route("alpha", "only", at, used);
    return {
      at,
      regular: true,
      routes: [
        {
          ...r,
          healthy: !held,
          streams: busy ? r.maxStreams : 0,
          windows: r.windows.map((w) => ({
            ...w,
            limit: 1000,
            remaining: 1000 - used,
            reserved: busy ? 1 : 0,
          })),
        },
      ],
    };
  }),
});

test("one account publishes identical bytes through busy streams, retry holds and unconfirmed draw", async () => {
  // The fourth close crosses 48 hours at 21 units drawn, the third at 16.
  const baseline = [5, 10, 15, 20];
  const cases = [
    neighbour(baseline, false, false),
    neighbour(baseline, true, false),
    neighbour(baseline, false, true),
    neighbour(baseline, true, true),
    neighbour([5, 10, 15, 21], false, false),
    neighbour([5, 10, 16, 21], false, false),
  ];
  const answers = await Effect.runPromise(
    Effect.all(
      cases.map((input) =>
        call(status, {}).pipe(
          Effect.provide(serveWith(Effect.succeed(input), "gateway"))
        )
      )
    )
  );
  const [idle] = answers;
  assert.ok(idle);
  assert.equal(idle.providers.length, 1);
  assert.equal(idle.providers[0]?.level, "ok");
  for (const answer of answers.slice(1, -1)) {
    assert.equal(JSON.stringify(answer), JSON.stringify(idle));
  }
  assert.equal(
    JSON.stringify(answers.at(-1)),
    JSON.stringify({
      ...idle,
      providers: idle.providers.map((row) => ({ ...row, level: "tight" })),
    })
  );
});

const planted = "m1 alone drew 400 at 10:15";
const throwReading = (): never => {
  throw new Error(planted);
};

test("the status contract accepts only the fixed unavailable message", () => {
  assert.ok(status.error);
  const accepts = Schema.is(Schema.toEncoded(status.error));
  const _tag = "WatchUnavailable";
  assert.ok(accepts({ _tag, message: "Provider status unavailable" }));
  assert.ok(!accepts({ _tag, message: planted }));
});

for (const mode of ["legacy", "redacted"]) {
  test(`status keeps read and projection defects out of the answer and wide event in ${mode} mode`, async ({
    onTestFinished,
  }) => {
    vi.stubEnv("III_EFFECT_FAILURE_WIRE_MODE", mode);
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    // A fractional draw makes the projection's BigInt conversion throw.
    const invalid = neighbour([5, 10, 15, 400.66], false, false);
    const events: WideEvent[] = [];
    const reads = [
      Effect.fail(new WatchUnavailable({ message: planted })),
      Effect.sync(throwReading),
      Effect.die(new Error(planted)),
      Effect.succeed(invalid),
    ];
    const failures = await Effect.runPromise(
      Effect.all(
        reads.map((read) =>
          Effect.flip(
            call(status, {}).pipe(
              Effect.provide(serveWith(read, "gateway", events))
            )
          )
        )
      )
    );
    checkEvents(events, "unavailable", reads.length);
    const privateText = /m1|400|10:15|BigInt/u;
    assert.doesNotMatch(eventText(events), privateText);
    assert.doesNotMatch(JSON.stringify(failures), privateText);
    assert.equal(
      events.filter((event) => event.failure === "WatchUnavailable").length,
      reads.length
    );
    for (const failure of failures) {
      assert.equal(failure._tag, "WatchUnavailable");
      assert.equal(failure.message, "Provider status unavailable");
    }
  });
}
