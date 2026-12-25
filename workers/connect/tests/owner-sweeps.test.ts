// A service only its own worker reads (auth.read_by: owner) on the doors any worker can reach that
// check many accounts at once or try a key again: a forced connect::accounts::check-all sends with
// its key only when its owner forced it, and checks it when due as before; a change in the store
// never sends with it; and connect::services::remove forgets its description only for connect's
// page or its owner. The owner is the exact name the engine knows, or the operator's pin.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { CurrentInvocation } from "iii-effect";
import type { Invocation } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import { recover, recoverKeys } from "../src/check.ts";
import type { Service } from "../src/contracts.ts";
import { checkAccountsLive, requestLive } from "../src/functions.ts";
import { link } from "../src/keys.ts";
import {
  claim,
  PinnedOwners,
  removeServiceLive,
} from "../src/service-owners.ts";
import { tokenName } from "../src/token-store.ts";
import { makeWorld, open } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const base = provider.service.api.base_url;

const KEY = "hk-the-owners-key-0123456789";
const NEW_KEY = "hk-the-owners-new-key-98765";
for (const key of [KEY, NEW_KEY]) {
  provider.keys.set(key, { email: "home@example.com", id: "u-home" });
}

/** A key service only its own worker reads, at the stand-in, whose worker is named like it. */
const home: Service = {
  api: { base_url: base },
  auth: { in: "header", name: "x-api-key", read_by: "owner", type: "api_key" },
  id: "home",
  identity: { id: "id", name: "email", path: "/api/me" },
  name: "Home",
};

/** The same service without read_by: any caller, as before. */
const shared: Service = {
  ...home,
  auth: { in: "header", name: "x-api-key", type: "api_key" },
};

const worker = (name: string | undefined): Invocation["caller"] => ({
  function: undefined,
  invocation: undefined,
  worker: name,
});

const as =
  (caller: Invocation["caller"]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, CurrentInvocation, {
      caller,
      functionId: "test",
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    });

/** A world with `service` described, owned by the worker home, and its key linked as main. */
const world = async (service: Service) => {
  const made = makeWorld({ owner_reads: ["home"] });
  made.secrets.set("HOME_MAIN_KEY", KEY);
  const opened = open(made);
  onTestFinished(opened.close);
  const ready = await opened.run(
    Effect.gen(function* describe() {
      yield* services.set(service.id, service);
      yield* claim(service.id).pipe(as(worker("home")));
      // A key already in the store is linked for a key only its owner reads by its owner alone.
      yield* link({
        secret: "secret://HOME_MAIN_KEY",
        service: service.id,
      }).pipe(as(worker("home")));
    })
  );
  assert.ok(Exit.isSuccess(ready), String(ready));
  return { made, run: opened.run };
};

/** The tag a call failed with, or "ok". */
const outcome = <A, E extends { readonly _tag: string }, R>(
  effect: Effect.Effect<A, E, R>
) =>
  Effect.match(effect, {
    onFailure: (failed) => failed._tag,
    onSuccess: () => "ok",
  });

/** A check-all by `caller`: whether home's account was checked, and how many requests went. */
const checkAllBy = async (
  service: Service,
  caller: Invocation["caller"],
  input: { readonly force?: boolean },
  checkedHoursAgo?: number
) => {
  const { made, run } = await world(service);
  if (checkedHoursAgo !== undefined) {
    made.changeAccount("home", "main", (stored) => ({
      ...stored,
      checked_at: new Date(
        Date.now() - checkedHoursAgo * 3_600_000
      ).toISOString(),
    }));
  }
  const before = provider.apiCalls.length;
  const exit = await run(checkAccountsLive.handler(input).pipe(as(caller)));
  assert.ok(Exit.isSuccess(exit), String(exit));
  return {
    checked: exit.value.checked.includes("home:main"),
    sent: provider.apiCalls.length - before,
  };
};

/** What one check-all did to home's account. */
interface Swept {
  readonly checked: boolean;
  readonly sent: number;
}

