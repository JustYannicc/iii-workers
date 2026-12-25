// The worker's functions on a test worker, with connect standing in and the fake Jira behind it
// (atlassian/testing). Every test file starts here.
import assert from "node:assert/strict";

import { productTestWorker } from "atlassian/testing";
import { Layer } from "effect";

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
  } = {}
) => {
  const jira = fakeJira(options);
  return {
    jira,
    ...productTestWorker({
      fake: jira.answer,
      functions: served.pipe(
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
      ),
      product: "jira",
      service,
      sites: Object.fromEntries(
        jira.sites.map((site) => [new URL(site.url).host, site.id])
      ),
      ...(options.token === undefined ? {} : { token: options.token }),
      ...(options.noDefault === undefined
        ? {}
        : { noDefault: options.noDefault }),
    }),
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
