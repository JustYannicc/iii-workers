// The proof of a spend through Migros's website, on a real engine. Running against III_URL: the
// stock state, secrets, http, cron and browser workers, connect, web-sessions and the proof's
// migros worker (live/worker.ts, the writes as they will be served once confirmed), and the
// stand-in website on loopback (live/website.ts). The worker runs with MIGROS_WEB_URL pointing at
// it; web-sessions with WEB_SESSIONS_ALLOW_LOOPBACK=1 and
// WEB_SESSIONS_MANAGERS=connect,migros-proof (this proof passes a vault login, as Connect would).
//
//   MIGROS_WEB_URL=http://127.0.0.1:4720 MIGROS_WORKER_LOG=<the worker's log> \
//   III_HTTP_URL=<the http worker's address> III_URL=ws://127.0.0.1:<port> node live/prove.ts
//
// It adds the account in Connect as a person would (Connect's page, then a sign-in from the vault),
// reads the cart and prepares a checkout, then places it from the harness: with no gate, with a
// gate but no allow, with an allow but a total that moved before placing, and with an allow for
// exactly the prepared quote, twice. The gate is live/gate.ts, a process of its own named
// approval-gate. Last, it checks that the worker's log holds no session cookie or password. Every
// value is the stand-in's own; nothing reaches Migros.
import type { ChildProcess } from "node:child_process";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Effect, Schema } from "effect";
import { call, layer } from "iii-effect";
import type { CallOptions } from "iii-effect";

import {
  CHF,
  placeOrder,
  prepareCheckout,
  viewCart,
} from "../src/contracts.ts";
import {
  ACCOUNT,
  connectAccount,
  control,
  env,
  functionInfo,
  MANAGER,
  outcome,
  until,
  verdict,
  websiteState,
} from "./prove-steps.ts";
import { PASSWORD, SLOT } from "./website.ts";

const workerLog = env("MIGROS_WORKER_LOG");
const long: CallOptions = { timeout: "180 seconds" };
const SESSION = "proof-session";
const fromHarness: CallOptions = {
  ...long,
  metadata: { __harness_session: SESSION },
};
const PLACE = "POST /checkout/public/v1/orders";

type Placing = typeof placeOrder.input.Type;

/** A fresh quote for the slot, as place takes it. */
const prepared = call(
  prepareCheckout,
  { account: ACCOUNT, slot: SLOT },
  long
).pipe(
  Effect.map(({ expires: _, ...quote }): Placing => ({
    ...quote,
    account: ACCOUNT,
  }))
);

/** How many orders the stand-in shop was sent, and the last one's body. */
const orders = websiteState.pipe(
  Effect.map(({ writes }) => {
    const sent = writes.filter((w) => `${w.method} ${w.path}` === PLACE);
    return { bodies: sent.map((w) => w.body), count: sent.length };
  })
);

/** As an account manager: connect the account, read the cart, prepare a checkout. */
const asManager = Effect.gen(function* manager() {
  yield* connectAccount(long);
  const cart = yield* outcome(call(viewCart, { account: ACCOUNT }, long));
  verdict(
    "(c) migros::cart::view reads the stand-in account's cart through web-sessions",
    cart.ok && cart.value.lines.length > 0,
    JSON.stringify(cart, null, 1)
  );
  const quote = yield* outcome(prepared);
  verdict(
    "(c) migros::checkout::prepare quotes the cart in a slot, in CHF, and sends no order",
    quote.ok && quote.value.currency === CHF && (yield* orders).count === 0,
    JSON.stringify(quote, null, 1)
  );
});

/** The gate stand-in, in a process of its own, once the engine lists its consume. */
const startGate = Effect.gen(function* starting() {
  const child = fork(fileURLToPath(new URL("gate.ts", import.meta.url)), {
    env: process.env,
    stdio: ["ignore", "ignore", "inherit", "ipc"],
  });
  yield* Effect.addFinalizer(() => Effect.sync(() => child.kill()));
  const listed = yield* until(
    call(functionInfo, { function_ids: ["approval::receipt::consume"] }).pipe(
      Effect.map(({ functions }) =>
        functions.find((f) => f.error === undefined)
      )
    ),
    120
  );
  if (listed === undefined) {
    return yield* Effect.die(new Error("the gate stand-in did not register"));
  }
  return child;
});

const Receipts = Schema.Struct({
  asked: Schema.Finite,
  receipts: Schema.Finite,
});

