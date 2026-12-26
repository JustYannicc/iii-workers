// A key renewed before it ends (src/key-renewal.ts), against a service that ends the old one the
// moment it gives the new, as GitLab does: only connect's own, once, and never at the account's cost.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";

import { Clock, Duration, Effect, Exit, Schema } from "effect";
import { CurrentInvocation } from "iii-effect";
import { stateSwap } from "iii-effect/state";
import { onTestFinished, test } from "vitest";

import type { Service } from "../src/contracts.ts";
import { Declared } from "../src/declared-entries.ts";
import type { Declarations } from "../src/declared-entries.ts";
import {
  checkAccountsLive,
  listAccountsLive,
  renameAccountLive,
  requestLive,
} from "../src/functions.ts";
import { settleRenewals } from "../src/key-renewal.ts";
import { linkNewKeyLive } from "../src/keys.ts";
import { nameOf, say, sayingOf } from "../src/said.ts";
import { registerServiceLive, whyNot } from "../src/services.ts";
import { readOf } from "./declared-review-world.ts";
import { asAccount, makeWorld, open } from "./harness.ts";
import type { Intercept } from "./harness.ts";

const DAY = 86_400_000;
/** Three in the afternoon, UTC, of the day the tests run: one moment for all of them. */
const NOW = Math.floor(Date.now() / DAY) * DAY + 15 * 3_600_000;
const dayIn = (days: number) =>
  new Date(NOW + days * DAY).toISOString().slice(0, 10);
const portOf = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }));
const Asked = Schema.fromJsonString(
  Schema.Struct({ expires_at: Schema.String })
);

/** What the forge says of a key. */
type Key = Readonly<Record<"created_at" | "expires_at" | "name", string>>;

/** How the forge answers a renewal, beside doing it. */
type Way =
  | "waits"
  | "gives"
  | "drops"
  | "breaks"
  | "refuses"
  | "forgets"
  | "ignores";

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

interface State {
  now: number;
  /** So many requests for the account it still refuses, whatever their key. */
  notYet: number;
  /** Right after the old key ended, before the answer goes. */
  onRenewed?: (() => void) | undefined;
  /** It answers nobody. */
  silent: boolean;
  /** Nor from the moment on it is asked for a renewal. */
  silentAfter: boolean;
  way: Way;
}

