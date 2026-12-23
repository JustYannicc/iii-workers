// A key renewed before it ends (src/key-renewal.ts), against a service that ends the old one the
// moment it gives the new, as GitLab does: only connect's own, once, and never at the account's cost.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";

import { Effect, Exit, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { checkAccountsLive, listAccountsLive } from "../src/functions.ts";
import { settleRenewals } from "../src/key-renewal.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { registerServiceLive } from "../src/services.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import type { Intercept } from "./harness.ts";

const DAY = 86_400_000;
const dayIn = (days: number) =>
  new Date(Date.now() + days * DAY).toISOString().slice(0, 10);
const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));
const Asked = Schema.fromJsonString(
  Schema.Struct({ expires_at: Schema.String })
);

/** What the forge says of a key. */
type Key = Readonly<Record<"created_at" | "expires_at" | "name", string>>;

/** How the forge answers a renewal, beside doing it. */
type Way = "gives" | "drops" | "breaks" | "refuses" | "forgets" | "ignores";

const SERVICE: Omit<Service, "api"> = {
  auth: {
    ends: { field: "expires_at", path: "/keys/self" },
    in: "header",
    name: "Authorization",
    prefix: "Bearer ",
    renews: {
      began: "created_at",
      ends: "expires_at",
      name: "iii",
      path: "/keys/self/rotate",
      says: "/keys/self",
    },
    type: "api_key",
  },
  id: "forge",
  identity: { id: "id", name: "login", path: "/me" },
  name: "Forge",
};

const reply = (
  response: ServerResponse,
  status: number,
  body: Readonly<Record<string, string | number>>
) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

