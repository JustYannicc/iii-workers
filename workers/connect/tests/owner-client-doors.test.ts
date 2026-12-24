// A client of its own (client_credentials) whose tokens only its service's own worker gets
// (auth.read_by: owner) is used on every door of connect's for that worker alone, as a key only
// its owner reads is: connect::request (a download included), connect::request-secret and
// connect::accounts::check refuse every other caller before any account is read; a forced
// check-all checks it only when its owner forced it, and a due one on connect's schedule; a change
// in the store never asks for a token with it; a client already in the store is linked for its
// owner alone, while a pasted one is sent as typed; it is delivered to no other worker; and no
// worker reports on it, since connect checks it itself. A client without read_by is used as before.
import assert from "node:assert/strict";

import { Effect, Exit, Option } from "effect";
import { implement, serve } from "iii-effect";
import { test } from "vitest";

import { findAccount, services } from "../src/accounts.ts";
import { authGetTokenLive } from "../src/auth-token.ts";
import { configurationGet, configurationList } from "../src/callees.ts";
import { CallingWorker } from "../src/calling-worker.ts";
import { recoverKeys } from "../src/check.ts";
import { confirmDelivery, deliverAll } from "../src/deliver.ts";
import {
  checkAccountLive,
  checkAccountsLive,
  requestLive,
  requestSecretLive,
} from "../src/functions.ts";
import { savedKeyName } from "../src/key-bindings.ts";
import { link, linkKeyLive, linkNewKeyLive } from "../src/keys.ts";
import { reportAccountLive } from "../src/report.ts";
import { linkPageLive } from "../src/routes.ts";
import { POSTED } from "./harness.ts";
import {
  as,
  byCaller,
  callers,
  CLIENT_ID,
  CLIENT_SECRET,
  fleet,
  KEPT,
  onlyOwner,
  outcome,
  provider,
  SECRET_PATH,
  sharedFleet,
  worker,
  world,
} from "./owner-client.ts";

/** Another client of the service, for another person, which the page's form takes pasted. */
const PASTED_CLIENT = "fleet-pasted-client-0123";
const PASTED_SECRET = "fleet-pasted-secret-3210";
provider.clients.set(PASTED_CLIENT, {
  person: { email: "pasted@example.com", id: "u-pasted" },
  secret: PASTED_SECRET,
});

const ONLY_OWNER = onlyOwner("NotOwner");
const ANYONE = onlyOwner("ok");

const plain = () =>
  requestLive.handler({ method: "GET", path: "/api/me", service: "fleet" });

const download = () =>
  requestLive.handler({
    answer: "base64",
    method: "GET",
    path: "/api/me",
    service: "fleet",
  });

const check = () => checkAccountLive.handler({ service: "fleet" });

/** How many requests reached the service, and how many tokens its endpoint gave, while `effect` ran. */
const counted = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* counting() {
    const sent = provider.apiCalls.length;
    const minted = provider.machineTokens;
    const done = yield* effect;
    return {
      done,
      minted: provider.machineTokens - minted,
      sent: provider.apiCalls.length - sent,
    };
  });

