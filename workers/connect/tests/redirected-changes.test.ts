// Which redirect sends a request again, which makes a read of it and which is the answer, and what a
// caller is told where a write became a read. Against connect's own request code and a service on this
// machine.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { request } from "../src/contracts.ts";
import { asksFor } from "../src/http-redirects.ts";
import { ServiceUnavailable } from "../src/service-contract.ts";
import { refusalOf, signedIn, STATUSES, UNSURE } from "./redirecting.ts";

const WRITES = ["DELETE", "PATCH", "POST", "PUT"] as const;
const BODY = { name: "x" };
const JSON_BODY = JSON.stringify(BODY);

/** What arrives where a write's redirect within the service leads; undefined for nothing. */
const arrives = (method: string, status: number) => {
  if (status === 307 || status === 308) {
    return method;
  }
  return status === 303 || method === "POST" ? "GET" : undefined;
};

test("a redirect within the service sends a write again, makes a read of it, or is the answer", async () => {
  const { home, kit, leadsTo, run } = await signedIn();
  leadsTo("/api/me");
  const writes = WRITES.flatMap((method) =>
    STATUSES.map((status) => ({ method, path: `/to/${status}`, status }))
  );
  for (const { method, path, status } of writes) {
    home.seen.length = 0;
    home.bodies.length = 0;
    const asked = `${method} ${path}`;
    // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is told apart.
    const exit = await run(kit.send({ body: BODY, method, path }));
    const arrived = arrives(method, status);
    const then = arrived === undefined ? [] : [`${arrived} /api/me`];
    assert.deepEqual(home.seen, [asked, ...then]);
    assert.deepEqual(
      home.bodies,
      [asked, ...then.filter((one) => !one.startsWith("GET"))].map(
        (one) => `${one} ${JSON_BODY}`
      )
    );
    if (arrived === undefined) {
      const refused = refusalOf(exit);
      assert.equal(refused.status, status);
      assert.match(refused.message, UNSURE);
    } else {
      assert.ok(Exit.isSuccess(exit), String(exit));
    }
  }
});

const asked = (method: string) =>
  STATUSES.map((status) => asksFor(status, method));

test("the rule by itself: a read stays one, and only a PUT, a PATCH or a DELETE stops", () => {
  const stops = ["stop", "stop", "read", "again", "again"];
  const reads = ["read", "read", "read", "again", "again"];
  assert.deepEqual(["GET", "POST"].map(asked), [reads, reads]);
  assert.deepEqual(["PUT", "PATCH", "DELETE"].map(asked), [
    stops,
    stops,
    stops,
  ]);
});

test("a write that goes round in a circle ends, and the last redirect is the one not followed", async () => {
  const { home, kit, leadsTo, run } = await signedIn();
  leadsTo("/to/307");
  const refused = refusalOf(
    await run(kit.send({ method: "PUT", path: "/to/307" }))
  );
  assert.match(refused.message, /with a redirect that was not followed/u);
  assert.match(refused.message, UNSURE);
  assert.equal(home.seen.length, 6);
  // One 302 ends it at once, also after a 307.
  home.seen.length = 0;
  leadsTo("/api/me", { "/to/307": "/to/302" });
  refusalOf(await run(kit.send({ method: "PUT", path: "/to/307" })));
  assert.deepEqual(home.seen, ["PUT /to/307", "PUT /to/302"]);
});

test("a worker's own rule for paths never sends a write again: that redirect is the answer", async () => {
  const { home, kit, leadsTo, run } = await signedIn();
  leadsTo("/api/me");
  for (const [method, status] of [
    ["PUT", 301],
    ["PATCH", 302],
    ["DELETE", 302],
    ["POST", 308],
  ] as const) {
    home.seen.length = 0;
    const path = `/to/${status}`;
    const refused = refusalOf(
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is told apart.
      await run(kit.sendHeld({ method, path }, (to) => ({ path: to.path })))
    );
    assert.equal(refused.status, status);
    assert.match(refused.message, UNSURE);
    assert.deepEqual(home.seen, [`${method} ${path}`]);
  }
});

