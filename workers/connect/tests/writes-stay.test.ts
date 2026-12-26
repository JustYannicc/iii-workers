// A request that changes something stays with its service: a redirect out of it is the answer, unless
// the caller says that the service keeps the result of a write elsewhere. Against connect's own
// request code and a service on this machine, then against the stand-in workers test with.
import assert from "node:assert/strict";

import { Exit, Result, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { test } from "vitest";

import { request } from "../src/contracts.ts";
import {
  defineService,
  refusalMeant,
  ServiceRefused,
  statusMeant,
} from "../src/kit.ts";
import { withConnect } from "../src/testing.ts";
import {
  provider,
  refusalOf,
  signedIn,
  STATUSES,
  UNSURE,
} from "./redirecting.ts";

const WRITES = ["DELETE", "PATCH", "POST", "PUT"] as const;

test("no write follows a redirect out of the service, whatever its method and the status", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/sign-in`);
  const writes = WRITES.flatMap((method) =>
    STATUSES.map((status) => ({ method, path: `/to/${status}`, status }))
  );
  const refused = await Promise.all(
    writes.map(async ({ method, path }) =>
      refusalOf(await run(kit.send({ method, path })))
    )
  );
  assert.deepEqual(
    refused.map(({ status }) => status),
    writes.map(({ status }) => status)
  );
  for (const { message } of refused) {
    assert.match(message, UNSURE);
    assert.doesNotMatch(message, /sign-in/u);
  }
  assert.deepEqual(
    home.seen.toSorted(),
    writes.map(({ method, path }) => `${method} ${path}`).toSorted()
  );
  assert.deepEqual(abroad.seen, []);
});

test("nor does one that carries JSON or a file, or goes by a worker's own rule for paths", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/sign-in`);
  const write = { method: "POST", path: "/to/302" } as const;
  const body = { name: "x" };
  const refused = [
    await run(kit.send({ ...write, body })),
    await run(
      kit.send({ ...write, bytes: { base64: "eA==", content_type: "text/x" } })
    ),
    await run(kit.sendWithHeaders({ ...write, body })),
    await run(kit.sendHeld({ ...write, body }, ({ path }) => ({ path }))),
  ].map(refusalOf);
  for (const { message } of refused) {
    assert.match(message, UNSURE);
  }
  assert.deepEqual(
    home.seen,
    refused.map(() => "POST /to/302")
  );
  assert.deepEqual(abroad.seen, []);
});

test("within the service a write's redirect is followed as ever, until one leads out of it", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  leadsTo("/api/me");
  const read = await run(kit.send({ method: "POST", path: "/to/303" }));
  assert.ok(Exit.isSuccess(read), String(read));
  const repeated = await run(kit.send({ method: "POST", path: "/to/307" }));
  assert.ok(Exit.isSuccess(repeated), String(repeated));
  assert.deepEqual(home.seen, [
    "POST /to/303",
    "GET /api/me",
    "POST /to/307",
    "POST /api/me",
  ]);
  home.seen.length = 0;
  leadsTo(`${abroad.origin}/sign-in`, { "/to/303": "/to/302" });
  const write = { method: "POST", path: "/to/303" } as const;
  // By connect, and by a worker's own rule for paths.
  for (const out of [
    await run(kit.send(write)),
    await run(kit.sendHeld(write, ({ path }) => ({ path }))),
  ].map(refusalOf)) {
    assert.equal(out.status, 302);
    assert.match(out.message, UNSURE);
  }
  assert.deepEqual(home.seen, [
    "POST /to/303",
    "GET /to/302",
    "POST /to/303",
    "GET /to/302",
  ]);
  assert.deepEqual(abroad.seen, []);
});

