// When a key ends, as the service says of that very key (src/key-end.ts): asked when it is linked
// and at each check, told in time, and never in the way of the account.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { checkAccountsLive, listAccountsLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { sayingOf } from "../src/said.ts";
import { registerServiceLive, whyNot } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";

const DAY = 86_400_000;
/** The day so many days from now, as a service writes it. */
const dayIn = (days: number) =>
  new Date(Date.now() + days * DAY).toISOString().slice(0, 10);

const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));

/** A body that never comes. */
const HANGS = "hangs";

/** What it answers when a key asks about itself. */
interface Said {
  status: number;
  body: unknown;
  /** Where the answer about the key redirects to. */
  location?: string;
}

/** A service that knows one person, and says of any key what `said` holds. */
const forge = async (said: Said) => {
  const asked: string[] = [];
  const server = createServer((request, response) => {
    if (said.body === HANGS && request.url !== "/api/me") {
      return;
    }
    asked.push(`${request.url ?? ""} ${request.headers.authorization ?? ""}`);
    const [status, body] =
      request.url === "/api/me"
        ? [200, { id: 7, login: "ada" }]
        : [said.status, said.body];
    if (request.url !== "/api/me" && said.location !== undefined) {
      response.setHeader("location", said.location);
    }
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = portOf(server.address());
  const service: Service = {
    api: { base_url: `http://127.0.0.1:${port}` },
    auth: {
      ends: { field: "expires_at", path: "/api/keys/self" },
      in: "header",
      name: "Authorization",
      prefix: "Bearer ",
      type: "api_key",
    },
    id: "forge",
    identity: { id: "id", name: "login", path: "/api/me" },
    name: "Forge",
  };
  const made = makeWorld();
  const opened = open(made);
  onTestFinished(opened.close);
  const run = async <A, E>(
    effect: Effect.Effect<
      A,
      E,
      Parameters<typeof opened.run>[0] extends Effect.Effect<
        unknown,
        unknown,
        infer R
      >
        ? R
        : never
    >
  ) => {
    const exit = await opened.run(effect);
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  const register = async (described: Service, worker = "forge") => {
    await run(
      registerServiceLive.handler(described).pipe(
        Effect.provideService(CurrentInvocation, {
          caller: {
            function: undefined,
            invocation: undefined,
            worker,
          },
          functionId: "connect::services::register",
          invocationId: "test",
          recognised: Effect.succeed("recognised" as const),
          within: undefined,
        })
      )
    );
  };
  await register(service);
  const paste = async (key: string, account?: string) => {
    const given = { key, service: "forge" };
    return await run(
      linkNewKeyLive
        .handler(account === undefined ? given : { ...given, account })
        .pipe(Effect.flatMap(asAccount))
    );
  };
  const listed = async () => {
    const { accounts } = await run(listAccountsLive.handler({}));
    return accounts[0];
  };
  const ends = async () => {
    const account = await listed();
    return account?.ends;
  };
  const status = async () => {
    const account = await listed();
    return account?.status;
  };
  const check = async () =>
    await run(checkAccountsLive.handler({ force: true }));
  return { asked, check, ends, made, paste, register, service, status };
};

test("a key's end is asked with that key when it is linked, and shown on the account", async () => {
  const day = dayIn(300);
  const { asked, ends, paste } = await forge({
    body: { expires_at: day, name: "iii" },
    status: 200,
  });
  await paste("k-one");
  assert.deepEqual(await ends(), {
    at: `${day}T00:00:00.000Z`,
    latest: false,
    soon: false,
  });
  assert.ok(asked.includes("/api/keys/self Bearer k-one"));
});

test("in its last two weeks it is time to tell, and a new key starts anew", async () => {
  const said = { body: { expires_at: dayIn(360) }, status: 200 };
  const { check, ends, made, paste } = await forge(said);
  const { account } = await paste("k-one");
  // Given nearly a year ago.
  made.changeAccount("forge", account, (stored) => ({
    ...stored,
    began_at: `${dayIn(-360)}T00:00:00.000Z`,
  }));
  said.body = { expires_at: dayIn(3) };
  await check();
  const before = await ends();
  assert.equal(before?.soon, true);
  said.body = { expires_at: dayIn(365) };
  await paste("k-two", account);
  const after = await ends();
  assert.equal(after?.soon, false);
});

test("a service that cannot say now leaves what it said, and one that says none takes it back", async () => {
  const day = dayIn(200);
  const said: Said = {
    body: { expires_at: day },
    status: 200,
  };
  const { check, ends, paste } = await forge(said);
  await paste("k-one");
  for (const [status, body] of [
    [401, { expires_at: "2020-01-01" }],
    [403, { expires_at: "2020-01-01" }],
    [500, "down"],
    [200, { name: "iii" }],
    [200, []],
    [200, { expires_at: "soon" }],
    [200, { expires_at: 7 }],
  ] as const) {
    said.status = status;
    said.body = body;
    // eslint-disable-next-line no-await-in-loop -- one answer after the other
    await check();
    // eslint-disable-next-line no-await-in-loop -- one answer after the other
    const shown = await ends();
    assert.equal(shown?.at, `${day}T00:00:00.000Z`, String(status));
  }
  said.status = 200;
  said.body = { expires_at: null };
  await check();
  assert.equal(await ends(), undefined);
});

test("when a key ends is the service's own word: what another address says of it is not read", async () => {
  const day = dayIn(200);
  const elsewhere = await forge({
    body: { expires_at: dayIn(900) },
    status: 200,
  });
  const said: Said = { body: { expires_at: day }, status: 200 };
  const { asked, check, ends, paste } = await forge(said);
  await paste("k-one");
  said.location = `${elsewhere.service.api.base_url}/api/keys/self`;
  said.status = 302;
  const before = asked.length;
  await check();
  assert.ok(asked.slice(before).includes("/api/keys/self Bearer k-one"));
  assert.deepEqual(elsewhere.asked, []);
  const shown = await ends();
  assert.equal(shown?.at, `${day}T00:00:00.000Z`);
});

test("a service that begins to say when keys end keeps its accounts connected", async () => {
  const day = dayIn(250);
  const { check, ends, paste, register, service, status } = await forge({
    body: { expires_at: day },
    status: 200,
  });
  assert.ok(service.auth.type === "api_key");
  const { ends: _said, ...auth } = service.auth;
  await register({ ...service, auth });
  await paste("k-one");
  assert.equal(await ends(), undefined);
  await register(service);
  assert.equal(await status(), "connected");
  await check();
  assert.equal(await status(), "connected");
  const shown = await ends();
  assert.equal(shown?.at, `${day}T00:00:00.000Z`);
});

test("a service that hangs holds nobody up: the key is connected, and a new one drops the old end", async () => {
  const said: Said = { body: { expires_at: dayIn(200) }, status: 200 };
  const { ends, paste, status } = await forge(said);
  const { account } = await paste("k-one");
  assert.ok((await ends()) !== undefined);
  said.body = HANGS;
  const began = Date.now();
  await paste("k-two", account);
  assert.ok(Date.now() - began < 10_000);
  assert.equal(await status(), "connected");
  // What was said of the key before says nothing of this one.
  assert.equal(await ends(), undefined);
});

test("a time without a zone is in UTC, wherever connect runs", async () => {
  const { ends, paste } = await forge({
    body: { expires_at: `${dayIn(100)}T06:30:00` },
    status: 200,
  });
  await paste("k-one");
  const shown = await ends();
  assert.equal(shown?.at, `${dayIn(100)}T06:30:00.000Z`);
});

test("one worker of a suite learns where keys end before the other, and both stay", async () => {
  const { register, service } = await forge({ body: {}, status: 200 });
  assert.ok(service.auth.type === "api_key");
  const { ends: _said, ...auth } = service.auth;
  const suite = { id: "forges", name: "Forges" };
  const first = { ...service, auth, id: "forge-code", suite };
  const second = { ...service, auth, id: "forge-wiki", suite };
  await register(first, "forge-code");
  await register(second, "forge-wiki");
  await register({ ...first, auth: service.auth }, "forge-code");
  await register(second, "forge-wiki");
  await register({ ...second, auth: service.auth }, "forge-wiki");
});

test("a path that leaves the API or a field that is none is refused at registration", async () => {
  const { service } = await forge({ body: {}, status: 200 });
  assert.ok(service.auth.type === "api_key");
  assert.equal(whyNot(service), undefined);
  for (const ends of [
    { field: "expires_at", path: "keys" },
    { field: "expires_at", path: "/../keys" },
    { field: "expires_at", path: "/keys?x=1" },
    { field: "expires_at", path: "//evil.example.com" },
    { field: "a.b", path: "/keys" },
  ]) {
    const refused = whyNot({ ...service, auth: { ...service.auth, ends } });
    assert.match(
      refused === undefined ? "" : sayingOf(refused).id,
      /key-ends/u
    );
  }
  // Without an identity request a refusal there would stand for a refused key.
  const { identity: _who, ...nobody } = service;
  const refused = whyNot(nobody);
  assert.match(refused === undefined ? "" : sayingOf(refused).id, /key-ends/u);
});
