// A caller that wants no redirect followed: connect hands back the redirect itself, and a service
// worker's kit fails with it. Against connect's own request code and a service on this machine, then
// against the stand-in workers test with.
import assert from "node:assert/strict";

import { Effect, Exit, Result, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import { redirectTold } from "../src/api.ts";
import { request } from "../src/contracts.ts";
import { defineService, ServiceRefused } from "../src/kit.ts";
import { ServiceUnavailable } from "../src/service-contract.ts";
import { withConnect } from "../src/testing.ts";
import {
  provider,
  refusalOf,
  signedIn,
  STATUSES,
  UNSURE,
} from "./redirecting.ts";

/** What the message of a refused call may never hold: where within the other host it led. */
const LED = /sign-in|made-up/u;

test("a write answered with a redirect to another host's sign-in page fails, and that host is not asked", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/sign-in?next=made-up`);
  const paths = STATUSES.map((status) => `/to/${status}`);
  const exits = await Promise.all(
    paths.flatMap((path) =>
      (["POST", "PATCH", "DELETE"] as const).map(
        async (method) =>
          await run(kit.send({ method, path, redirects: "none" }))
      )
    )
  );
  const refused = exits.map(refusalOf);
  assert.deepEqual(
    refused.map(({ status }) => status),
    STATUSES.flatMap((status) => [status, status, status])
  );
  for (const { message } of refused) {
    assert.match(message, UNSURE);
    assert.doesNotMatch(message, LED);
  }
  // Each was sent once, and nothing else was.
  assert.deepEqual(
    home.seen.toSorted(),
    paths
      .flatMap((path) => [`DELETE ${path}`, `PATCH ${path}`, `POST ${path}`])
      .toSorted()
  );
  assert.deepEqual(abroad.seen, []);
});

test("a read stops at a redirect too, within the service and out of it, and a file as well", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  const read = {
    method: "GET",
    path: "/to/302",
    redirects: "none",
  } as const;
  leadsTo("/api/me");
  const within = await run(kit.send(read));
  leadsTo(`${abroad.origin}/sign-in`);
  const out = await run(kit.send(read));
  const file = await run(kit.download(read));
  for (const { message, redirected_to: host, status } of [
    within,
    out,
    file,
  ].map(refusalOf)) {
    assert.equal(status, 302);
    assert.doesNotMatch(message, UNSURE);
    assert.equal(host, undefined);
  }
  assert.deepEqual(home.seen, ["GET /to/302", "GET /to/302", "GET /to/302"]);
  assert.deepEqual(abroad.seen, []);
  // Without the option a file is still fetched from the host its address leads to.
  const { redirects: _none, ...plain } = read;
  assert.ok(Exit.isSuccess(await run(kit.download(plain))));
  assert.deepEqual(abroad.seen, ["GET /sign-in"]);
});

/** Made-up names of near networks, as a sign-on beside a self-hosted service has one. */
const NEAR = [
  // check-public: allow-next-line a made-up name the test proves is not given
  "nas.local",
  // check-public: allow-next-line a made-up name the test proves is not given
  "auth.internal",
  // check-public: allow-next-line a made-up name the test proves is not given
  "sso.lan",
  // check-public: allow-next-line a made-up name the test proves is not given
  "pi.home.arpa",
  // check-public: allow-next-line a made-up name the test proves is not given
  "box.example.ts.net",
];

test("the failure names the host of a redirect that leaves the service, and nothing else of it", async () => {
  const { kit, leadsTo, run } = await signedIn();
  const write = { method: "POST", path: "/to/302", redirects: "none" } as const;
  leadsTo("https://Login.example.com:8443/sign-in?next=made-up#x");
  const named = refusalOf(await run(kit.send(write)));
  assert.equal(named.redirected_to, "login.example.com");
  assert.match(named.message, /It leads to login\.example\.com\.$/u);
  assert.doesNotMatch(JSON.stringify(named), LED);
  // An address of a machine, a name kept for a near network and no address at all are not named.
  for (const to of [
    "http://127.0.0.1/sign-in",
    "http://[::1]/sign-in",
    "http://localhost/sign-in",
    ...NEAR.map((host) => `https://${host}/sign-in`),
    "https://",
  ]) {
    leadsTo(to);
    // oxlint-disable-next-line no-await-in-loop -- the service leads to one address at a time.
    const refused = refusalOf(await run(kit.send(write)));
    assert.equal(refused.redirected_to, undefined, to);
    assert.doesNotMatch(refused.message, /leads to/u);
  }
});

