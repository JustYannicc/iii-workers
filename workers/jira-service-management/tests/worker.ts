// The worker's functions on a test worker, with connect standing in and a fake Service Management
// behind it. No engine, no connect, no Atlassian.
import assert from "node:assert/strict";

import { productTestWorker } from "atlassian/testing";
import { Layer } from "effect";

import { served } from "../src/functions.ts";
import { IDENTIFYING, service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { fakeServiceManagement } from "./fake-service-management.ts";

export const worker = (options: { readonly token?: boolean } = {}) => {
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
