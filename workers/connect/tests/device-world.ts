import { Effect, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, serve } from "iii-effect";
import { onTestFinished } from "vitest";

import { codeSignInLive } from "../src/code-sign-in.ts";
import { deviceState } from "../src/contracts.ts";
import { deviceStartLive, deviceStateLive } from "../src/device-start.ts";
import { registerServiceLive } from "../src/services.ts";
import { as } from "./amazon-world.ts";
import { describeAws, startAwsStandIn } from "./aws-stand-in.ts";
import { makeWorld } from "./harness.ts";
import type { Intercept } from "./harness.ts";

export const service = "aws";
export const site = "https://example.eu-west-1.portal.amazonaws.com";
export const classic = "https://example.awsapps.com/start";
export const begin = { service, site };

export const setup = async (
  worker?: string,
  signInMinutes = 10,
  intercept?: Intercept
) => {
  const stand = await startAwsStandIn();
  onTestFinished(stand.close);
  const events: WideEvent[] = [];
  const options = {
    sign_in_minutes: signInMinutes,
    oidc: () => stand.url,
    onEvent: (event: WideEvent) => {
      events.push(event);
    },
  };
  const world = makeWorld(
    worker === undefined ? options : { ...options, caller: { worker } },
    intercept
  );
  const aws = describeAws(stand);
  const register = registerServiceLive.handler(aws).pipe(as(service));
  const layer = serve(deviceStartLive, deviceStateLive, codeSignInLive).pipe(
    Layer.provideMerge(world.layer)
  );
  return { aws, events, layer, register, stand, world };
};

export const settled = (attempt: string) =>
  Effect.gen(function* settle() {
    let answer = yield* call(deviceState, { attempt, service });
    while (answer.state === "waiting") {
      yield* Effect.yieldNow;
      answer = yield* call(deviceState, { attempt, service });
    }
    return answer;
  });