test("connect::request, a download and connect::accounts::check go for a client only its owner uses when its owner asks, and for no one else", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.all({
      check: counted(byCaller(check)),
      download: counted(byCaller(download)),
      plain: counted(byCaller(plain)),
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  for (const [door, seen] of Object.entries(exit.value)) {
    assert.deepEqual(seen.done, ONLY_OWNER, door);
    // Only the owner's call reached the service.
    assert.equal(seen.sent, 1, door);
  }
});

test("connect::request-secret answers a client only its owner uses for its owner alone", async () => {
  const { run } = await world();
  const exit = await run(
    byCaller(() =>
      requestSecretLive.handler({
        method: "GET",
        path: SECRET_PATH,
        service: "fleet",
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, ONLY_OWNER);
});

test("a client without read_by is sent for when its own worker asks, and checked for any caller", async () => {
  const { run } = await world(sharedFleet);
  const exit = await run(
    Effect.all({
      check: byCaller(check),
      download: byCaller(download),
      plain: byCaller(plain),
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, {
    check: ANYONE,
    // A test runs a handler outside any invocation as connect itself (harness.ts).
    download: { ...ONLY_OWNER, outside: "ok" },
    plain: { ...ONLY_OWNER, outside: "ok" },
  });
});

test("a forced check-all checks a client only its owner uses when its owner forced it, and a due one on connect's schedule", async () => {
  const { made, run } = await world();
  const checkedAgo = (ms: number) => {
    made.changeAccount("fleet", "main", (stored) => ({
      ...stored,
      checked_at: new Date(Date.now() - ms).toISOString(),
    }));
  };
  const exit = await run(
    Effect.gen(function* forced() {
      const seen: Record<string, { checked: boolean; sent: number }> = {};
      // The owner last: each caller forces a check of an account checked a moment ago.
      for (const name of [
        "other",
        "look-alike",
        "no caller",
        "blank",
        "owner",
      ] as const) {
        checkedAgo(1000);
        const swept = yield* counted(
          checkAccountsLive.handler({ force: true }).pipe(as(callers[name]))
        );
        seen[name] = {
          checked: swept.done.checked.includes("fleet:main"),
          sent: swept.sent,
        };
      }
      // Two days since its last check: due, whoever the engine names as the cron's caller.
      checkedAgo(48 * 3_600_000);
      const due = yield* counted(
        checkAccountsLive.handler({}).pipe(as(undefined))
      );
      seen.due = {
        checked: due.done.checked.includes("fleet:main"),
        sent: due.sent,
      };
      return seen;
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const refused = { checked: false, sent: 0 };
  assert.deepEqual(exit.value, {
    blank: refused,
    due: { checked: true, sent: 1 },
    "look-alike": refused,
    "no caller": refused,
    other: refused,
    owner: { checked: true, sent: 1 },
  });
});

test("a forced check-all whose caller the engine does not say goes on, without the client only its owner uses", async () => {
  const { made, run } = await world();
  made.changeAccount("fleet", "main", (stored) => ({
    ...stored,
    checked_at: new Date(Date.now() - 1000).toISOString(),
  }));
  const exit = await run(
    counted(checkAccountsLive.handler({ force: true })).pipe(
      Effect.provideService(CallingWorker, {
        now: Effect.succeed({ _tag: "unknown" } as const),
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value.done.checked, []);
  assert.equal(exit.value.sent, 0);
});

test("a change in the store, which any worker can announce, never asks for a token with a client only its owner uses", async () => {
  const { made, run } = await world();
  made.changeAccount("fleet", "main", (stored) => ({
    ...stored,
    status: "needs_sign_in",
  }));
  const exit = await run(
    counted(
      recoverKeys("FLEET_MAIN_KEY").pipe(
        Effect.andThen(findAccount("fleet", "main"))
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value.done.status, "needs_sign_in");
  assert.equal(exit.value.minted, 0);
  assert.equal(exit.value.sent, 0);
});

test("a client already in the store is linked for no one but its owner, on either door, and nothing is sent", async () => {
  const { run } = await world(fleet, {}, false);
  const given = { secret: KEPT, service: "fleet", user: CLIENT_ID };
  const exit = await run(
    Effect.gen(function* links() {
      const page = yield* counted(
        linkKeyLive.handler(given).pipe(as(callers.page), Effect.flip)
      );
      const posted = yield* counted(
        linkPageLive
          .handler({ ...POSTED, query_params: given })
          .pipe(as(worker("http")))
      );
      const other = yield* counted(
        outcome(link(given).pipe(as(callers.other)))
      );
      const owner = yield* counted(
        outcome(link(given).pipe(as(callers.owner)))
      );
      return { other, owner, page, posted };
    })
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  const { other, owner, page, posted } = exit.value;
  assert.equal(page.done._tag, "SignInFailed");
  assert.match(
    page.done.message,
    /Fleet's key is used only by the part of this server it belongs to.*Paste the key/u
  );
  assert.equal(posted.done.status_code, 400);
  assert.equal(other.done, "SignInFailed");
  for (const refused of [page, posted, other]) {
    assert.equal(refused.minted, 0);
    assert.equal(refused.sent, 0);
  }
  // Its owner links it: one token asked for, one identity check sent.
  assert.deepEqual(
    { done: owner.done, minted: owner.minted, sent: owner.sent },
    { done: "ok", minted: 1, sent: 1 }
  );
});

test("the page's pasted client is sent as typed, while one saved on the page is not connected", async () => {
  const { made, run } = await world();
  const pasted = await run(
    counted(
      outcome(
        linkNewKeyLive
          .handler({
            key: PASTED_SECRET,
            service: "fleet",
            user: PASTED_CLIENT,
          })
          .pipe(as(callers.page))
      )
    )
  );
  assert.ok(Exit.isSuccess(pasted), String(pasted));
  assert.equal(pasted.value.done, "ok");
  assert.equal(pasted.value.minted, 1);
  made.secrets.set(savedKeyName("fleet"), CLIENT_SECRET);
  const saved = await run(
    counted(
      outcome(
        linkNewKeyLive
          .handler({ service: "fleet", user: CLIENT_ID })
          .pipe(as(callers.page))
      )
    )
  );
  assert.ok(Exit.isSuccess(saved), String(saved));
  assert.equal(saved.value.done, "SignInFailed");
  assert.equal(saved.value.minted, 0);
  assert.equal(saved.value.sent, 0);
});

/** The engine's settings, with no entry reading anything: nothing stands in a delivery's way. */
const noSettings = serve(
  implement(configurationList, () => Effect.succeed({ configurations: [] })),
  implement(configurationGet, ({ id }) => Effect.succeed({ id, value: null }))
);

const SLACK = worker("slack");

/** Allow the delivery the description proposes, then ask auth::get_token as its reader. */
const deliverAndAsk = Effect.gen(function* deliverAndAsk() {
  const refused = yield* confirmDelivery(
    yield* services.get("fleet").pipe(Effect.map(Option.getOrThrow)),
    { account: "main", secret: "FLEET_TOKEN", suite: "fleet", worker: "slack" },
    []
  );
  const token = yield* authGetTokenLive
    .handler({ provider: "fleet" })
    .pipe(as(SLACK));
  return { refused: Option.getOrUndefined(refused), token };
}).pipe(Effect.provide(noSettings));

test("a client only its owner uses is delivered to no other worker, and one allowed before is taken back", async () => {
  const refused = await world();
  const exit = await refused.run(deliverAndAsk);
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(
    exit.value.refused,
    "Only Fleet's own worker can use this client. Connect mints tokens for it and never hands out the client secret."
  );
  assert.equal(refused.made.secrets.has("FLEET_TOKEN"), false);
  assert.equal(exit.value.token, null);
  // Allowed while any worker could have it, then the description says read_by: owner.
  const before = await world(sharedFleet);
  const moved = await before.run(
    Effect.gen(function* moved() {
      const allowed = yield* deliverAndAsk;
      yield* services.set("fleet", fleet);
      yield* deliverAll().pipe(Effect.provide(noSettings));
      const after = yield* authGetTokenLive
        .handler({ provider: "fleet" })
        .pipe(as(SLACK));
      return { after, before: allowed.token };
    })
  );
  assert.ok(Exit.isSuccess(moved), String(moved));
  assert.equal(moved.value.before?.type, "oauth");
  assert.equal(before.made.secrets.has("FLEET_TOKEN"), false);
  assert.equal(moved.value.after, null);
});

test("no worker reports on a client only its owner uses, its owner included: connect checks it itself", async () => {
  const { run } = await world();
  const exit = await run(
    byCaller(() =>
      reportAccountLive.handler({
        account: "main",
        ok: false,
        service: "fleet",
      })
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(exit.value, { ...ONLY_OWNER, owner: "NotOwner" });
});

test("a name only like the owner's is not the owner's", async () => {
  const { run } = await world();
  const exit = await run(
    Effect.forEach(
      ["fleet-x", "fleets", "Fleet", " fleet", "fleet ", "flee"],
      (name) => outcome(plain().pipe(as(worker(name))))
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.deepEqual(
    exit.value,
    Array.from({ length: 6 }, () => "NotOwner")
  );
});
