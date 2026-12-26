// An answer that is read, JSON or text, comes from the service it was asked of: a redirect out of it is
// the answer. A file may lie elsewhere. Against connect's own request code, a service on this machine
// and another host beside it.
import assert from "node:assert/strict";

import { Exit } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { request } from "../src/contracts.ts";
import { refusalOf, signedIn, STATUSES, UNSURE } from "./redirecting.ts";

/** What a refusal may never hold: where the redirect led. */
const LED = /made-up|127\.0\.0\.1|example\.com/u;

test("a read answered with a redirect to another host fails, and that host is not asked", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/made-up?owner=me`);
  const paths = STATUSES.map((status) => `/to/${status}`);
  const exits = await Promise.all(
    paths.flatMap((path) =>
      [
        kit.send({ method: "GET", path }),
        kit.send({ accept: "text/plain", method: "GET", path }),
        kit.sendWithHeaders({ method: "GET", path }),
        kit.sendHeld({ method: "GET", path }, (to) => ({ path: to.path })),
      ].map(async (asked) => await run<unknown, unknown>(asked))
    )
  );
  const refused = exits.map(refusalOf);
  assert.deepEqual(
    refused.map(({ status }) => status),
    STATUSES.flatMap((status) => [status, status, status, status])
  );
  for (const refusal of refused) {
    assert.match(refusal.message, /a redirect that was not followed/u);
    assert.doesNotMatch(refusal.message, UNSURE);
    assert.equal(refusal.redirected_to, undefined);
    assert.doesNotMatch(JSON.stringify(refusal), LED);
  }
  assert.equal(home.seen.length, exits.length);
  assert.deepEqual(abroad.seen, []);
});

test("a host with a name on the internet is not named either", async () => {
  const { kit, leadsTo, run } = await signedIn();
  leadsTo("https://login.example.com/made-up");
  const refused = refusalOf(
    await run(kit.send({ method: "GET", path: "/to/302" }))
  );
  assert.equal(refused.redirected_to, undefined);
  assert.doesNotMatch(refused.message, LED);
});

test("a redirect within the service is followed, and one out of it after that is not", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  leadsTo("/api/me");
  const within = await run(kit.send({ method: "GET", path: "/to/301" }));
  assert.ok(Exit.isSuccess(within), String(within));
  assert.deepEqual(within.value, { email: "ada@example.com", id: "u-1" });
  assert.deepEqual(home.signed, ["GET /to/301", "GET /api/me"]);
  leadsTo("/to/302", { "/to/302": `${abroad.origin}/made-up` });
  const second = await run(kit.send({ method: "GET", path: "/to/301" }));
  assert.equal(refusalOf(second).status, 302);
  assert.deepEqual(abroad.seen, []);
});

test("a file is fetched where its address leads, without the credential", async () => {
  const { abroad, kit, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/file`);
  const file = await run(kit.download({ method: "GET", path: "/to/302" }));
  assert.ok(Exit.isSuccess(file), String(file));
  assert.deepEqual(abroad.seen, ["GET /file"]);
  assert.deepEqual(abroad.signed, []);
});

test("connect::request answers the redirect itself, also to a caller with rules of its own", async () => {
  const { abroad, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/made-up`);
  const read = { method: "GET", path: "/to/307", service: "tasks" } as const;
  const plain = await run(call(request, read));
  assert.ok(Exit.isSuccess(plain), String(plain));
  assert.equal(plain.value.status, 307);
  assert.equal(plain.value.redirect, undefined);
  assert.equal(plain.value.redirect_host, undefined);
  const away = await run(call(request, { ...read, redirects: "away" }));
  assert.ok(Exit.isSuccess(away), String(away));
  assert.deepEqual([away.value.status, away.value.redirect], [307, null]);
  assert.deepEqual(abroad.seen, []);
});

test("an answer whose redirect leaves the service says nowhere where it led", async () => {
  const { abroad, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/made-up?part=7`);
  const asked = STATUSES.flatMap((status) => {
    const path = `/to/${status}`;
    const read = { method: "GET", path, service: "tasks" } as const;
    return [
      read,
      { ...read, redirects: "away" },
      { ...read, redirects: "none" },
      { ...read, answer: "base64", redirects: "none" },
      { ...read, method: "POST" },
    ] as const;
  });
  const answers = await Promise.all(
    asked.map(async (input) => await run(call(request, input)))
  );
  for (const [at, answer] of answers.entries()) {
    assert.ok(Exit.isSuccess(answer), String(answer));
    assert.equal(answer.value.status, Number(asked[at]?.path.slice(4)));
    assert.equal(answer.value.body, null);
    assert.equal(answer.value.headers?.location, undefined);
    assert.equal(answer.value.headers?.link, undefined);
    assert.doesNotMatch(JSON.stringify(answer.value), LED);
  }
  assert.deepEqual(abroad.seen, []);
});

test("a file that is sent round at the other host says nowhere where either", async () => {
  const { abroad, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/to/302`);
  abroad.leadsTo("/to/302?part=7");
  const file = await run(
    call(request, {
      answer: "base64",
      method: "GET",
      path: "/to/302",
      service: "tasks",
    })
  );
  assert.ok(Exit.isSuccess(file), String(file));
  assert.equal(file.value.status, 302);
  assert.equal(file.value.body, null);
  assert.equal(file.value.headers?.location, undefined);
});

test("where something new lies, and a redirect within the service, are handed on", async () => {
  const { abroad, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/upload/7`);
  const read = { method: "GET", service: "tasks" } as const;
  for (const status of [200, 201]) {
    // oxlint-disable-next-line no-await-in-loop -- one service, in order.
    const made = await run(
      call(request, { method: "POST", path: `/to/${status}`, service: "tasks" })
    );
    assert.ok(Exit.isSuccess(made), String(made));
    assert.equal(made.value.headers?.location, `${abroad.origin}/upload/7`);
    assert.notEqual(made.value.body, null);
  }
  leadsTo("/api/me");
  const within = await run(
    call(request, { ...read, path: "/to/302", redirects: "away" })
  );
  assert.ok(Exit.isSuccess(within), String(within));
  assert.equal(within.value.headers?.location, "/api/me");
  assert.equal(within.value.headers?.link, "</api/me>; rel=next");
  assert.equal(within.value.redirect, "/api/me");
});
