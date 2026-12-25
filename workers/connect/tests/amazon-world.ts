// What the Amazon device tests share: a stand-in Amazon on loopback, a world whose Amazon device API
// is it, a description shaped like the audible worker's, and a sign-in the person finishes.
import assert from "node:assert/strict";

import { Effect, Exit, Layer } from "effect";
import { TestClock } from "effect/testing";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished } from "vitest";

import { AmazonSignIns } from "../src/amazon-sign-in.ts";
import type { AmazonState } from "../src/amazon-sign-in.ts";
import type { Service } from "../src/contracts.ts";
import { registerServiceLive } from "../src/services.ts";
import { POLL_SECONDS, startAmazonStandIn } from "./amazon-stand-in.ts";
import type { AmazonStandIn } from "./amazon-stand-in.ts";
import { makeWorld, open } from "./harness.ts";
import type { Intercept, WorldOptions } from "./harness.ts";

export const SERVICE = "audible-app";
export const OWNER = "audible";

/** A description shaped like the audible worker's, at the stand-in: two names for it as stores. */
export const describe = (
  stand: Pick<AmazonStandIn, "host" | "url">
): Service => ({
  api: { base_url: stand.url, headers: { "X-ADP-SW": "46000856" } },
  auth: {
    app_name: "Audible",
    app_version: "4.60",
    device_model: "iPhone",
    device_type: "A2CZJZGLK2JJVM",
    header: "x-amz-access-token",
    os_version: "26.2",
    sites: [stand.host, stand.host.replace("127.0.0.1", "localhost")],
    software_version: "46000856",
    type: "amazon_device",
  },
  id: SERVICE,
  name: "Audible",
});

/** Runs `effect` as if `worker` called it. */
export const as =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "test",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

export const failure = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason !== undefined && reason._tag === "Fail");
  return reason.error;
};

/**
 * The operator's stand-in mode for one test: CONNECT_AMAZON_API_URL at the stand-in, which lets a
 * description list stores on this machine. Put back when the test ends.
 */
export const inStandInMode = (stand: AmazonStandIn) => {
  const before = process.env.CONNECT_AMAZON_API_URL;
  process.env.CONNECT_AMAZON_API_URL = stand.url;
  onTestFinished(() => {
    if (before === undefined) {
      delete process.env.CONNECT_AMAZON_API_URL;
    } else {
      process.env.CONNECT_AMAZON_API_URL = before;
    }
  });
};

/** A stand-in Amazon and a world whose Amazon device API is it. */
export const setUp = async (
  options: WorldOptions = {},
  intercept?: Intercept
) => {
  const stand = await startAmazonStandIn();
  inStandInMode(stand);
  const world = makeWorld({ ...options, amazon: () => stand.url }, intercept);
  // Reopening this world must read grant expiries on the same time scale.
  Object.assign(world, {
    layer: world.layer.pipe(Layer.provideMerge(TestClock.layer())),
  });
  const opened = open(world);
  onTestFinished(async () => {
    await opened.close();
    await stand.close();
  });
  return { service: describe(stand), stand, world, ...opened };
};

/** Wait until the sign-in no longer waits for the person, and say where it ended. */
export const settled = (id: string) =>
  Effect.gen(function* settle() {
    const signIns = yield* AmazonSignIns;
    const clock = yield* TestClock.testClockWith(Effect.succeed);
    let state: AmazonState | undefined = yield* signIns.state(id);
    while (state?._tag === "Waiting") {
      // Polls back off up to 16 times the stand-in interval, still below the
      // 30-second HTTP timeout. Leave that and the code deadline alone.
      const { sleeps, timestamp } = clock.stateUnsafe();
      const next = sleeps[0]?.[0];
      yield* next !== undefined && next - timestamp <= 16 * POLL_SECONDS * 1000
        ? clock.adjust(next - timestamp)
        : Effect.yieldNow;
      state = yield* signIns.state(id);
    }
    return state;
  });

/** Register the service as its worker, then sign `account` in, the person entering the code. */
export const signIn = (service: Service, account = "us") =>
  Effect.gen(function* signingIn() {
    yield* registerServiceLive.handler(service).pipe(as(OWNER));
    const signIns = yield* AmazonSignIns;
    const id = yield* signIns.begin(service, account);
    const first = yield* signIns.state(id);
    return { first, last: yield* settled(id) };
  });

export const read = (path = "/1.0/library") => ({
  method: "GET" as const,
  path,
  service: SERVICE,
});
