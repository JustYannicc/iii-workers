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