test("a forced check-all sends with a key only its owner reads when its owner forced it, and for no other caller", async () => {
  const { made, run } = await world(home);
  // The owner last: each caller forces a check of an account checked a moment ago.
  const forcing = {
    blank: worker(""),
    "no caller": undefined,
    other: worker("gateway"),
    owner: worker("home"),
  } satisfies Record<string, Invocation["caller"]>;
  const exit = await run(
    Effect.gen(function* forced() {
      const seen: Record<string, Swept> = {};
      for (const [name, caller] of Object.entries(forcing)) {
        made.changeAccount("home", "main", (stored) => ({
          ...stored,
          checked_at: new Date().toISOString(),
        }));
        const before = provider.apiCalls.length;
        const swept = yield* checkAccountsLive
          .handler({ force: true })
          .pipe(as(caller));
        seen[name] = {
          checked: swept.checked.includes("home:main"),
          sent: provider.apiCalls.length - before,
        };
      }
      return seen;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    blank: { checked: false, sent: 0 },
    "no caller": { checked: false, sent: 0 },
    other: { checked: false, sent: 0 },
    owner: { checked: true, sent: 1 },
  });
});

test("another worker's forced check-all still checks a service without read_by", async () => {
  assert.deepEqual(
    await checkAllBy(shared, worker("gateway"), { force: true }),
    { checked: true, sent: 1 }
  );
});

test("a key only its owner reads is still checked when it is due, on connect's schedule", async () => {
  // The cron names no force; whoever the engine names as its caller, a due account is checked.
  assert.deepEqual(await checkAllBy(home, undefined, {}, 48), {
    checked: true,
    sent: 1,
  });
  assert.deepEqual(
    await checkAllBy(home, worker("gateway"), { force: true }, 48),
    { checked: true, sent: 1 }
  );
});

/**
 * Something new in the store for home's account, which waits for a person, then the store's
 * notice: a new key under the key's name, or a sign-in written under the account's sign-in name.
 */
const noticed = async (service: Service, what: "key" | "sign-in") => {
  const { made, run } = await world(service);
  made.changeAccount("home", "main", (stored) => ({
    ...stored,
    status: "needs_sign_in",
  }));
  const signIn = tokenName("home", "main");
  if (what === "key") {
    made.secrets.set("HOME_MAIN_KEY", NEW_KEY);
  } else {
    made.secrets.set(
      signIn,
      JSON.stringify({ access_token: "written", client_id: "any" })
    );
  }
  const before = provider.apiCalls.length;
  const exit = await run(
    Effect.gen(function* notice() {
      yield* what === "key"
        ? recoverKeys("HOME_MAIN_KEY")
        : recover(signIn, Effect.void);
      return yield* findAccount("home", "main");
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return {
    sent: provider.apiCalls.length - before,
    status: exit.value.status,
  };
};

test("a change in the store, which any worker can announce, never sends with a key only its owner reads", async () => {
  assert.deepEqual(
    {
      key: await noticed(home, "key"),
      signIn: await noticed(home, "sign-in"),
    },
    {
      key: { sent: 0, status: "needs_sign_in" },
      signIn: { sent: 0, status: "needs_sign_in" },
    }
  );
});

test("a change in the store still tries an account of a service without read_by", async () => {
  assert.deepEqual(
    {
      key: await noticed(shared, "key"),
      signIn: await noticed(shared, "sign-in"),
    },
    {
      key: { sent: 1, status: "connected" },
      signIn: { sent: 1, status: "connected" },
    }
  );
});

/** Who asks to forget home's description: connect's page, its owner, and the rest. */
const REMOVERS = {
  blank: worker(""),
  connect: worker("connect"),
  "no caller": undefined,
  "no worker name": worker(undefined),
  other: worker("gateway"),
  owner: worker("home"),
  page: worker("browser:5f0c"),
} satisfies Record<string, Invocation["caller"]>;

/** What one caller's removal did: its outcome, whether the description stayed, what the owner reads. */
interface Removal {
  readonly kept: boolean;
  readonly ownerReads: string | null;
  readonly removed: string;
}

/** `caller` asks to forget home's description, in a world of its own. */
const removalBy = async (caller: Invocation["caller"]): Promise<Removal> => {
  const { run } = await world(home);
  const exit = await run(
    Effect.gen(function* removal() {
      const removed = yield* outcome(
        removeServiceLive.handler({ service: "home" }).pipe(as(caller))
      );
      const kept = Option.isSome(yield* services.get("home"));
      const token = yield* authGetTokenLive
        .handler({ provider: "home" })
        .pipe(as(worker("home")));
      return { kept, ownerReads: token?.type ?? null, removed };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

test("connect::services::remove forgets a description for connect's page and its owner, and for no one else", async () => {
  const seen = Object.fromEntries(
    await Promise.all(
      Object.entries(REMOVERS).map(
        async ([name, caller]) => [name, await removalBy(caller)] as const
      )
    )
  );
  const refused = { kept: true, ownerReads: "api_key", removed: "NotOwner" };
  const removed = { kept: false, ownerReads: null, removed: "ok" };
  assert.deepEqual(seen, {
    blank: refused,
    connect: removed,
    "no caller": refused,
    "no worker name": refused,
    other: refused,
    owner: removed,
    page: removed,
  });
});

test("a name only like the owner's is not the owner's", async () => {
  const { run } = await world(home);
  const exit = await run(
    Effect.gen(function* lookAlikes() {
      const seen: Record<string, string> = {};
      for (const name of ["home-x", "homes", "Home", " home", "home ", "hom"]) {
        seen[name] = yield* outcome(
          requestLive
            .handler({ method: "GET", path: "/api/me", service: "home" })
            .pipe(as(worker(name)))
        );
      }
      return seen;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const [name, seen] of Object.entries(exit.value)) {
    assert.equal(seen, "NotOwner", name);
  }
});

test("a pinned owner is the owner, and the worker named like the id is not", async () => {
  const made = makeWorld({ owner_reads: ["home"] });
  made.secrets.set("HOME_MAIN_KEY", KEY);
  const opened = open(made);
  onTestFinished(opened.close);
  const exit = await opened.run(
    Effect.gen(function* pinned() {
      yield* services.set(home.id, home);
      yield* link({ secret: "secret://HOME_MAIN_KEY", service: home.id }).pipe(
        as(worker("home-2"))
      );
      const seen: Record<string, string> = {};
      for (const name of ["home", "home-2"]) {
        seen[name] = yield* outcome(
          requestLive
            .handler({ method: "GET", path: "/api/me", service: "home" })
            .pipe(as(worker(name)))
        );
      }
      return seen;
    }).pipe(Effect.provideService(PinnedOwners, { home: "home-2" }))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { home: "NotOwner", "home-2": "ok" });
});