/** The person allows exactly this placing, from the proof's session. */
const allow = (gate: ChildProcess, input: Placing) =>
  Effect.promise(async () => {
    const answered = once(gate, "message");
    gate.send({
      allow: Schema.encodeSync(placeOrder.json.input)(input),
      session: SESSION,
    });
    const answers: readonly unknown[] = await answered;
    return Schema.decodeUnknownSync(Receipts)(answers[0]);
  });

/**
 * As the agent harness releasing a held call of a session, which is what a person's approval comes
 * through: the engine names the caller, so this part connects as `harness`. Its first call asks
 * the engine something, so the placings after it carry the connection's name.
 */
const viaHarness = Effect.gen(function* harness() {
  yield* call(functionInfo, { function_ids: [placeOrder.id] });
  const first = yield* prepared;

  const noGate = yield* outcome(call(placeOrder, first, fromHarness));
  verdict(
    "(d) migros::checkout::place through the harness, no gate on the engine: refused, nothing sent",
    !noGate.ok &&
      noGate.failure._tag === "NeedsPersonApproval" &&
      noGate.failure.reason === "no_gate" &&
      (yield* orders).count === 0,
    JSON.stringify(noGate, null, 1)
  );

  const gate = yield* startGate;
  const held = yield* outcome(call(placeOrder, first, fromHarness));
  verdict(
    "(e) through the harness, a gate with receipts, no allow: refused, nothing sent",
    !held.ok &&
      held.failure._tag === "NeedsPersonApproval" &&
      held.failure.reason === "not_allowed" &&
      (yield* orders).count === 0,
    JSON.stringify(held, null, 1)
  );

  // The person allows the prepared quote; then a price in the cart moves before it is placed.
  const allowedMoved = yield* allow(gate, first);
  yield* control("setPrice", ["100000001", 250]);
  const moved = yield* outcome(call(placeOrder, first, fromHarness));
  verdict(
    "(f) an allowed placing whose total moved after the quote is Changed, refused before anything is sent",
    !moved.ok &&
      moved.failure._tag === "Changed" &&
      allowedMoved.receipts === 1 &&
      (yield* orders).count === 0,
    JSON.stringify({ gate: allowedMoved, moved }, null, 1)
  );

  // Prepared again at the new price, the person allows exactly that quote: it goes once.
  const again = yield* prepared;
  const allowed = yield* allow(gate, again);
  const placed = yield* outcome(call(placeOrder, again, fromHarness));
  const afterFirst = yield* orders;
  const twice = yield* outcome(call(placeOrder, again, fromHarness));
  const afterSecond = yield* orders;
  verdict(
    "(g) with the person's allow the order is sent exactly once, with the approved total, and not again",
    placed.ok &&
      placed.value.total === again.total &&
      afterFirst.count === 1 &&
      JSON.stringify(afterFirst.bodies[0]) ===
        JSON.stringify({
          addressId: again.address?.id,
          expectedTotal: { amount: String(again.total), currency: CHF },
          shoppingListId: "cart1",
          slotId: SLOT,
        }) &&
      allowed.receipts === 1 &&
      !twice.ok &&
      twice.failure._tag === "NeedsPersonApproval" &&
      twice.failure.reason === "allow_used" &&
      afterSecond.count === 1,
    JSON.stringify(
      {
        allowed,
        approved_total: again.total,
        placed,
        sent: afterSecond,
        twice,
      },
      null,
      1
    )
  );
});

const worker = (name: string) =>
  layer({ description: "migros website proof", name, version: "0.0.0" });

await Effect.runPromise(
  asManager.pipe(Effect.provide(worker(MANAGER)), Effect.scoped, Effect.orDie)
);
await Effect.runPromise(
  viaHarness.pipe(
    Effect.provide(worker("harness")),
    Effect.scoped,
    Effect.orDie
  )
);

// The worker's log: no session cookie or password, by value.
const end = await Effect.runPromise(websiteState);
const log = readFileSync(workerLog, "utf-8");
const leaked = [...end.sessions, PASSWORD].filter((value) =>
  log.includes(value)
);
// The log is the worker's own: it saw the placings this proof made.
const ownLog = log.includes(placeOrder.id);
verdict(
  "(h) the migros worker's log holds no session cookie or password",
  leaked.length === 0 && end.sessions.length > 0 && ownLog,
  JSON.stringify(
    {
      checked: {
        log_bytes: log.length,
        own_log: ownLog,
        sessions: end.sessions.length,
      },
      leaked: leaked.length,
    },
    null,
    1
  )
);

const failed = verdict.failures();
console.log(failed === 0 ? "ALL PASS" : `${failed} FAILED`);
process.exit(failed === 0 ? 0 : 1);
