// connect's pages are functions the http worker runs for a browser. Called as plain functions by
// anything else (an agent's session, another worker), the browser's own checks on headers would
// mean nothing, since the caller sets every header itself. So a page answers only when the engine
// says the http worker called it. A call the engine names no caller for (a connection that never
// gave a name) is refused too; only a handler run outside any invocation, as tests do, is not.
import { Effect, Option } from "effect";
import { CurrentInvocation } from "iii-effect";

import { publicUrl } from "./accounts.ts";
import { Operator } from "./operator.ts";
import * as pages from "./pages.ts";

/** The page to answer instead, when the caller is not the http worker. */
export const notThroughHttp = Effect.gen(function* notThroughHttp() {
  const invocation = yield* CurrentInvocation;
  const { httpWorker } = yield* Operator;
  if (invocation === undefined || invocation.caller?.worker === httpWorker) {
    return Option.none<pages.PageResponse>();
  }
  return Option.some(
    pages.failedPage(
      yield* publicUrl,
      403,
      "This page answers a browser, through iii's http worker, and nothing else."
    )
  );
});