test("a write that a redirect turned into a read stays one, and only 307 and 308 send it again", async () => {
  const { home, kit, leadsTo, run } = await signedIn();
  const body = { name: "x" };
  const json = JSON.stringify(body);
  const received = async (first: number, second: number) => {
    home.seen.length = 0;
    home.bodies.length = 0;
    leadsTo("/api/me", { [`/to/${first}`]: `/to/${second}` });
    const exit = await run(
      kit.send({ body, method: "POST", path: `/to/${first}` })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return { bodies: [...home.bodies], seen: [...home.seen] };
  };
  assert.deepEqual(await received(303, 307), {
    bodies: [`POST /to/303 ${json}`],
    seen: ["POST /to/303", "GET /to/307", "GET /api/me"],
  });
  assert.deepEqual(await received(303, 308), {
    bodies: [`POST /to/303 ${json}`],
    seen: ["POST /to/303", "GET /to/308", "GET /api/me"],
  });
  assert.deepEqual(await received(307, 303), {
    bodies: [`POST /to/307 ${json}`, `POST /to/303 ${json}`],
    seen: ["POST /to/307", "POST /to/303", "GET /api/me"],
  });
  assert.deepEqual(await received(307, 308), {
    bodies: ["/to/307", "/to/308", "/api/me"].map(
      (path) => `POST ${path} ${json}`
    ),
    seen: ["POST /to/307", "POST /to/308", "POST /api/me"],
  });
});

test("a worker that reads the answer itself has the same words for a write's redirect", () => {
  const { service } = provider;
  const refusal = { body: null, status: 302 };
  assert.match(statusMeant(302, "POST"), UNSURE);
  assert.match(refusalMeant(service, refusal, "PUT").reason, UNSURE);
  // Not for a read, nor for an answer that is a refusal.
  assert.doesNotMatch(statusMeant(302), UNSURE);
  assert.doesNotMatch(refusalMeant(service, refusal).reason, UNSURE);
  assert.equal(statusMeant(403, "POST"), statusMeant(403));
});

test("a caller that says so reads the result a service keeps elsewhere, and sends nothing there", async () => {
  const { abroad, home, kit, leadsTo, run } = await signedIn();
  leadsTo(`${abroad.origin}/result`);
  const ask = async (status: number) =>
    await run(
      kit.send({
        body: { name: "x" },
        method: "POST",
        path: `/to/${status}`,
        redirects: "result",
      })
    );
  const kept = [await ask(301), await ask(302), await ask(303)];
  for (const exit of kept) {
    assert.ok(Exit.isSuccess(exit), String(exit));
    assert.deepEqual(exit.value, { email: "ada@example.com", id: "u-1" });
  }
  const read = kept.map(() => "GET /result");
  assert.deepEqual(abroad.seen, read);
  // Those two would repeat the write there.
  for (const refused of [await ask(307), await ask(308)].map(refusalOf)) {
    assert.match(refused.message, UNSURE);
  }
  assert.deepEqual(abroad.seen, read);
  assert.deepEqual(abroad.signed, []);
  assert.equal(home.signed.length, 5);
});

test("connect::request names the host a write was redirected to, and a file is fetched where it lies", async () => {
  const { abroad, leadsTo, run } = await signedIn();
  const ask = async (asked: Partial<typeof request.input.Type> = {}) => {
    const exit = await run(
      call(request, {
        method: "POST",
        path: "/to/302",
        service: "tasks",
        ...asked,
      })
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    const { redirect, redirect_host: host, status } = exit.value;
    return [status, redirect, host];
  };
  leadsTo("https://login.example.com/sign-in");
  assert.deepEqual(await ask(), [302, undefined, "login.example.com"]);
  assert.deepEqual(await ask({ redirects: "away" }), [
    302,
    null,
    "login.example.com",
  ]);
  assert.deepEqual(await ask({ path: "/api/me" }), [200, undefined, undefined]);
  leadsTo(`${abroad.origin}/file`);
  assert.deepEqual(await ask(), [302, undefined, null]);
  assert.deepEqual(await ask({ answer: "base64", method: "GET" }), [
    200,
    undefined,
    undefined,
  ]);
  assert.deepEqual(abroad.seen, ["GET /file"]);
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

test("the stand-in workers test with tells a write of its redirect as connect does", async () => {
  const { run } = withConnect(
    serve(implement(add, () => tasks.send({ method: "POST", path: "/x" }))),
    {
      body: null,
      headers: { location: "https://login.example.com/sign-in" },
      status: 302,
    },
    { service: tasks.service }
  );
  const result = await run(call(add, {}));
  assert.ok(Result.isFailure(result));
  assert.ok(result.failure instanceof ServiceRefused);
  assert.equal(result.failure.redirected_to, "login.example.com");
  assert.match(result.failure.message, UNSURE);
});
