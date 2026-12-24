// The worker's functions on a test worker, with connect standing in and a fake Service Management
// behind it. No engine, no connect, no Atlassian.
import assert from "node:assert/strict";

import { productTestWorker } from "atlassian/testing";
import { Layer } from "effect";

import { served } from "../src/functions.ts";
import { IDENTIFYING, MORE_SCOPES, service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { fakeServiceManagement } from "./fake-service-management.ts";

/** What an account was granted that signed in before more_scopes were asked for, and since. */
const { auth } = service.service;
export const GRANTED = {
  before: auth.type === "oauth2" ? auth.scopes : [],
  since: auth.type === "oauth2" ? [...auth.scopes, ...MORE_SCOPES] : [],
};

export const worker = (
  options: {
    readonly token?: boolean;
    readonly granted?: keyof typeof GRANTED;
  } = {}
) => {
  const fake = fakeServiceManagement();
  return {
    fake,
    ...productTestWorker({
      fake: fake.answer,
      identifying: IDENTIFYING,
      functions: served.pipe(
        Layer.provide(settings.of({ default_site: "", page_size: 25 }))
      ),
      product: "jira",
      scopes: GRANTED[options.granted ?? "before"],
      service,
      sites: { "example.atlassian.net": "cloud-1" },
      ...(options.token === undefined ? {} : { token: options.token }),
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
