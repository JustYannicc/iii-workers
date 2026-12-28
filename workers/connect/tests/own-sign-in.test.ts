// A website sign-in brought from the person's own browser, as connect's page starts it: the cookies
// reach web-sessions and nothing else, and the account is connected only after the person's yes.
import assert from "node:assert/strict";

import { Effect, Exit } from "effect";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import {
  functionsList,
  webAccountsList,
  webBringSignIn,
  webConfirmBrought,
  webDropBrought,
  webForget,
  workersList,
} from "../src/callees.ts";
import type { WebState } from "../src/callees.ts";
import type { Service } from "../src/contracts.ts";
import { listAccountsLive } from "../src/functions.ts";
import {
  ownSignInLive,
  ownSignInNoLive,
  ownSignInYesLive,
} from "../src/own-sign-in.ts";
import { PinnedOwners } from "../src/service-owners.ts";
import { webSessionLive } from "../src/web-session-custody.ts";
import { makeWorld, open } from "./harness.ts";

const network: Service = {
  api: { base_url: "https://network.example.com" },
  auth: { site: "network", type: "web_session" },
  id: "network",
  name: "Network",
};
/** The app a website can belong to. */
const app: Service = {
  api: { base_url: "https://api.example.com" },
  auth: { in: "header", name: "x-api-key", type: "api_key" },
  id: "network-app",
  name: "Network app",
};
/** Made up, and searched for in everything connect keeps and says. */
const VALUE = "marked-session-value";
const cookies = [
  { domain: "network.example.com", host_only: true, name: "sid", value: VALUE },
];

type Brought = typeof webBringSignIn.output.Type;
const ASKS: Brought = {
  before: "new",
  expires_at: "2026-01-01T00:10:00.000Z",
  name: "Ada",
  outcome: "ask",
  sign_in_id: "try-1",
};

const connectedAs = (account: string): WebState => ({
  account,
  checked_at: "2026-01-01T00:01:00.000Z",
  site: "network",
  state: "connected",
});