/** The clock at the time `state` says, on which the pause between two tries of the store is short. */
const atThree = (
  clock: Clock.Clock,
  state: { readonly now: number }
): Clock.Clock => ({
  currentTimeMillis: Effect.sync(() => state.now),
  currentTimeMillisUnsafe: () => state.now,
  currentTimeNanos: clock.currentTimeNanos,
  currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
  monotonicTimeNanos: clock.monotonicTimeNanos,
  monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
  sleep: (wait) =>
    clock.sleep(Duration.toMillis(wait) === 2000 ? Duration.millis(1) : wait),
});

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
  /** Every request it got. */
  const asked: string[] = [];
  const state: State = {
    notYet: 0,
    now: NOW,
    silent: false,
    silentAfter: false,
    way,
  };
  const server = createServer((request, response) => {
    const answering = async () => {
      let text = "";
      for await (const chunk of request.setEncoding("utf-8")) {
        text += String(chunk);
      }
      asked.push(request.url ?? "");
      if (state.silent) {
        response.destroy();
        return;
      }
      const token = (request.headers.authorization ?? "").slice(7);
      const key = keys.get(token);
      if (key === undefined) {
        reply(response, 401, { message: "401 Unauthorized" });
      } else if (request.url === "/me" && state.notYet > 0) {
        state.notYet -= 1;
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
        if (state.way === "refuses" || state.way === "waits") {
          reply(response, state.way === "waits" ? 429 : 400, {
            message: "no",
          });
          return;
        }
        // As GitLab: no later than a year from its own day, which began up to half a day later.
        const { expires_at } = Schema.decodeSync(Asked)(text);
        const today = Math.floor((state.now - DAY / 2) / DAY) * DAY;
        if (Date.parse(expires_at) > today + 365 * DAY) {
          reply(response, 400, { message: "must be before" });
          return;
        }
        // The old one ends here, whatever becomes of the answer.
        keys.delete(token);
        const next = `k-${renewals.length + 1}`;
        const renewed = {
          created_at: new Date(state.now).toISOString(),
          expires_at,
          name: key.name,
        };
        keys.set(next, renewed);
        state.onRenewed?.();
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
    const exit = await opened.run(
      Clock.clockWith((clock) =>
        effect.pipe(Effect.provideService(Clock.Clock, atThree(clock, state)))
      )
    );
    assert.ok(Exit.isSuccess(exit), String(exit));
    return exit.value;
  };
  const service: Service = {
    ...SERVICE,
    api: {
      base_url: `http://127.0.0.1:${port}`,
      withhold: [{ fields: ["token"], path: "/keys" }],
    },
  };
  const register = async (described: Service) => {
    await run(
      registerServiceLive.handler(described).pipe(
        Effect.provideService(CurrentInvocation, {
          caller: {
            function: undefined,
            invocation: undefined,
            worker: "forge",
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
  const linked = await run(
    linkNewKeyLive
      .handler({ key: "k-1", service: "forge" })
      .pipe(Effect.flatMap(asAccount))
  );
  const [name] = [...made.secrets.keys()];
  assert.ok(name !== undefined);
  return {
    account: linked.account,
    asked,
    check: async (declared?: Declarations) => {
      const checked = checkAccountsLive.handler({ force: true });
      await run(
        declared === undefined
          ? checked
          : checked.pipe(Effect.provideService(Declared, declared))
      );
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
    register,
    renewals,
    rename: async (to: string) => {
      await run(
        renameAccountLive.handler({
          account: linked.account,
          service: "forge",
          to,
        })
      );
    },
    /** Somebody uses the account. */
    request: async () => {
      await run(
        Effect.exit(
          requestLive.handler({ method: "GET", path: "/me", service: "forge" })
        )
      );
    },
    /** Connect runs again, with what it and its store kept. */
    restart: async () => {
      await run(settleRenewals);
    },
    service,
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
  // The service has answered to the new key itself.
  assert.equal(shown.proof, "proved");
  assert.equal(shown.proved_at, new Date(NOW).toISOString());
  await check();
  assert.equal(renewals.length, 1);
  assert.ok(!lines.some((line) => /k-[12]/u.test(line)));
});

test("an account's key is renewed after a rename, under the title it has now", async () => {
  const { account, check, held, listed, rename } = await world();
  await rename("work");
  await check();
  assert.equal(held(), "k-2");
  const shown = await listed();
  assert.equal(shown?.account, account);
  assert.equal(shown.title, "work");
  assert.equal(shown.ends?.soon, false);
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
  assert.match(JSON.stringify(between.last_error), /not known yet/u);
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
  // It may be at it still, so that the key works now says nothing yet.
  const first = await forge.listed();
  assert.match(JSON.stringify(first?.last_error), /not known yet/u);
  await forge.restart();
  const shown = await forge.listed();
  assert.equal(shown?.status, "connected");
  assert.equal(shown.last_error, undefined);
  assert.equal(forge.held(), "k-1");
  await forge.check();
  assert.deepEqual(forge.renewals, ["k-1"]);
  const [record] = forge.made.records("connect.accounts");
  assert.match(JSON.stringify(record), /"key_renewal":\{[^}]*"settled":true/u);
});

test("it is asked only once it is the same day everywhere, so the day asked for is never one too many", async () => {
  const forge = await world();
  forge.state.now = NOW - 15 * 3_600_000 + 60_000;
  await forge.check();
  assert.deepEqual(forge.renewals, [], "just after midnight, UTC");
  forge.state.now = NOW - 3 * 3_600_000;
  await forge.check();
  assert.equal(forge.held(), "k-2");
});

test("only the one that wrote the note asks: another's is never taken for its own", async () => {
  let write: (() => void) | undefined;
  const forge = await world({}, "gives", (asked, proceed) => {
    if (
      asked.functionId === stateSwap.id &&
      JSON.stringify(asked).includes("key_renewal")
    ) {
      write?.();
    }
    return proceed;
  });
  write = () => {
    write = undefined;
    forge.made.changeAccount("forge", forge.account, (stored) => ({
      ...stored,
      key_renewal: { key: "another's", settled: true },
    }));
  };
  await forge.check();
  assert.deepEqual(forge.renewals, []);
});

test("a service that is asked too often is asked again later", async () => {
  const forge = await world({}, "waits");
  await forge.check();
  assert.equal(forge.held(), "k-1");
  forge.state.way = "gives";
  await forge.check();
  assert.equal(forge.keys.size, 1);
  assert.equal(forge.held(), "k-3");
  const shown = await forge.listed();
  assert.equal(shown?.status, "connected");
});

test("a new key the store does not take is kept and written later, and nobody is asked for another", async () => {
  const forge = await world();
  forge.state.onRenewed = () => {
    forge.made.refuseWrites.add(forge.name);
  };
  await forge.check();
  assert.equal(forge.held(), "k-1");
  const between = await forge.listed();
  assert.equal(between?.status, "connected");
  assert.match(JSON.stringify(between.last_error), /not known yet/u);
  assert.ok(!forge.lines.some((line) => /k-[12]/u.test(line)));
  forge.made.refuseWrites.clear();
  await forge.check();
  assert.equal(forge.held(), "k-2");
  const after = await forge.listed();
  assert.equal(after?.status, "connected");
  assert.equal(after.last_error, undefined);
  assert.deepEqual(forge.renewals, ["k-1"]);
});

test("a new key counts as working only once the service has answered to it, at that time", async () => {
  const forge = await world();
  forge.state.silentAfter = true;
  await forge.check();
  assert.equal(forge.held(), "k-2");
  const between = await forge.listed();
  assert.equal(between?.status, "connected");
  assert.equal(between.trouble, "key_replacing");
  forge.state.silent = false;
  forge.state.now = NOW + 3_600_000;
  await forge.restart();
  const after = await forge.listed();
  assert.equal(after?.proof, "proved");
  assert.equal(after.proved_at, new Date(forge.state.now).toISOString());
  assert.equal(after.trouble, undefined);
});

test("a new key the service does not know at once is no lost one, and one it goes on refusing asks for another", async () => {
  const forge = await world();
  forge.state.onRenewed = () => {
    forge.state.notYet = 1;
  };
  await forge.check();
  const first = await forge.listed();
  assert.equal(forge.held(), "k-2");
  assert.equal(first?.status, "connected");
  assert.equal(first.trouble, "key_replacing");
  await forge.check();
  const then = await forge.listed();
  assert.equal(then?.status, "connected");
  assert.equal(then.proof, "proved");
  assert.equal(then.trouble, undefined);

  const never = await world();
  never.state.onRenewed = () => {
    never.state.notYet = 9;
  };
  await never.check();
  await never.check();
  const refused = await never.listed();
  assert.equal(refused?.status, "needs_sign_in");
  assert.equal(refused.trouble, "key_refused");
  // It is there, so nothing says that it was lost.
  assert.equal(never.held(), "k-2");
  assert.doesNotMatch(JSON.stringify(refused.reason), /lost before/u);
  assert.deepEqual([forge.renewals, never.renewals], [["k-1"], ["k-1"]]);
});

test("while the outcome is not known the account says so, whatever a check or a request says meanwhile", async () => {
  const used = await world({}, "ignores");
  await used.check();
  await used.request();
  const works = await used.listed();
  assert.equal(works?.trouble, "key_replacing");
  await used.restart();
  const settled = await used.listed();
  assert.equal(settled?.trouble, undefined);

  const silent = await world();
  silent.state.silentAfter = true;
  await silent.check();
  await silent.check();
  const checked = await silent.listed();
  assert.equal(checked?.status, "connected");
  assert.equal(checked.trouble, "key_replacing");
});

/** A renewal whose new key the store refuses, while the old one is dead. */
const heldInMemory = async () => {
  const forge = await world();
  forge.state.onRenewed = () => {
    forge.made.refuseWrites.add(forge.name);
  };
  await forge.check();
  assert.equal(forge.held(), "k-1");
  assert.deepEqual([...forge.keys.keys()], ["k-2"]);
  return forge;
};

test("a new key held in memory is saved later even when a request with the old one was refused meanwhile", async () => {
  const forge = await heldInMemory();
  await forge.request();
  const refused = await forge.listed();
  assert.equal(refused?.status, "needs_sign_in");
  const told = forge.made.events.length;
  await forge.check();
  forge.made.refuseWrites.clear();
  await forge.check();
  assert.equal(forge.held(), "k-2");
  const after = await forge.listed();
  assert.equal(after?.status, "connected");
  assert.equal(after.reason, undefined);
  assert.ok(
    forge.made.events.slice(told).some(({ status }) => status === "connected"),
    "whoever heard that it stopped hears that it works"
  );
});

test("an account that asks for its person for another cause goes on doing so with its new key", async () => {
  const forge = await heldInMemory();
  forge.made.changeAccount("forge", forge.account, (stored) => ({
    ...stored,
    reason: { args: {}, id: "credentials.removed" },
    status: "needs_sign_in",
  }));
  forge.made.refuseWrites.clear();
  await forge.check();
  assert.equal(forge.held(), "k-2");
  const after = await forge.listed();
  assert.equal(after?.status, "needs_sign_in");
});

test("a key somebody put into the store meanwhile is never written over", async () => {
  const forge = await heldInMemory();
  forge.keys.set("k-mine", {
    created_at: `${dayIn(0)}T09:00:00.000Z`,
    expires_at: dayIn(300),
    name: "mine",
  });
  forge.made.secrets.set(forge.name, "k-mine");
  forge.made.refuseWrites.clear();
  await forge.check();
  await forge.check();
  assert.equal(forge.held(), "k-mine");
  const after = await forge.listed();
  assert.equal(after?.status, "connected");
});

test("a key that would end the same day again is not renewed", async () => {
  // Given for a day and a half: the day after today is all it can be given again.
  const forge = await world({
    created_at: `${dayIn(-1)}T10:00:00.000Z`,
    expires_at: dayIn(1),
  });
  forge.state.now = NOW + 5 * 3_600_000;
  await forge.check();
  assert.deepEqual(forge.renewals, []);
});

test("while a renewal is open the key is sent nowhere the account was not connected at", async () => {
  const forge = await world({}, "drops");
  forge.state.silentAfter = true;
  await forge.check();
  const elsewhere = await world();
  await forge.register({
    ...forge.service,
    api: { ...forge.service.api, base_url: elsewhere.service.api.base_url },
  });
  const before = elsewhere.asked.length;
  await forge.restart();
  assert.equal(elsewhere.asked.length, before);
  const shown = await forge.listed();
  assert.doesNotMatch(JSON.stringify(shown?.reason ?? ""), /lost before/u);
});

test("a store that cannot be read after the renewal is said as not known yet", async () => {
  const forge = await world({}, "drops");
  forge.state.onRenewed = () => {
    forge.made.readsDown = true;
  };
  await forge.check();
  const between = await forge.listed();
  assert.match(JSON.stringify(between?.last_error), /not known yet/u);
  forge.made.readsDown = false;
  await forge.check();
  const after = await forge.listed();
  assert.equal(after?.status, "needs_sign_in");
  assert.match(JSON.stringify(after.reason), /lost before/u);
});

test("what could not follow a renewal is refused at registration", async () => {
  const { service } = await world();
  assert.ok(service.auth.type === "api_key");
  const { auth } = service;
  assert.ok(auth.renews !== undefined);
  assert.equal(whyNot(service), undefined);
  const { ends, ...endless } = auth;
  assert.ok(ends !== undefined);
  for (const [what, bad] of [
    ["another host", { ...auth, renews: { ...auth.renews, path: "//e.com" } }],
    ["up", { ...auth, renews: { ...auth.renews, says: "/../keys" } }],
    ["no end", endless],
    ["its own worker", { ...auth, read_by: "owner" }],
    [
      "a user beside it",
      { ends, in: "basic", renews: auth.renews, type: "api_key" },
    ],
  ] as const) {
    assert.ok(whyNot({ ...service, auth: bad }) !== undefined, what);
  }
});

test("a connect that stopped after the new key was saved takes it for the account's, and renews it next year", async () => {
  let stops = false;
  let stopped = 0;
  // The account's first write once the store has the new key is the one that says so.
  const forge = await world({}, "gives", (asked, proceed) => {
    if (
      stops &&
      asked.functionId === stateSwap.id &&
      JSON.stringify(asked).includes("connect.accounts")
    ) {
      stopped += 1;
      return Effect.die(new Error("stopped"));
    }
    return proceed;
  });
  forge.state.onRenewed = () => {
    stops = true;
  };
  await forge.check();
  assert.ok(stopped > 0);
  assert.equal(forge.held(), "k-2");
  stops = false;
  forge.state.onRenewed = undefined;
  await forge.restart();
  await forge.check();
  const shown = await forge.listed();
  assert.equal(shown?.status, "connected");
  assert.equal(shown.ends?.at, `${dayIn(365)}T00:00:00.000Z`);
  forge.state.now = NOW + 345 * DAY;
  await forge.check();
  assert.equal(forge.held(), "k-3");
});

test("an account that a request with the old key marked meanwhile works again", async () => {
  const forge = await world();
  forge.state.onRenewed = () => {
    forge.made.changeAccount("forge", forge.account, (stored) => ({
      ...stored,
      reason: sayingOf(
        say("credentials.key-refused", { service: nameOf({ id: "forge" }) })
      ),
      status: "needs_sign_in",
    }));
  };
  await forge.check();
  const shown = await forge.listed();
  assert.equal(shown?.status, "connected");
  assert.equal(shown.reason, undefined);
});

test("a key whose copy waits for its person's Allow is left alone: a new one would take the copy back", async () => {
  const forge = await world();
  const allow = { reader: "forge", secret: "FORGE_KEY" };
  await forge.check(
    readOf({
      deliver_on_allow: allow,
      description: forge.service,
      owner: "forge",
    })
  );
  assert.deepEqual(forge.renewals, []);
  await forge.check();
  assert.equal(forge.held(), "k-2");
});

test("two checks at once ask once", async () => {
  const forge = await world();
  await Promise.all([forge.check(), forge.check(), forge.restart()]);
  assert.deepEqual(forge.renewals, ["k-1"]);
  assert.equal(forge.held(), "k-2");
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
    JSON.stringify(asked).includes("key_renewal")
      ? Effect.die(new Error("state away"))
      : proceed
  );
  await state.check();
  assert.deepEqual(state.renewals, []);
  away = false;
  await state.check();
  assert.equal(state.held(), "k-2");
});