test("the service's own host is no other host to name, whatever its scheme and port", () => {
  const service = {
    ...provider.service,
    api: { ...provider.service.api, base_url: "https://tasks.example.com" },
  };
  const at = new URL("https://tasks.example.com/api/me");
  const hosts = [
    "http://tasks.example.com/sign-in",
    "https://tasks.example.com:8443/sign-in",
    "https://login.example.com/sign-in",
    ...NEAR.map((host) => `https://${host}/sign-in`),
  ].map((to) =>
    redirectTold(service, at, { method: "GET", redirects: "none" }, 302, to)
  );
  assert.deepEqual(hosts, [
    { redirect: null, redirect_host: null },
    { redirect: null, redirect_host: null },
    { redirect: null, redirect_host: "login.example.com" },
    ...NEAR.map(() => ({ redirect: null, redirect_host: null })),
  ]);
});

test("a write answered with any other 3xx is not said to be refused, and a read is as ever", async () => {
  const { kit, run } = await signedIn();
  const said = async (method: "GET" | "PUT") => {
    const exits = await Promise.all(
      [300, 304, 305, 306].map(
        async (status) =>
          await run(
            kit.send({ method, path: `/to/${status}`, redirects: "none" })
          )
      )
    );
    return exits.map((exit) => UNSURE.test(refusalOf(exit).message));
  };
  assert.deepEqual(await said("PUT"), [true, true, true, true]);
  assert.deepEqual(await said("GET"), [false, false, false, false]);
});

