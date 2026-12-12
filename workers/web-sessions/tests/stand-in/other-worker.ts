// Another worker on the same engine, in a process of its own as a real one is, calling the
// stand-in's account: web-sessions must refuse it, naming it as the engine does.
import { Effect } from "effect";
import { call, layer } from "iii-effect";

import { json } from "../../src/contracts.ts";

const result = await Effect.runPromise(
  Effect.result(
    call(json, {
      account: "personal",
      method: "GET",
      path: "/api/cart",
      site: "stand-in",
    })
  ).pipe(
    Effect.provide(
      layer({
        description: "another worker",
        name: "other-worker",
        version: "0.0.0",
      })
    ),
    Effect.scoped
  )
);
console.log(
  JSON.stringify(
    result._tag === "Success" ? result.success : { failed: result.failure },
    null,
    1
  )
);
process.exit(0);