const asCaller =
  (worker: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller: { function: undefined, invocation: undefined, worker },
      functionId: "connect::accounts::own-sign-in",
      invocationId: "test",
      observer: undefined,
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** web-sessions asks where a session is kept before its first save, as it does for every sign-in. */
const placed = (account: string) =>
  webSessionLive
    .handler({ account, site: "network" })
    .pipe(asCaller("web-sessions"), Effect.orDie);

const INTERNAL = new Set<string>([
  webBringSignIn.id,
  webConfirmBrought.id,
  webDropBrought.id,
]);

/** web-sessions as connect knows it, which answers a brought sign-in with `answer`. */
const keeper = (answer: Brought | "nothing", serves = true) => {
  const seen: (typeof webBringSignIn.input.Type)[] = [];
  const yes: string[] = [];
  const no: string[] = [];
  /** Whether web-sessions connects the account and its answer is lost. */
  const lost = { yes: false };
  /** By account: a second one leaves the first as it is. */
  const states = new Map<string, WebState>();
  const served = [webAccountsList.id, webForget.id];
  if (serves) {
    served.push(webBringSignIn.id, webConfirmBrought.id, webDropBrought.id);
  }
  const layer = serve(
    // As the engine does, it leaves internal functions out unless asked for them.
    implement(functionsList, ({ include_internal: all }) =>
      Effect.succeed({
        functions: served.flatMap((id) =>
          all === true || !INTERNAL.has(id)
            ? [{ function_id: id, worker_name: "web-sessions" }]
            : []
        ),
      })
    ),
    implement(workersList, () =>
      Effect.succeed({
        workers: [{ name: "web-sessions", status: "connected" }],
      })
    ),
    implement(webAccountsList, () =>
      Effect.sync(() => ({
        accounts: [...states.values()],
      }))
    ),
    implement(webForget, () => Effect.succeed({ forgotten: true })),
    implement(webBringSignIn, (input) =>
      Effect.suspend(() => {
        seen.push(input);
        return answer === "nothing"
          ? Effect.die(new Error("no answer"))
          : Effect.succeed(answer);
      })
    ),
    implement(webConfirmBrought, ({ account, sign_in: id }) =>
      Effect.suspend(() => {
        yes.push(`${account}/${id}`);
        const connected = id === "try-1";
        const saved = connected ? placed(account) : Effect.void;
        return saved.pipe(
          Effect.andThen(
            Effect.suspend(() => {
              if (connected) {
                states.set(account, connectedAs(account));
              }
              return lost.yes
                ? Effect.die(new Error("no answer"))
                : Effect.succeed({ connected });
            })
          )
        );
      })
    ),
    implement(webDropBrought, ({ sign_in: id }) =>
      Effect.sync(() => {
        no.push(id);
        return { dropped: true };
      })
    )
  );
  return { layer, lost, no, seen, yes };
};

const accounts = listAccountsLive.handler({}).pipe(
  asCaller("browser:tab"),
  Effect.map(({ accounts: listed }) => listed)
);
const bring = ownSignInLive.handler({
  secret_cookies: cookies,
  service: "network",
});
const answerTo = (signIn: string, account = "main") => ({
  account,
  service: "network",
  sign_in: signIn,
});
/** An account that is there already, and the default. */
const oneIsThere = ownSignInYesLive.handler(answerTo("try-1"));

type Env = Effect.Services<Parameters<ReturnType<typeof open>["run"]>[0]>;

const beside = async <A, E>(
  { layer }: ReturnType<typeof keeper>,
  effect: Effect.Effect<A, E, Env>
) => {
  const world = makeWorld();
  const { close, run } = open(world);
  const exit = await run(
    services
      .set(network.id, network)
      .pipe(Effect.andThen(effect), Effect.provide(layer))
  );
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  return { value: exit.value, world };
};

test("the person is asked whose account it is, and it is not connected before their yes", async () => {
  const web = keeper(ASKS);
  const { value, world } = await beside(
    web,
    Effect.gen(function* brought() {
      const asked = yield* bring;
      assert.deepEqual(yield* accounts, [], "no account before the yes");
      const answer = yield* ownSignInYesLive.handler(answerTo("try-1"));
      return { answer, asked, listed: yield* accounts };
    })
  );
  const { answer, asked, listed } = value;
  assert.deepEqual(asked, {
    account: "main",
    before: "new",
    expires_at: "2026-01-01T00:10:00.000Z",
    name: "Ada",
    outcome: "ask",
    sign_in: "try-1",
  });
  assert.deepEqual(
    listed.map(({ account, status }) => ({ account, status })),
    [{ account: "main", status: "connected" }]
  );
  assert.deepEqual(answer, { connected: true });
  assert.deepEqual(web.yes, ["main/try-1"]);
  assert.deepEqual(web.seen[0]?.secret_cookies, cookies);
  const kept = JSON.stringify([value, [...world.secrets], world.events]);
  assert.ok(!kept.includes(VALUE), "no cookie stays with connect");
});

test("a second account brought in never lands on the one that is there", async () => {
  const web = keeper(ASKS);
  const { value } = await beside(
    web,
    Effect.gen(function* second() {
      yield* oneIsThere;
      const [first] = yield* accounts;
      const unnamed = yield* Effect.flip(bring);
      assert.equal(unnamed._tag, "SignInFailed");
      assert.deepEqual(web.seen, [], "nothing goes to web-sessions");
      const asked = yield* ownSignInLive.handler({
        account: "work",
        secret_cookies: cookies,
        service: "network",
      });
      yield* ownSignInYesLive.handler({
        ...answerTo("try-1", "work"),
        named: true,
      });
      return { after: yield* accounts, asked, first };
    })
  );
  const { after, asked, first } = value;
  assert.ok(asked.outcome === "ask");
  assert.equal(asked.account, "work");
  assert.deepEqual(web.yes, ["main/try-1", "work/try-1"]);
  assert.deepEqual(
    after.find(({ account }) => account === "main"),
    first,
    "the first one is as it was"
  );
  assert.equal(
    after.find(({ account }) => account === "work")?.status,
    "connected"
  );
});

test("a website that belongs to an app says that its account is missing before the site is asked", async () => {
  const web = keeper(ASKS);
  const { value } = await beside(
    web,
    Effect.gen(function* unlinked() {
      yield* services.set(app.id, app);
      yield* services.set(network.id, {
        ...network,
        connecting: { part_of: app.id },
      });
      return yield* Effect.flip(bring).pipe(
        Effect.provideService(PinnedOwners, {
          [app.id]: "network",
          [network.id]: "network",
        })
      );
    })
  );
  assert.ok(value._tag === "SignInFailed");
  assert.equal(value.kind, "site");
  assert.deepEqual(web.seen, []);
});

test("a no is told to web-sessions, and one that waits no more connects nothing", async () => {
  const web = keeper(ASKS);
  await beside(
    web,
    Effect.gen(function* refused() {
      yield* bring;
      assert.deepEqual(yield* ownSignInNoLive.handler(answerTo("try-1")), {
        dropped: true,
      });
      assert.deepEqual(yield* ownSignInYesLive.handler(answerTo("gone")), {
        connected: false,
      });
      assert.deepEqual(yield* accounts, []);
    })
  );
  assert.deepEqual(web.no, ["try-1"]);
});

test("a yes whose answer is lost is a failure, never said to have connected nothing", async () => {
  const web = keeper(ASKS);
  web.lost.yes = true;
  const { value } = await beside(
    web,
    Effect.flip(ownSignInYesLive.handler(answerTo("try-1")))
  );
  assert.equal(value._tag, "SignInFailed");
});

for (const [why, said] of [
  ["no_cookies", "no_cookies"],
  ["signed_out", "signed_out"],
  ["captcha", "asks_more"],
  ["something new", "not_checked"],
] as const) {
  test(`a sign-in web-sessions refuses with ${why} is ${said}, and leaves no account behind`, async () => {
    const { value } = await beside(
      keeper({ outcome: "refused", why }),
      Effect.gen(function* refused() {
        return { answer: yield* bring, left: yield* accounts };
      })
    );
    assert.deepEqual(value.answer, { outcome: "refused", why: said });
    assert.deepEqual(value.left, []);
  });
}

for (const [what, answer, serves] of [
  ["does not answer", "nothing", true],
  ["cannot do it yet", ASKS, false],
] as const) {
  test(`a web-sessions that ${what} is a failure in connect's words`, async () => {
    const { value } = await beside(
      keeper(answer, serves),
      Effect.gen(function* fails() {
        return { failure: yield* Effect.flip(bring), left: yield* accounts };
      })
    );
    assert.equal(value.failure._tag, "SignInFailed");
    assert.ok(!JSON.stringify(value.failure).includes(VALUE));
    assert.deepEqual(value.left, []);
  });
}
