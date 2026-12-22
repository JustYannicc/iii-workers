// X's site, registered with web-sessions as the worker starts, through web-sessions' own
// `sites::register` contract (workers/web-sessions/src/contracts.ts), whose schema is the site
// description web-sessions takes.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { implement, serve, testLayer } from "iii-effect";
import { test, vi } from "vitest";
import {
  CONTRACT,
  register,
  registrationContract,
} from "web-sessions/contracts";

import { Machine } from "../../src/machine.ts";
import { sitesRegistered } from "../../src/sites.ts";

test("a worker that bridges X registers X's site with web-sessions as it starts, and no site for a network that signs in otherwise", async () => {
  const given: (typeof register.input.Type)[] = [];
  const webSessions = implement(register, (site) =>
    Effect.sync(() => {
      given.push(site);
      return { contract: CONTRACT, site: site.id };
    })
  );
  const worker = Layer.mergeAll(sitesRegistered, serve(webSessions)).pipe(
    Layer.provideMerge(
      Layer.succeed(Machine, {
        bridges: [
          {
            network: "whatsapp",
            secret: "secret://WA",
            url: "http://127.0.0.1:1",
          },
          {
            network: "twitter",
            secret: "secret://X",
            url: "http://127.0.0.1:2",
          },
        ],
        homeserver: "http://127.0.0.1:3",
        token: "secret://MATRIX",
        user: "@iii:chats.example.org",
      })
    ),
    Layer.provideMerge(testLayer({ caller: { worker: "messages-bridges" } }))
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* starting() {
        yield* Layer.build(worker);
        yield* Effect.promise(async () => {
          await vi.waitFor(() => {
            assert.equal(given.length, 1);
          });
        });
      })
    )
  );
  const expected = {
    endpoints: [],
    id: "messages-bridges-twitter",
    name: "X",
    origins: ["https://x.com"],
    pages: ["/i/flow/**", "/home"],
    signed_in: { css: '[data-testid="AppTabBar_Home_Link"]', path: "/home" },
  };
  assert.deepEqual(given, [
    { ...expected, contract: registrationContract(expected) },
  ]);
});
