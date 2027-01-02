import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Layer, Schema } from "effect";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import { LIMITS_TIMING } from "../src/limits-door.ts";
import type { LimitsTiming } from "../src/limits-door.ts";
import { keyGuard } from "../src/limits-keys.ts";
import { staleRetrySeconds } from "../src/limits-read.ts";
import { isModelRoute, isReservedRoute } from "../src/model-routes.ts";
import { bearer, KEYS, limitsDoor, raw } from "./limits-door-fixture.ts";
import type { Answer, DoorOptions } from "./limits-door-fixture.ts";
import { FABLE, OPUS } from "./limits-pool-builders.ts";

const PATH = "/v1/iii/limits";

/** The parts of a 200 answer these tests read. */
const AnswerJson = Schema.fromJsonString(
  Schema.Struct({
    complete: Schema.Boolean,
    display: Schema.Struct({
      windows: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          usedPercent: Schema.NullOr(Schema.Finite),
          weighting: Schema.String,
        })
      ),
    }),
    freshUntil: Schema.String,
    observedAt: Schema.String,
    pool: Schema.Struct({
      available: Schema.Boolean,
      resetsAt: Schema.NullOr(Schema.String),
    }),
    recovery: Schema.Array(
      Schema.Struct({
        modelIds: Schema.Array(Schema.String),
        resetsAt: Schema.NullOr(Schema.String),
        state: Schema.String,
      })
    ),
    version: Schema.Literal(1),
  })
);

/** A timer that never comes round within a test: no reading is ever taken. */
const IDLE: LimitsTiming = {
  activeMs: 300_000,
  perMinute: 60,
  refreshMs: 3_600_000,
  refusedMs: 10_000,
};

/** A timer that reads every 50 ms while some key asked in the last minute. */
const BRISK: LimitsTiming = { ...IDLE, refreshMs: 50 };

const withDoor = async (
  options: DoorOptions,
  body: (door: Awaited<ReturnType<typeof limitsDoor>>) => Effect.Effect<void>
) => {
  const door = await limitsDoor(options);
  try {
    await Effect.runPromise(
      Effect.gen(function* run() {
        yield* Layer.build(door.layer);
        yield* waitFor(
          "the front door to listen",
          Effect.promise(
            async () =>
              (await raw(door.port, "/v1/iii").catch(() => {})) !== undefined
          )
        );
        yield* body(door);
      }).pipe(Effect.scoped)
    );
  } finally {
    door.close();
  }
};

const ask = (
  port: number,
  path: string,
  headers: readonly string[] = [],
  method = "GET"
) => Effect.promise(async () => await raw(port, path, headers, method));

const modelChecks = (reached: readonly { readonly path: string }[]) =>
  reached.filter((each) => each.path === "/v1/models").length;

test("nothing under /v1/iii reaches the proxy: other paths 404, other methods 405, upgrades 404", async () => {
  await withDoor({ timing: IDLE }, (door) =>
    Effect.gen(function* reserved() {
      const answers: [string, Answer][] = [];
      for (const path of [
        "/v1/iii",
        "/v1/iii/",
        "/v1/iii/other",
        "/v1/iii/limits/x",
        "/v1/III/limits",
        "/V1/iii/limits",
        "/v1/iii/Limits",
        "/v1/iii/limits?probe=1",
      ]) {
        answers.push([path, yield* ask(door.port, path, bearer(KEYS.wide))]);
      }
      for (const method of ["POST", "PUT", "DELETE", "HEAD"]) {
        answers.push([
          method,
          yield* ask(door.port, PATH, bearer(KEYS.wide), method),
        ]);
      }
      const upgrade = yield* ask(door.port, PATH, [
        ...bearer(KEYS.wide),
        "Upgrade: websocket",
        "Connection: Upgrade",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
        "Sec-WebSocket-Version: 13",
      ]);
      assert.deepEqual(
        answers.map(([what, answer]) => [what, answer.status]),
        [
          ["/v1/iii", 404],
          ["/v1/iii/", 404],
          ["/v1/iii/other", 404],
          ["/v1/iii/limits/x", 404],
          // Reserved in any letter case; only the lowercase spelling is served.
          ["/v1/III/limits", 404],
          ["/V1/iii/limits", 404],
          ["/v1/iii/Limits", 404],
          // The query is not part of the path: still the route, which has no reading yet.
          ["/v1/iii/limits?probe=1", 503],
          ["POST", 405],
          ["PUT", 405],
          ["DELETE", 405],
          ["HEAD", 405],
        ]
      );
      assert.equal(answers[8]?.[1].headers.allow, "GET");
      assert.equal(upgrade.status, 404);
      // Only the key check went out, as the door's own `GET /v1/models`.
      assert.deepEqual(
        door.reached.map((each) => each.path),
        ["/v1/models"]
      );
    })
  );
});