const world = async (
  first: Partial<Key> = {},
  way: Way = "gives",
  intercept?: Intercept
) => {
  const keys = new Map<string, Key>([
    [
      "k-1",
      {
        created_at: `${dayIn(-345)}T09:00:00.000Z`,
        expires_at: dayIn(20),
        name: "iii",
        ...first,
      },
    ],
  ]);
  const renewals: string[] = [];
  const state = { silent: false, silentAfter: false, way };
  const server = createServer((request, response) => {
    const answering = async () => {
      let text = "";
      for await (const chunk of request.setEncoding("utf-8")) {
        text += String(chunk);
      }
      if (state.silent) {
        response.destroy();
        return;
      }
      const token = (request.headers.authorization ?? "").slice(7);
      const key = keys.get(token);
      if (key === undefined) {
        reply(response, 401, { message: "401 Unauthorized" });
      } else if (request.url === "/me") {
        reply(response, 200, { id: 7, login: "ada" });
      } else if (request.url === "/keys/self") {
        reply(response, 200, key);
      } else {
        renewals.push(token);
        state.silent = state.silentAfter;
        if (state.way === "ignores") {
          response.destroy();
          return;
        }
        if (state.way === "refuses") {
          reply(response, 400, { message: "no" });
          return;
        }
        // The old one ends here, whatever becomes of the answer.
        keys.delete(token);
        const next = `k-${renewals.length + 1}`;
        const { expires_at } = Schema.decodeSync(Asked)(text);
        const renewed = {
          created_at: new Date().toISOString(),
          expires_at,
          name: key.name,
        };
        keys.set(next, renewed);
        if (state.way === "drops") {
          response.destroy();
        } else if (state.way === "breaks") {
          reply(response, 502, { token: next });
        } else {
          reply(
            response,
            200,
            state.way === "forgets" ? renewed : { ...renewed, token: next }
          );
        }
      }
    };
    answering().catch(() => {
      response.destroy();
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  const { port } = portOf(server.address());
  const lines: string[] = [];
  const made = makeWorld(
    {
      onEvent: (event) => {
        lines.push(JSON.stringify(event));
      },
      onLog: (_level, message) => {
        lines.push(message);
      },
    },
    intercept
  );
  const opened = open(made);
  onTestFinished(opened.close);
  type Env =
    Parameters<typeof opened.run>[0] extends Effect.Effect<
      unknown,
      unknown,
      infer R
    >
      ? R
      : never;
  const run = async <A, E>(effect: Effect.Effect<A, E, Env>) => {
    const exit = await opened.run(effect);
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  await run(
    registerServiceLive
      .handler({
        ...SERVICE,
        api: {
          base_url: `http://127.0.0.1:${port}`,
          withhold: [{ fields: ["token"], path: "/keys" }],
        },
      })
      .pipe(
        Effect.provideService(CurrentInvocation, {
          caller: {
            function: undefined,
            invocation: undefined,
            worker: "forge",
          },
          functionId: "connect::services::register",
          invocationId: "test",
          within: undefined,
        })
      )
  );
  const linked = await run(
    linkNewKeyLive
      .handler({ key: "k-1", service: "forge" })
      .pipe(Effect.flatMap(asAccount))
  );
  const [name] = [...made.secrets.keys()];
  assert.ok(name !== undefined);
  return {
    account: linked.account,
    check: async () => {
      await run(checkAccountsLive.handler({ force: true }));
    },
    /** The key in the store. */
    held: () => made.secrets.get(name),
    keys,
    lines,
    listed: async () => {
      const { accounts } = await run(listAccountsLive.handler({}));
      return accounts[0];
    },
    made,
    name,
    renewals,
    /** Connect runs again, with what it and its store kept. */
    restart: async () => {
      await run(settleRenewals);
    },
    state,
  };
};

test("a key in its last month is renewed for as long again, and works on without its person", async () => {
  const { check, held, keys, lines, listed, renewals } = await world();
  await check();
  assert.deepEqual(renewals, ["k-1"]);
  assert.equal(held(), "k-2");
  assert.deepEqual([...keys.keys()], ["k-2"]);
  const shown = await listed();
  assert.equal(shown?.status, "connected");
  assert.equal(shown?.ends?.soon, false);
  assert.equal(shown?.ends?.at, `${dayIn(365)}T00:00:00.000Z`);
  await check();
  assert.equal(renewals.length, 1);
  assert.ok(!lines.some((line) => /k-[12]/u.test(line)));
});

test("a key with time left, one made for something else and one others read are left alone", async () => {
  const later = await world({ expires_at: dayIn(31) });
  await later.check();
  assert.deepEqual(later.renewals, []);
  // Given for a month only: its last third is still to come.
  const short = await world({
    created_at: `${dayIn(-15)}T09:00:00.000Z`,
    expires_at: dayIn(15),
  });
  await short.check();
  assert.deepEqual(short.renewals, []);
  const other = await world({ name: "backup script" });
  await other.check();
  assert.deepEqual(other.renewals, []);
  const shared = await world();
  shared.made.readersOf.set(shared.name, ["reports"]);
  await shared.check();
  assert.deepEqual(shared.renewals, []);
});

test("a refusal leaves the key as it was, is asked once, and its person is told of the end", async () => {
  const { check, held, listed, renewals } = await world(
    { expires_at: dayIn(10) },
    "refuses"
  );
  await check();
  await check();
  assert.deepEqual(renewals, ["k-1"]);
  assert.equal(held(), "k-1");
  const shown = await listed();
  assert.equal(shown?.status, "connected");
  assert.equal(shown?.ends?.at, `${dayIn(10)}T00:00:00.000Z`);
});

test("an answer that is lost is never asked for again, and the account says at once that it needs a key", async () => {
  for (const way of ["drops", "breaks", "forgets"] as const) {
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const { check, listed, renewals } = await world({}, way);
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await check();
    // eslint-disable-next-line no-await-in-loop -- one after the other
    const shown = await listed();
    assert.equal(shown?.status, "needs_sign_in", way);
    assert.match(JSON.stringify(shown.reason), /lost before it could/u);
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await check();
    assert.deepEqual(renewals, ["k-1"], way);
  }
});

/** A key ended by the service whose answer never arrived, and what connect does `next`. */
const lostUntil = async (next: "check" | "restart") => {
  // Neither its answer nor any later one arrives until then: what a connect that was stopped
  // there leaves behind.
  const forge = await world({}, "drops");
  forge.state.silentAfter = true;
  await forge.check();
  const between = await forge.listed();
  assert.equal(between?.status, "connected", "nobody can say yet");
  assert.match(JSON.stringify(between.last_error), /did not answer/u);
  forge.state.silent = false;
  await forge[next]();
  const after = await forge.listed();
  assert.equal(after?.status, "needs_sign_in");
  assert.match(JSON.stringify(after.reason), /lost before it could be saved/u);
  assert.deepEqual(forge.renewals, ["k-1"]);
};

test("a new key lost before it was saved is said as soon as connect runs again, with what to do", async () => {
  await lostUntil("restart");
});

test("and at the next check too, before that would only say that the key is refused", async () => {
  await lostUntil("check");
});

test("a renewal cut short before the service heard of it leaves the key at work, and is not tried again", async () => {
  const forge = await world({}, "ignores");
  await forge.check();
  await forge.restart();
  const shown = await forge.listed();
  assert.equal(shown?.status, "connected");
  assert.equal(shown.last_error, undefined);
  assert.equal(forge.held(), "k-1");
  await forge.check();
  assert.deepEqual(forge.renewals, ["k-1"]);
  const [record] = forge.made.records("connect.accounts");
  assert.ok(!JSON.stringify(record).includes("key_renewing"));
});

test("a store that does not write now, or a note that cannot be made, asks for nothing", async () => {
  const store = await world();
  store.made.refuseWrites.add(store.name);
  await store.check();
  assert.deepEqual(store.renewals, []);
  store.made.refuseWrites.clear();
  await store.check();
  assert.equal(store.held(), "k-2");
  let away = true;
  const state = await world({}, "gives", (asked, proceed) =>
    away &&
    asked.functionId === stateSwap.id &&
    JSON.stringify(asked).includes("key_renewal_tried")
      ? Effect.die(new Error("state away"))
      : proceed
  );
  await state.check();
  assert.deepEqual(state.renewals, []);
  away = false;
  await state.check();
  assert.equal(state.held(), "k-2");
});
