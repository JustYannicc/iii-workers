// A change the service answers with a server error: nobody can tell whether it was made, unless the
// service says that it did nothing. Against connect's own request code and a service on this machine.
import assert from "node:assert/strict";

import { test } from "vitest";

import { defineService, refusalMeant, statusMeant } from "../src/kit.ts";
import { failedOpenly } from "../src/left-open.ts";
import { provider, refusalOf, signedIn, UNSURE } from "./redirecting.ts";

const WRITES = ["DELETE", "PATCH", "POST", "PUT"] as const;
/** Server errors that say nothing of the change; the last is one only some gateways send. */
const OPEN = [500, 502, 503, 504, 520];
/** Those that say that nothing was done: a 501, and a 503 that says when to come back. */
const DONE_NOTHING = ["/no/501", "/no/503/later"];
const TROUBLE = "had trouble answering";
const LEFT_OPEN = `${TROUBLE}. Nobody can tell whether the change was made: look before sending it again.`;

test("a change answered with a server error may have been made, and stays a refusal with its status", async () => {
  const { home, kit, run } = await signedIn();
  const writes = WRITES.flatMap((method) =>
    OPEN.map((status) => ({ method, path: `/no/${status}`, status }))
  );
  const refused = await Promise.all(
    writes.map(async ({ method, path }) =>
      refusalOf(await run(kit.send({ method, path })))
    )
  );
  assert.deepEqual(
    refused.map(({ code, reason, status }) => ({ code, reason, status })),
    writes.map(({ status }) => ({ code: undefined, reason: LEFT_OPEN, status }))
  );
  // Each went out once.
  assert.equal(home.seen.length, writes.length);
});

test("so it is by every way the kit sends a change", async () => {
  const { kit, run } = await signedIn();
  const write = { method: "POST", path: "/no/502" } as const;
  const refused = [
    refusalOf(await run(kit.sendWithHeaders(write))),
    refusalOf(await run(kit.sendGiven(write))),
    refusalOf(await run(kit.sendHeld(write, ({ path }) => ({ path })))),
    refusalOf(await run(kit.download(write))),
  ];
  assert.deepEqual(
    refused.map(({ reason }) => reason),
    refused.map(() => LEFT_OPEN)
  );
});

test("a change the service says it did nothing about is as it was, with the wait it asked for", async () => {
  const { kit, run } = await signedIn();
  const [unable, later] = await Promise.all(
    DONE_NOTHING.map(async (path) =>
      refusalOf(await run(kit.send({ method: "POST", path })))
    )
  );
  assert.deepEqual(
    [unable?.status, unable?.reason, unable?.retry_after],
    [501, TROUBLE, undefined]
  );
  assert.deepEqual(
    [later?.status, later?.reason, later?.retry_after],
    [503, TROUBLE, 30]
  );
});

test("a read speaks of no change, a POST that only reads included", async () => {
  const { kit, run } = await signedIn();
  const refused = await Promise.all(
    OPEN.flatMap((status) => {
      const path = `/no/${status}`;
      return [
        kit.send({ method: "GET", path }),
        kit.send({ method: "POST", path, reads: true }),
        kit.download({ method: "GET", path }),
        kit.sendHeld({ method: "GET", path }, ({ path: to }) => ({ path: to })),
      ].map(async (asked) => refusalOf(await run(asked)));
    })
  );
  for (const { message, reason } of refused) {
    assert.equal(reason, TROUBLE);
    assert.doesNotMatch(message, UNSURE);
  }
});

test("a refusal of the request itself says nothing of the kind", async () => {
  const { kit, run } = await signedIn();
  for (const status of [400, 403, 404, 409, 422, 429]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another: a 429 holds the account
    const exit = await run(kit.send({ method: "POST", path: `/no/${status}` }));
    const refused = refusalOf(exit);
    assert.equal(refused.reason, statusMeant(status));
    assert.doesNotMatch(refused.message, UNSURE);
  }
});

test("a worker that reads the answer itself has the same words", () => {
  const { service } = provider;
  const later = { "retry-after": "Mon, 28 Dec 2026 09:00:00 GMT" };
  assert.equal(statusMeant(503, "POST"), LEFT_OPEN);
  assert.equal(statusMeant(503, "POST", {}), LEFT_OPEN);
  assert.equal(statusMeant(503, "POST", later), TROUBLE);
  // Only a 503 says with it that nothing was done.
  assert.equal(statusMeant(502, "POST", later), LEFT_OPEN);
  assert.equal(statusMeant(501, "POST"), TROUBLE);
  assert.equal(statusMeant(502), TROUBLE);
  const refusal = { body: null, status: 503 };
  assert.equal(refusalMeant(service, refusal, "PUT").reason, LEFT_OPEN);
  assert.equal(
    refusalMeant(service, { ...refusal, headers: later }, "PUT").reason,
    TROUBLE
  );
  assert.equal(refusalMeant(service, refusal).reason, TROUBLE);
});

test("the service's own code stays beside it, and proves nothing", () => {
  const kit = defineService({
    ...provider.service,
    errors: { at: ["/error/status"], codes: ["UNAVAILABLE"] },
  });
  const { code, reason } = refusalMeant(
    kit.service,
    { body: { error: { status: "UNAVAILABLE" } }, status: 503 },
    "POST"
  );
  assert.deepEqual([code, reason], ["UNAVAILABLE", LEFT_OPEN]);
});

test("only a server error is one", () => {
  assert.deepEqual(
    [200, 302, 408, 429, 499, 500, 501, 599].filter((status) =>
      failedOpenly({ status })
    ),
    [500, 599]
  );
});