test("the key check carries the caller's key and user agent and nothing else of theirs", async () => {
  await withDoor({ timing: IDLE }, (door) =>
    Effect.gen(function* check() {
      yield* ask(door.port, PATH, [
        ...bearer(KEYS.wide),
        "User-Agent: fixture-client/1.0",
        "Cookie: session=fixture",
        "X-Forwarded-For: 203.0.113.9",
        "x-goog-api-key: fixture-other-key",
        "Accept-Encoding: gzip",
      ]);
      const [sent] = door.reached;
      assert.ok(sent !== undefined);
      const names = sent.headers
        .filter((_, at) => at % 2 === 0)
        .map((name) => name.toLowerCase());
      assert.deepEqual(names.toSorted(), [
        "accept",
        "authorization",
        "connection",
        "host",
        "user-agent",
      ]);
      assert.equal(
        sent.headers[sent.headers.indexOf("Authorization") + 1],
        `Bearer ${KEYS.wide}`
      );
    })
  );
});

test("no key is refused without asking the proxy; x-api-key is a key too", async () => {
  await withDoor({ timing: IDLE }, (door) =>
    Effect.gen(function* noKey() {
      const none = yield* ask(door.port, PATH);
      const basic = yield* ask(door.port, PATH, [
        "Authorization: Basic Zm9vOmJhcg==",
      ]);
      assert.deepEqual([none.status, basic.status], [401, 401]);
      assert.equal(modelChecks(door.reached), 0);
      const apiKey = yield* ask(door.port, PATH, [`x-api-key: ${KEYS.narrow}`]);
      assert.equal(apiKey.status, 503);
      assert.equal(modelChecks(door.reached), 1);
    })
  );
});

test("a key the proxy refuses is 401, and refused again for 10 seconds without asking it", async () => {
  await withDoor(
    { timing: { ...IDLE, perMinute: 100_000, refusedMs: 300 } },
    (door) =>
      Effect.gen(function* refused() {
        const first = yield* ask(door.port, PATH, bearer(KEYS.bad));
        const again = yield* ask(door.port, PATH, bearer(KEYS.bad));
        assert.deepEqual([first.status, again.status], [401, 401]);
        assert.equal(modelChecks(door.reached), 1);
        assert.equal(first.text.includes(KEYS.bad), false);
        // Another key is never answered from the refused one's entry.
        const other = yield* ask(door.port, PATH, bearer(KEYS.wide));
        assert.equal(other.status, 503);
        assert.equal(modelChecks(door.reached), 2);
        yield* waitFor(
          "the refusal to lapse and the proxy to be asked again",
          Effect.gen(function* lapsed() {
            const answer = yield* ask(door.port, PATH, bearer(KEYS.bad));
            assert.equal(answer.status, 401);
            return modelChecks(door.reached) === 3;
          })
        );
      })
  );
});

test("a proxy that fails the key check is 503 with Retry-After", async () => {
  await withDoor({ timing: IDLE }, (door) =>
    Effect.gen(function* broken() {
      const answer = yield* ask(door.port, PATH, bearer(KEYS.broken));
      assert.equal(answer.status, 503);
      assert.equal(answer.headers["retry-after"], "10");
    })
  );
});

test("more reads than the rate in a minute are 429, per key", async () => {
  await withDoor({ timing: { ...IDLE, perMinute: 3 } }, (door) =>
    Effect.gen(function* rate() {
      const statuses: number[] = [];
      for (let read = 0; read < 4; read += 1) {
        statuses.push((yield* ask(door.port, PATH, bearer(KEYS.wide))).status);
      }
      assert.deepEqual(statuses, [503, 503, 503, 429]);
      const limited = yield* ask(door.port, PATH, bearer(KEYS.wide));
      assert.equal(limited.status, 429);
      assert.ok(Number(limited.headers["retry-after"]) >= 1);
      assert.equal(modelChecks(door.reached), 3);
      assert.equal(
        (yield* ask(door.port, PATH, bearer(KEYS.narrow))).status,
        503
      );
    })
  );
});

