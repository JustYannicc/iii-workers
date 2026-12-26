// The worker's functions on a test worker, with connect standing in and the fake Confluence
// behind it, for every test file. `run` calls as another worker does; `approved` calls as an agent
// does, once the person allowed exactly that call.
import assert from "node:assert/strict";

import { SiteLookup, TenantLookup } from "atlassian";
import { productTestWorker } from "atlassian/testing";
import { withConnect } from "connect/testing";
import { Effect, Layer, Option } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { served } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { fakeConfluence } from "./fake-confluence.ts";
import { signedGate } from "./signed-gate.ts";

const SITE = {
  id: "cloud-1",
  name: "example",
  url: "https://example.atlassian.net",
};
/** The one site, found without asking. */
const oneSite = Layer.mergeAll(
  Layer.succeed(
    SiteLookup,
    SiteLookup.of({
      list: () => Effect.succeed([SITE]),
      resolve: () => Effect.succeed({ account: "work", site: SITE }),
    })
  ),
  Layer.succeed(
    TenantLookup,
    TenantLookup.of({ cloudId: () => Effect.succeed(Option.some(SITE.id)) })
  )
);

export const worker = (
  options: {
    readonly token?: boolean;
    readonly default_site?: string;
    readonly headers?: Readonly<Record<string, string>>;
  } = {}
) => {
  // Connect sends the service's api.headers with every request; a test may send others.
  const confluence = fakeConfluence(
    options.headers ?? service.service.api.headers ?? {}
  );
  const configured = served.pipe(
    Layer.provide(
      settings.of({
        default_site: options.default_site ?? "",
        due_limit: 1000,
        event_accounts: [],
        event_attempts: 5,
        page_size: 25,
        poll_seconds: 60,
      })
    )
  );
  const tested = productTestWorker({
    fake: confluence.answer,
    functions: configured,
    product: "confluence",
    service,
    sites: { "example.atlassian.net": SITE.id },
    ...(options.token === undefined ? {} : { token: options.token }),
  });
  const gate = signedGate();
  const agent = withConnect(
    Layer.mergeAll(
      configured.pipe(Layer.provide(oneSite)),
      serve(gate.consume)
    ),
    (request) => {
      tested.sent.push(request);
      return confluence.answer(request);
    },
    {
      caller: { worker: "harness" },
      onEvent: (event) => {
        tested.events.push(event);
      },
    }
  );
  return {
    confluence,
    ...tested,
    /** A call an agent makes, once the person was shown all of it and allowed exactly it. */
    approved: async <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) => {
      gate.allowShownWhole(contract, input, "s_1");
      return await agent.run(
        call(contract, input, { metadata: { __harness_session: "s_1" } })
      );
    },
  };
};

export const ok = <A>(
  result:
    | { _tag: "Success"; success: A }
    | { _tag: "Failure"; failure: unknown }
): A => {
  if (result._tag === "Failure") {
    assert.fail(`expected success, got ${String(result.failure)}`);
  }
  return result.success;
};
