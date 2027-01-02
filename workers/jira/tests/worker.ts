// The worker's functions on a test worker, with connect standing in and the fake Jira behind it
// (atlassian/testing). Every test file starts here.
import assert from "node:assert/strict";

import type { Answer, Request } from "atlassian/stand-in";
import { productTestWorker } from "atlassian/testing";
import { Layer } from "effect";
import { call, serve } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";
import type { ClicksChange } from "item-pages/click";
import { stateStandIn } from "item-pages/testing";
import { GateStandIn } from "person-approval/testing";

import { served } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { fakeJira } from "./fake-jira.ts";

export const worker = (
  options: {
    readonly sites?: number;
    readonly default_site?: string;
    /** The account is an API token rather than a sign-in. */
    readonly token?: boolean;
    readonly noDefault?: boolean;
    /** Who calls; the agent harness unless given. */
    readonly caller?: string;
    /** The person lets their clicks in the console change things. */
    readonly clicks?: ClicksChange;
    /** Nothing is connected. */
    readonly none?: boolean;
    /** In place of the fake Jira's own answer; undefined for that one. */
    readonly instead?: (
      request: Request,
      jira: ReturnType<typeof fakeJira>
    ) => Answer | undefined;
  } = {}
) => {
  const jira = fakeJira(options);
  const gate = new GateStandIn();
  const state = stateStandIn("jira");
  const tested = productTestWorker({
    caller: { worker: options.caller ?? "harness" },
    fake: (request) => options.instead?.(request, jira) ?? jira.answer(request),
    functions: Layer.mergeAll(served, serve(gate.consume), state.served).pipe(
      Layer.provide(
        settings.of({
          console_changes: options.clicks ?? "off",
          default_site: options.default_site ?? "",
          due_limit: 1000,
          event_accounts: [],
          event_attempts: 5,
          page_size: 25,
          poll_seconds: 60,
          watch_seconds: 60,
        })
      )
    ),
    product: "jira",
    service,
    sites: Object.fromEntries(
      jira.sites.map((site) => [new URL(site.url).host, site.id])
    ),
    ...(options.token === undefined ? {} : { token: options.token }),
    none: options.none === true,
    ...(options.noDefault === undefined
      ? {}
      : { noDefault: options.noDefault }),
  });
  return {
    jira,
    state,
    ...tested,
    /** A call an agent makes, once the person allowed exactly it. */
    approved: async <I, O, E>(contract: FunctionSpec<I, O, E>, input: I) => {
      gate.allow(contract, input, "s_1");
      return await tested.run(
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
