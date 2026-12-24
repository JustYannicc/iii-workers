// One decision for a key's refusal. A plain 401, a refusal read from a body (token_refused) and a
// declared key-specific refusal (key_check.refused) all end a sign-in only when the service's
// identity endpoint refuses the very same key. A healthy or unreadable answer there leaves the
// account as it was and hands the caller the original refusal. A service with no identity endpoint
// takes a declared key-specific refusal as said, and a plain 401 at the second (check-rule.test.ts),
// never a body's generic refusal.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { listAccountsLive, requestLive } from "../src/functions.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { makeWorld, open } from "./harness.ts";

interface Reply {
  readonly status: number;
  readonly body: Schema.Json;
  readonly headers?: Record<string, string>;
}

const PATH = "/things";
const KEY = "synthetic-review-key";
const OK: Reply = { body: { ok: true }, status: 200 };

const refusals = {
  "a plain 401": { reply: { body: {}, status: 401 }, answered: 401 },
  "a refusal read from a body": {
    reply: { body: { error: "invalid_auth" }, status: 200 },
    answered: 401,
  },
  "a declared key refusal": { reply: { body: {}, status: 403 }, answered: 403 },
} as const;

const identityAnswers = {
  healthy: { body: { email: "x@example.com", id: "u-1" }, status: 200 },
  "unreadable (a server error)": { body: {}, status: 500 },
  "unreadable (a redirect)": {
    body: {},
    headers: { location: "/elsewhere" },
    status: 302,
  },
  refusing: { body: {}, status: 401 },
} as const satisfies Record<string, Reply>;

const describe = (base: string, identity: boolean): Service => {
  const service: Service = {
    api: {
      base_url: base,
      key_check: { paths: [PATH], refused: [403] },
      token_refused: { field: "error", values: ["invalid_auth"] },
    },
    auth: { in: "query", name: "key", type: "api_key" },
    connecting: { key_from: { url: "https://search.example.com/keys" } },
    id: "review",
    name: "Review",
  };
  return identity
    ? { ...service, identity: { id: "id", name: "email", path: "/me" } }
    : service;
};

const asWorker = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provideService(effect, CurrentInvocation, {
    caller: { function: undefined, invocation: undefined, worker: "review" },
    functionId: "connect::services::register",
    invocationId: "test",
    within: undefined,
  });

const send = (response: import("node:http").ServerResponse, reply: Reply) => {
  response.writeHead(reply.status, {
    "content-type": "application/json",
    ...reply.headers,
  });
  response.end(JSON.stringify(reply.body));
};

/**
 * Links the key, uses it once with success, then once more with `refusal`, the identity endpoint
 * answering `me` from then on. Answers the account before and after, what the caller got, and how
 * often the identity endpoint was asked after the refusal.
 */
const refuse = async (identity: boolean, refusal: Reply, me: Reply) => {
  let answer = OK;
  let asked = 0;
  let identityAnswer: Reply = identityAnswers.healthy;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    assert.equal(url.searchParams.get("key"), KEY);
    if (url.pathname === "/me") {
      asked += 1;
      send(response, identityAnswer);
      return;
    }
    assert.equal(url.pathname, PATH);
    send(response, answer);
  });
  server.listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  const made = makeWorld();
  const { run, close } = open(made);
  onTestFinished(close);
  const exit = await run(
    Effect.gen(function* useKey() {
      yield* registerServiceLive
        .handler(describe(`http://127.0.0.1:${port}`, identity))
        .pipe(asWorker);
      yield* linkNewKeyLive.handler({ key: KEY, service: "review" });
      const use = requestLive.handler({
        method: "GET",
        path: PATH,
        service: "review",
      });
      const account = listAccountsLive
        .handler({})
        .pipe(Effect.map(({ accounts }) => accounts[0]));
      yield* use;
      const before = yield* account;
      const count = made.events.length;
      answer = refusal;
      identityAnswer = me;
      asked = 0;
      const used = yield* Effect.exit(use);
      return {
        after: yield* account,
        asked,
        before,
        changes: made.events.slice(count).map((event) => event.status),
        used,
      };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

for (const [kind, { reply, answered }] of Object.entries(refusals)) {
  for (const [said, me] of Object.entries(identityAnswers)) {
    if (me === identityAnswers.refusing) {
      continue;
    }
    test(`${kind} with an identity endpoint that is ${said} leaves the account as it was`, async () => {
      const { after, asked, before, changes, used } = await refuse(
        true,
        reply,
        me
      );
      assert.equal(before?.status, "connected");
      assert.deepEqual(after, before);
      assert.deepEqual(changes, []);
      assert.equal(asked, 1, "asked once, never in a loop");
      assert.ok(Exit.isSuccess(used), String(used));
      assert.equal(used.value.status, answered, "the original refusal");
    });
  }
}

for (const [kind, { reply }] of Object.entries(refusals)) {
  test(`${kind} the identity endpoint confirms asks for a new key, asking once`, async () => {
    const { after, asked, changes, used } = await refuse(
      true,
      reply,
      identityAnswers.refusing
    );
    assert.equal(after?.status, "needs_sign_in");
    assert.equal(after.reason, "Review refused the key.");
    assert.deepEqual(changes, ["needs_sign_in"]);
    assert.equal(asked, 1, "a refused key is not tried again");
    assert.ok(Exit.isFailure(used));
  });
}

test("without an identity endpoint a declared key refusal asks for a new key", async () => {
  const { after, asked, changes, used } = await refuse(
    false,
    refusals["a declared key refusal"].reply,
    identityAnswers.healthy
  );
  assert.equal(after?.status, "needs_sign_in");
  assert.equal(after.reason, "Review refused the key.");
  assert.deepEqual(changes, ["needs_sign_in"]);
  assert.equal(asked, 0);
  assert.ok(Exit.isFailure(used));
});

test("without an identity endpoint one plain 401 is handed to the caller, and ends nothing", async () => {
  const { after, changes, used } = await refuse(
    false,
    refusals["a plain 401"].reply,
    identityAnswers.healthy
  );
  assert.equal(after?.status, "connected");
  assert.equal(after.proof, "unreachable");
  assert.equal(
    after.last_error,
    "Review answered HTTP 401, refused the sign-in"
  );
  assert.deepEqual(changes, []);
  assert.ok(Exit.isSuccess(used), String(used));
  assert.equal(used.value.status, 401);
});

test("without an identity endpoint a body's generic refusal changes nothing", async () => {
  const { after, before, changes, used } = await refuse(
    false,
    refusals["a refusal read from a body"].reply,
    identityAnswers.healthy
  );
  assert.deepEqual(after, before);
  assert.deepEqual(changes, []);
  assert.ok(Exit.isSuccess(used), String(used));
  assert.equal(used.value.status, 401);
});
