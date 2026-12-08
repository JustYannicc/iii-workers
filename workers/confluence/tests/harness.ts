// The worker's functions on a test worker, with connect standing in and the fake Confluence
// behind it, for every test file.
import assert from "node:assert/strict";

import { productTestWorker } from "atlassian/testing";
import { Layer } from "effect";

import { served } from "../src/functions.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { fakeConfluence } from "./fake-confluence.ts";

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
  return {
    confluence,
    ...productTestWorker({
      fake: confluence.answer,
      functions: served.pipe(
        Layer.provide(
          settings.of({
            default_site: options.default_site ?? "",
            page_size: 25,
          })
        )
      ),
      product: "confluence",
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