test("connect::request answers the redirect itself: its path within the service, else its host", async () => {
  const { leadsTo, run } = await signedIn();
  const ask = async (path = "/to/307") => {
    const exit = await run(
      call(request, {
        method: "GET",
        path,
        redirects: "none",
        service: "tasks",
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const { redirect, redirect_host: host, status } = exit.value;
    return [status, redirect, host];
  };
  leadsTo("/api/other?a=1");
  assert.deepEqual(await ask(), [307, "/api/other?a=1", null]);
  leadsTo("https://login.example.com/sign-in");
  assert.deepEqual(await ask(), [307, null, "login.example.com"]);
  assert.deepEqual(await ask("/api/me"), [200, null, null]);
});

/** A worker's own rule that lets every path of the service through. */
const anywhere = ({ path }: { readonly path: string }) => ({ path });

test("sendHeld keeps its rule within the service and stops where the service is left", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  const read = {
    method: "GET",
    path: "/to/302",
    redirects: "none",
  } as const;
  leadsTo("/api/me");
  const followed = await run(kit.sendHeld(read, anywhere));
  assert.ok(Exit.isSuccess(followed), String(followed));
  assert.deepEqual(home.seen, ["GET /to/302", "GET /api/me"]);
  leadsTo(`${abroad.origin}/sign-in`);
  const stopped = await run(
    kit.sendHeld({ ...read, path: "/to/303" }, anywhere)
  );
  assert.equal(refusalOf(stopped).status, 303);
  assert.deepEqual(abroad.seen, []);
});

test("a redirect whose query gives a name twice has no place in the rule's words, so it is the answer", async () => {
  const { home, kit, leadsTo, run } = await signedIn();
  leadsTo("/api/me?tag=a&tag=b");
  let isAsked = false;
  const stopped = await run(
    kit.sendHeld({ method: "GET", path: "/to/302" }, (to) => {
      isAsked = true;
      return anywhere(to);
    })
  );
  assert.equal(refusalOf(stopped).status, 302);
  assert.equal(isAsked, false);
  assert.deepEqual(home.seen, ["GET /to/302"]);
});

test("sendHeldWithHeaders hands on the headers of the answer it ends with, and asks there for the same kind", async () => {
  const { home, kit, leadsTo, run } = await signedIn();
  leadsTo("/api/me");
  const read = {
    accept: "text/plain",
    method: "GET",
    path: "/to/302",
    redirects: "none",
  } as const;
  const answered = await run(kit.sendHeldWithHeaders(read, anywhere));
  const [body, bare] = [
    await run(kit.sendHeld(read, anywhere)),
    await run(kit.sendHeldWithHeaders({ ...read, path: "/api/me" }, anywhere)),
  ];
  assert.ok(Exit.isSuccess(answered) && Exit.isSuccess(body));
  assert.deepEqual(answered.value.headers, { link: "</api/me>; rel=self" });
  assert.deepEqual(answered.value.body, body.value);
  assert.deepEqual(bare, answered);
  assert.deepEqual(new Set(home.accepts), new Set(["text/plain"]));
  leadsTo("/no/404");
  const refused = refusalOf(await run(kit.sendHeldWithHeaders(read, anywhere)));
  assert.equal(refused.status, 404);
});

const tasks = defineService({
  ...provider.service,
  api: {
    ...provider.service.api,
    base_url: "https://api.tasks.example.com",
  },
});
const add = defineFunction({
  description: "Adds one task.",
  error: tasks.Failure,
  id: "tasks::tasks::add",
  input: Schema.Struct({}),
  onBehalf: "nobody_else",
  output: Schema.Unknown,
});
const functions = serve(
  implement(add, () =>
    tasks.send({ method: "POST", path: "/x", redirects: "none" })
  )
);

test("the stand-in workers test with answers a redirect as connect does", async () => {
  const moved = {
    body: null,
    headers: { location: "https://login.example.com/sign-in" },
    status: 302,
  };
  const { run, sent } = withConnect(functions, moved, {
    service: tasks.service,
  });
  const result = await run(call(add, {}));
  assert.ok(Result.isFailure(result));
  assert.ok(result.failure instanceof ServiceRefused);
  assert.equal(result.failure.redirected_to, "login.example.com");
  assert.match(result.failure.message, UNSURE);
  assert.deepEqual(
    sent.map(({ redirects }) => redirects),
    ["none"]
  );
});

test("the stand-in hands on neither the address nor the body of a redirect out of the service", async () => {
  const ask = defineFunction({
    description: "Reads one task.",
    error: request.error,
    id: "tasks::tasks::raw",
    input: Schema.Struct({}),
    output: request.output,
    readOnly: true,
  });
  const reads = serve(
    implement(ask, () =>
      call(request, { method: "GET", path: "/x", service: "tasks" }).pipe(
        Effect.catchTag("CallFailed", Effect.die)
      )
    )
  );
  const answered = async (location: string) => {
    const { run } = withConnect(
      reads,
      { body: `Moved to ${location}`, headers: { location }, status: 302 },
      { service: tasks.service }
    );
    const result = await run(call(ask, {}));
    assert.ok(Result.isSuccess(result), String(result));
    const { body, headers } = result.success;
    return [body, headers?.location];
  };
  assert.deepEqual(await answered("https://files.example.com/x?part=7"), [
    null,
    undefined,
  ]);
  assert.deepEqual(await answered("/y"), ["Moved to /y", "/y"]);
});

test("an answer that does not say whether a redirect was followed is not passed on", async () => {
  // Without a description the stand-in says nothing of redirects, as an older connect does.
  const { run } = withConnect(functions, { body: {}, status: 200 });
  const result = await run(call(add, {}));
  assert.ok(Result.isFailure(result));
  assert.ok(result.failure instanceof ServiceUnavailable);
});