test("a refusal of the read that a write became does not say that the write was refused", async () => {
  const { abroad, kit, leadsTo, run } = await signedIn();
  const write = { method: "POST", path: "/to/303" } as const;
  leadsTo("/no/404");
  const here = [
    await run(kit.send(write)),
    await run(kit.sendHeld(write, ({ path }) => ({ path }))),
  ];
  leadsTo(`${abroad.origin}/no/403`);
  const there = await run(kit.send({ ...write, redirects: "result" }));
  const refused = [...here, there].map(refusalOf);
  assert.deepEqual(
    refused.map(({ status }) => status),
    [404, 404, 403]
  );
  for (const { message } of refused) {
    assert.match(message, UNSURE);
  }
  // One that was sent again as it was is refused as itself.
  leadsTo("/no/404");
  const again = refusalOf(await run(kit.send({ ...write, path: "/to/307" })));
  assert.doesNotMatch(again.message, UNSURE);
});

test("nor does another host that does not answer", async () => {
  const { abroad, kit, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/gone`);
  const exit = await run(
    kit.send({ method: "POST", path: "/to/303", redirects: "result" })
  );
  assert.ok(Exit.isFailure(exit));
  const [reason] = exit.cause.reasons;
  assert.ok(
    reason?._tag === "Fail" && reason.error instanceof ServiceUnavailable
  );
  assert.match(reason.error.message, /look whether it was made/u);
});

test("the result kept elsewhere is found through a second redirect there, whatever its status", async () => {
  const { abroad, kit, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/to/307`);
  abroad.leadsTo("/result");
  const exit = await run(
    kit.send({
      body: BODY,
      method: "POST",
      path: "/to/303",
      redirects: "result",
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(abroad.seen, ["GET /to/307", "GET /result"]);
  assert.deepEqual([...abroad.bodies, ...abroad.signed], []);
});

test("a PUT with a 302 stops, also for a caller that wants the result kept elsewhere", async () => {
  const { abroad, kit, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/result`);
  const refused = refusalOf(
    await run(kit.send({ method: "PUT", path: "/to/302", redirects: "result" }))
  );
  assert.match(refused.message, UNSURE);
  assert.deepEqual(abroad.seen, []);
});

test("connect::request says that the answer is to a read a write became, and only then", async () => {
  const { leadsTo, run } = await signedIn();
  leadsTo("/api/me");
  const became = async (
    method: (typeof request.input.Type)["method"],
    path: string
  ) => {
    const exit = await run(call(request, { method, path, service: "tasks" }));
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value.became_read;
  };
  assert.equal(await became("POST", "/to/302"), true);
  assert.equal(await became("PUT", "/to/303"), true);
  assert.equal(await became("POST", "/api/me"), undefined);
  assert.equal(await became("GET", "/to/302"), undefined);
});

test("a call that only reads, though it goes out as a POST, is told of no change", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  const read = { method: "POST", path: "/to/302", reads: true } as const;
  leadsTo(`${abroad.origin}/sign-in`);
  const out = refusalOf(await run(kit.send(read)));
  assert.equal(out.status, 302);
  assert.match(out.message, /that was not followed/u);
  leadsTo("/no/404");
  const missing = refusalOf(await run(kit.send(read)));
  for (const { message } of [out, missing]) {
    assert.doesNotMatch(message, UNSURE);
  }
  assert.deepEqual(home.seen, ["POST /to/302", "POST /to/302", "GET /no/404"]);
  assert.deepEqual(abroad.seen, []);
});

test("sendWithHeaders hands on that a redirect made a read of a write, whose body then tells", async () => {
  const { kit, leadsTo, run } = await signedIn();
  leadsTo("/api/me");
  const became = async (path: string) => {
    const exit = await run(kit.sendWithHeaders({ method: "POST", path }));
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value.becameRead;
  };
  assert.deepEqual(
    [await became("/to/302"), await became("/to/307"), await became("/api/me")],
    [true, undefined, undefined]
  );
});

test("only a POST says that it reads", async () => {
  const { kit } = await signedIn();
  // @ts-expect-error -- a DELETE changes something, whatever its caller says of it.
  const sent = kit.send({ method: "DELETE", path: "/x", reads: true });
  assert.ok(Effect.isEffect(sent));
});
