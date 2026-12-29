// Which redirect sends a request again and which is the answer, and what a caller is told of a change
// then. Against connect's own request code and a service on this machine.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { request } from "../src/contracts.ts";
import { isFollowed } from "../src/http-redirects.ts";
import { refusalOf, signedIn, STATUSES, UNSURE } from "./redirecting.ts";

const WRITES = ["DELETE", "PATCH", "POST", "PUT"] as const;
const BODY = { name: "x" };
const JSON_BODY = JSON.stringify(BODY);

/** Those that ask for the same request again. */
const AGAIN = new Set([307, 308]);

test("a redirect within the service sends a change again as it was, or is the answer: none makes a read of it", async () => {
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
    const arrived = AGAIN.has(status) ? [asked, `${method} /api/me`] : [asked];
    assert.deepEqual(home.seen, arrived);
    assert.deepEqual(
      home.bodies,
      arrived.map((one) => `${one} ${JSON_BODY}`)
    );
    if (AGAIN.has(status)) {
      assert.ok(Exit.isSuccess(exit), String(exit));
    } else {
      const refused = refusalOf(exit);
      assert.equal(refused.status, status);
      assert.match(refused.message, UNSURE);
      assert.match(refused.message, /look before sending it again/u);
    }
  }
});

test("a request that is sent again within the service carries the caller's own headers, and none out of it", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  const headers = { "if-match": "v1" };
  leadsTo("/api/me", { "/to/307": "/to/308" });
  const changed = await run(
    kit.send({ headers, method: "DELETE", path: "/to/307" })
  );
  assert.ok(Exit.isSuccess(changed), String(changed));
  const read = await run(kit.send({ headers, method: "GET", path: "/to/302" }));
  assert.ok(Exit.isSuccess(read), String(read));
  assert.deepEqual(home.conditions, [
    "DELETE /to/307 v1",
    "DELETE /to/308 v1",
    "DELETE /api/me v1",
    "GET /to/302 v1",
    "GET /api/me v1",
  ]);
  // Only a file is fetched from another host.
  leadsTo(`${abroad.origin}/file`);
  const file = await run(
    kit.download({ headers, method: "GET", path: "/to/302" })
  );
  assert.ok(Exit.isSuccess(file), String(file));
  assert.deepEqual(abroad.seen, ["GET /file"]);
  assert.deepEqual(abroad.conditions, []);
});

const followed = (method: string) =>
  STATUSES.filter((status) => isFollowed(status, method));

test("the rule by itself: every redirect of a read, and only a 307 and a 308 of a change", () => {
  assert.deepEqual(followed("GET"), STATUSES);
  for (const method of WRITES) {
    assert.deepEqual(followed(method), [307, 308]);
  }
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
    ["PUT", 303],
    ["POST", 302],
    ["POST", 303],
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

test("the rule is told where a write's redirect within the service points, and its answer sends nothing", async () => {
  const { home, kit, leadsTo, run } = await signedIn();
  const write = { method: "DELETE", path: "/to/303" } as const;
  const told: unknown[] = [];
  leadsTo("/api/task/42?expand=all");
  for (const answer of [undefined, { path: "/api/me" }]) {
    const refused = refusalOf(
      // oxlint-disable-next-line no-await-in-loop -- one at a time, so each is told apart.
      await run(
        kit.sendHeld(write, (to) => {
          told.push(to);
          return answer;
        })
      )
    );
    assert.equal(refused.status, 303);
    assert.equal(refused.redirected_to, undefined);
  }
  const task = { path: "/api/task/42", query: { expand: "all" } };
  assert.deepEqual(told, [task, task]);
  // Out of the service the rule is not asked: the failure says which host it was.
  leadsTo("https://login.example.com/api/task/42");
  let isAsked = false;
  const out = refusalOf(
    await run(
      kit.sendHeld(write, () => {
        isAsked = true;
      })
    )
  );
  assert.equal(isAsked, false);
  assert.equal(out.status, 303);
  assert.equal(out.redirected_to, "login.example.com");
  assert.deepEqual(home.seen, [
    "DELETE /to/303",
    "DELETE /to/303",
    "DELETE /to/303",
  ]);
});

test("a change that was sent again as it was is refused as itself", async () => {
  const { kit, leadsTo, run } = await signedIn();
  leadsTo("/no/404");
  const refused = refusalOf(
    await run(kit.send({ method: "POST", path: "/to/307" }))
  );
  assert.equal(refused.status, 404);
  assert.doesNotMatch(refused.message, UNSURE);
});

test("a 401 after a redirect does not speak for the sign-in, so the change is not sent a third time", async () => {
  const { home, kit, leadsTo, run } = await signedIn();
  leadsTo("/lapsed");
  const refused = refusalOf(
    await run(kit.send({ method: "POST", path: "/to/307" }))
  );
  assert.equal(refused.status, 401);
  assert.deepEqual(home.seen, ["POST /to/307", "POST /lapsed"]);
});

test("connect::request hands on the redirect of a change with its own status, and asks nothing more", async () => {
  const { home, leadsTo, run } = await signedIn();
  leadsTo("/api/me");
  const answered = async (redirects?: "away") => {
    const exit = await run(
      call(request, {
        method: "POST",
        path: "/to/303",
        service: "tasks",
        ...(redirects !== undefined && { redirects }),
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return [exit.value.status, exit.value.redirect];
  };
  assert.deepEqual(await answered(), [303, undefined]);
  assert.deepEqual(await answered("away"), [303, "/api/me"]);
  assert.deepEqual(home.seen, ["POST /to/303", "POST /to/303"]);
});

test("a call that only reads, though it goes out as a POST, is told of no change", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  const read = { method: "POST", path: "/to/302", reads: true } as const;
  leadsTo(`${abroad.origin}/sign-in`);
  const out = refusalOf(await run(kit.send(read)));
  assert.equal(out.status, 302);
  assert.match(out.message, /that was not followed/u);
  leadsTo("/api/me");
  const within = refusalOf(await run(kit.send(read)));
  for (const { message } of [out, within]) {
    assert.doesNotMatch(message, UNSURE);
  }
  assert.deepEqual(home.seen, ["POST /to/302", "POST /to/302"]);
  assert.deepEqual(abroad.seen, []);
});

test("only a POST says that it reads", async () => {
  const { kit } = await signedIn();
  // @ts-expect-error -- a DELETE changes something, whatever its caller says of it.
  const sent = kit.send({ method: "DELETE", path: "/x", reads: true });
  assert.ok(Effect.isEffect(sent));
});