test("the door caps upstream checks across keys and still answers remembered refusals", async () => {
  await withDoor({ timing: { ...IDLE, refusedMs: 60_000 } }, (door) =>
    Effect.gen(function* checks() {
      const refused = () => ask(door.port, PATH, bearer(KEYS.bad));
      assert.equal((yield* refused()).status, 401);
      assert.equal((yield* refused()).status, 401);
      for (let index = 1; index < 300; index += 1) {
        const answer = yield* ask(door.port, PATH, bearer(`fixture-${index}`));
        assert.equal(answer.status, 401);
      }
      const limited = yield* ask(door.port, PATH, bearer(KEYS.wide));
      assert.equal(limited.status, 429);
      const wait = Number(limited.headers["retry-after"]);
      assert.ok(wait >= 1 && wait <= 60);
      assert.equal((yield* refused()).status, 401);
      assert.equal(modelChecks(door.reached), 300);
    })
  );
});

test("a check slot reopens exactly a minute after that check", () => {
  const guard = keyGuard(IDLE);
  assert.equal(guard.admit("first", 0), "check");
  for (let index = 1; index < 300; index += 1) {
    assert.equal(guard.admit(String(index), 1500), "check");
  }
  const blocked = guard.admit("next", 59_999);
  assert.ok(blocked !== "check" && blocked !== "refused");
  assert.equal(blocked.wait, 1);
  assert.equal(guard.admit("next", 60_000), "check");
  const again = guard.admit("next", 60_000);
  assert.ok(again !== "check" && again !== "refused");
  assert.equal(again.wait, 2);
});

test("the door's own timer reads every 30 seconds, so a caller with no reading is told 35", () => {
  assert.equal(LIMITS_TIMING.refreshMs, 30_000);
  assert.equal(staleRetrySeconds(LIMITS_TIMING.refreshMs), 35);
});

test("callers never cause a management request: with no timer tick there is no reading", async () => {
  await withDoor({ timing: IDLE }, (door) =>
    Effect.gen(function* noReads() {
      for (let read = 0; read < 10; read += 1) {
        const answer = yield* ask(door.port, PATH, bearer(KEYS.wide));
        assert.equal(answer.status, 503);
        // One refresh interval of the door's own timer and a margin.
        assert.equal(
          answer.headers["retry-after"],
          String(staleRetrySeconds(IDLE.refreshMs))
        );
      }
      assert.deepEqual(door.managementAsked, []);
    })
  );
});

test("the timer reads the pool once a key has asked, and the answer is the key's models only", async () => {
  await withDoor({ timing: BRISK }, (door) =>
    Effect.gen(function* fresh() {
      // Nobody asked yet: the timer reads nothing.
      assert.equal(door.managementAsked.length, 0);
      let answer: Answer | undefined;
      yield* waitFor(
        "a fresh reading to be answered",
        Effect.gen(function* answered() {
          answer = yield* ask(door.port, PATH, bearer(KEYS.narrow));
          return answer.status === 200;
        })
      );
      assert.ok(answer !== undefined);
      assert.equal(answer.headers["cache-control"], "no-store");
      const body = Schema.decodeUnknownSync(AnswerJson)(answer.text);
      assert.equal(body.version, 1);
      assert.equal(body.complete, true);
      assert.equal(
        Date.parse(body.freshUntil) - Date.parse(body.observedAt),
        90_000
      );
      assert.deepEqual(body.recovery, [
        { modelIds: [OPUS], resetsAt: null, state: "available" },
      ]);
      assert.deepEqual(body.pool, { available: true, resetsAt: null });
      assert.deepEqual(
        body.display.windows.map((window) => [
          window.id,
          window.usedPercent,
          window.weighting,
        ]),
        [["seven_day", 62.5, "assumed_equal"]]
      );
      for (const fragment of [
        "acct-one",
        "acct-two",
        "@example.com",
        "4be21f",
        "91d0c7",
        FABLE,
      ]) {
        assert.equal(answer.text.includes(fragment), false, fragment);
      }
      assert.ok(door.managementAsked.includes("auth-files"));
      assert.ok(door.managementAsked.includes("auth-files/models"));
    })
  );
});

test("a reading the proxy listed more than 90 seconds ago is 503", async () => {
  await withDoor({ listedAt: "2026-01-01T00:00:00Z", timing: BRISK }, (door) =>
    Effect.gen(function* stale() {
      yield* ask(door.port, PATH, bearer(KEYS.wide));
      yield* waitFor("the timer to read the pool", () =>
        door.managementAsked.includes("auth-files/models")
      );
      const answer = yield* ask(door.port, PATH, bearer(KEYS.wide));
      assert.equal(answer.status, 503);
      assert.equal(
        answer.headers["retry-after"],
        String(staleRetrySeconds(BRISK.refreshMs))
      );
    })
  );
});

test("the gateway's own segment is no model route, in any spelling of its letters", () => {
  for (const path of [
    "/v1/iii",
    "/v1/iii/limits",
    "/v1/III/limits",
    "/V1/iii/limits",
    "/v1/iii/Limits",
    "/v1/iii/limits?probe=1",
  ]) {
    assert.equal(isReservedRoute(path), true, path);
    assert.equal(isModelRoute(path), false, path);
  }
  for (const path of ["/v1/models", "/v1/iiix/limits", "/v1beta/iii/limits"]) {
    assert.equal(isReservedRoute(path), false, path);
  }
});

test("a capped key gets the unknown path answer without a pool or proxy read by default", async () => {
  const cap = {
    period: "day",
    models: [OPUS],
    endpoints: ["/v1/messages"],
    timeZone: "UTC",
    requests: 1,
    label: "Test",
    sha256: createHash("sha256").update(KEYS.narrow).digest("hex"),
  } as const;
  await withDoor({ timing: IDLE, caps: [cap] }, (door) =>
    Effect.gen(function* hidden() {
      const unknown = yield* ask(
        door.port,
        "/v1/iii/unknown",
        bearer(KEYS.narrow)
      );
      assert.equal(unknown.status, 404);
      const result = yield* ask(door.port, PATH, [`x-api-key: ${KEYS.narrow}`]);
      assert.equal(result.status, unknown.status);
      assert.equal(result.text, unknown.text);
      for (const name of [
        "content-type",
        "content-length",
        "cache-control",
        "retry-after",
      ]) {
        assert.equal(result.headers[name], unknown.headers[name]);
      }
      assert.deepEqual(door.reached, []);
      assert.deepEqual(door.managementAsked, []);
      assert.equal(
        (yield* ask(door.port, PATH, bearer(KEYS.wide))).status,
        503
      );
      assert.equal(door.reached.length, 1);
    })
  );
});

test("a verified caller sees its own cap split, never the label, digest or a second key's limits", async () => {
  const cap = {
    period: "day",
    models: [OPUS],
    endpoints: ["/v1/messages/count_tokens"],
    timeZone: "UTC",
    requests: 1,
    label: "private client",
    showPoolLimits: true,
    sha256: createHash("sha256").update(KEYS.narrow).digest("hex"),
  } as const;
  await withDoor({ timing: BRISK, caps: [cap] }, (door) =>
    Effect.gen(function* readCaps() {
      const counted = yield* Effect.promise(
        async () =>
          await raw(
            door.port,
            "/v1/messages/count_tokens",
            bearer(KEYS.narrow),
            "POST",
            JSON.stringify({ model: OPUS })
          )
      );
      assert.equal(counted.status, 200);
      yield* waitFor(
        "a pool reading",
        Effect.gen(function* available() {
          return (
            (yield* ask(door.port, PATH, bearer(KEYS.narrow))).status === 200
          );
        })
      );
      const answer = yield* ask(door.port, PATH, [
        ...bearer(KEYS.narrow),
        `x-api-key: ${KEYS.wide}`,
      ]);
      assert.partialDeepStrictEqual(JSON.parse(answer.text), {
        version: 1,
        cap: {
          limits: { requests: 1 },
          measured: { requests: 1, tokens: 0, costUsd: 0 },
          estimated: {
            requests: 0,
            tokens: 0,
            costUsd: 0,
            byReason: { usage_unreadable: 0 },
          },
          exhausted: true,
        },
      });
      for (const privateValue of [cap.label, cap.sha256, KEYS.narrow]) {
        assert.ok(!answer.text.includes(privateValue));
      }
      const other = yield* ask(door.port, PATH, [
        ...bearer(KEYS.wide),
        `x-api-key: ${KEYS.narrow}`,
      ]);
      assert.equal(other.status, 200);
      assert.doesNotMatch(other.text, /"cap"/u);
      assert.equal((yield* ask(door.port, PATH, bearer(KEYS.bad))).status, 401);
    })
  );
});
