// The proof of what goes through Audible's website, on a real engine. Running against III_URL:
// the stock state, secrets, http, cron and browser workers, connect, web-sessions and this worker,
// and both stand-ins on loopback (`live/website.ts`, `live/stand-in.ts`). The worker runs with
// AUDIBLE_WEB_URL and AUDIBLE_API_URL pointing at them; web-sessions with
// WEB_SESSIONS_ALLOW_LOOPBACK=1 and
// WEB_SESSIONS_MANAGERS=connect,audible-web-proof (this proof passes a vault login, as Connect
// would). The site is `audible`, the worker's own name, so neither web-sessions nor Connect
// needs a pin for it.
//
//   AUDIBLE_WEB_URL=http://127.0.0.1:4711 AUDIBLE_API_URL=http://localhost:4710 \
//   AUDIBLE_PROOF_TOKEN=<what the API stand-in expects> AUDIBLE_WORKER_LOG=<the worker's log> \
//   III_HTTP_URL=<the http worker's address> III_URL=ws://127.0.0.1:<port> node live/prove-web.ts
//
// It adds the account in connect as a person would (connect's own page, then a sign-in from the
// vault), reads the credits, previews a return, and asks to return it: from a worker, and from the
// harness with no gate, with a gate but no allow, with an allow but a refund that moved, and with
// an allow for exactly the previewed return, twice. The gate is `live/gate.ts`, a process of its
// own named approval-gate. Last, it checks that the worker's log holds no session cookie, token or
// password. Every value is the stand-ins' own; nothing reaches a real account.
import type { ChildProcess } from "node:child_process";
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Effect, Schema } from "effect";
import { call, layer } from "iii-effect";
import type { CallOptions } from "iii-effect";

import { getCredits, previewReturn, returnBook } from "../src/contracts.ts";
import {
  ACCOUNT,
  connectAccount,
  env,
  functionInfo,
  outcome,
  SITE,
  until,
  verdict,
  web,
  websiteState,
} from "./prove-steps.ts";
import { CREDITS, PASSWORD, PURCHASES } from "./website.ts";

const token = env("AUDIBLE_PROOF_TOKEN");
const workerLog = env("AUDIBLE_WORKER_LOG");
const [book] = PURCHASES;
const long: CallOptions = { timeout: "180 seconds" };
const SESSION = "proof-session";
const fromHarness: CallOptions = {
  ...long,
  metadata: { __harness_session: SESSION },
};

type Shown = typeof previewReturn.output.Type;
type ReturnInput = typeof returnBook.input.Type;

const previewAgain = (shown: Shown) =>
  call(
    previewReturn,
    { account: ACCOUNT, asin: shown.asin, reason: shown.reason },
    long
  ).pipe(Effect.map((again): ReturnInput => ({ ...again, account: ACCOUNT })));

/** As an account manager: connect the account, read the credits, preview the return. */
const asManager = Effect.gen(function* manager() {
  yield* connectAccount(token, long);

  const credits = yield* outcome(call(getCredits, { account: ACCOUNT }, long));
  verdict(
    "(c) audible::credits::get reads the balance",
    credits.ok && credits.value.credits === CREDITS,
    JSON.stringify(credits, null, 1)
  );

  const preview = yield* outcome(
    call(
      previewReturn,
      { account: ACCOUNT, asin: book.asin, reason: "accidental" },
      long
    )
  );
  const shown = preview.ok ? preview.value : undefined;
  const after = yield* websiteState;
  verdict(
    "(d) audible::returns::preview reads title, paid and the refund, and returns nothing",
    shown?.title === book.title &&
      shown.paid === book.paid &&
      shown.refund.amount === book.refund.amount &&
      shown.refund.currency === book.refund.currency &&
      after.returned.length === 0,
    JSON.stringify({ preview, returned: after.returned }, null, 1)
  );
  if (shown === undefined) {
    return shown;
  }

  // A worker's call carries no session of the harness: refused before any gate is asked.
  const plain = yield* outcome(
    call(returnBook, { ...shown, account: ACCOUNT }, long)
  );
  const afterPlain = yield* websiteState;
  verdict(
    "(e) audible::book::return from a worker, no approval",
    !plain.ok &&
      plain.failure._tag === "NeedsPersonApproval" &&
      afterPlain.returned.length === 0,
    JSON.stringify({ plain, returned: afterPlain.returned }, null, 1)
  );
  return shown;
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

/** The person allows exactly this call of audible::book::return, from the proof's session. */
const allow = (gate: ChildProcess, input: ReturnInput) =>
  Effect.promise(async () => {
    const answered = once(gate, "message");
    gate.send({
      allow: Schema.encodeSync(returnBook.json.input)(input),
      session: SESSION,
    });
    const answers: readonly unknown[] = await answered;
    return Schema.decodeUnknownSync(Receipts)(answers[0]);
  });

/** Makes the website's return form show another refund; empty shows the purchase's own again. */
const setRefund = (amount: string) =>
  Effect.promise(
    async () =>
      await fetch(`${web}/__refund?amount=${amount}`, { method: "POST" })
  );

/**
 * As the agent harness releasing a held call of a session, which is what a person's approval comes
 * through: the engine names the caller, so this part connects as `harness`. Its first call asks
 * the engine something, so the return calls after it carry the connection's name.
 */
const viaHarness = (shown: Shown) =>
  Effect.gen(function* harness() {
    const input: ReturnInput = { ...shown, account: ACCOUNT };
    yield* call(functionInfo, { function_ids: [returnBook.id] });

    const noGate = yield* outcome(call(returnBook, input, fromHarness));
    verdict(
      "(e) audible::book::return through the harness, no gate on the engine",
      !noGate.ok && noGate.failure._tag === "NeedsPersonApproval",
      JSON.stringify(noGate, null, 1)
    );

    const gate = yield* startGate;
    const held = yield* outcome(call(returnBook, input, fromHarness));
    const afterHeld = yield* websiteState;
    verdict(
      "(e) audible::book::return through the harness, a gate with receipts, no allow",
      !held.ok &&
        held.failure._tag === "NeedsPersonApproval" &&
        afterHeld.returned.length === 0,
      JSON.stringify({ held, returned: afterHeld.returned }, null, 1)
    );

    // The person allows the previewed return; then the form shows another refund.
    const allowedMoved = yield* allow(gate, input);
    yield* setRefund("2");
    const moved = yield* outcome(call(returnBook, input, fromHarness));
    yield* setRefund("");
    const afterMoved = yield* websiteState;
    verdict(
      "(g) an allowed return whose refund moved after the preview is NotAsAgreed, nothing returned",
      !moved.ok &&
        moved.failure._tag === "NotAsAgreed" &&
        afterMoved.returned.length === 0,
      JSON.stringify(
        { gate: allowedMoved, moved, returned: afterMoved.returned },
        null,
        1
      )
    );

    // Previewed again, the person allows exactly that return: it goes through once.
    const again = yield* previewAgain(shown);
    const allowed = yield* allow(gate, again);
    const first = yield* outcome(call(returnBook, again, fromHarness));
    const afterFirst = yield* websiteState;
    const second = yield* outcome(call(returnBook, again, fromHarness));
    const afterSecond = yield* websiteState;
    verdict(
      "(f) with the person's allow the return goes through, exactly once",
      first.ok &&
        first.value.amount_confirmed &&
        afterFirst.returned.length === 1 &&
        !second.ok &&
        second.failure._tag === "NeedsPersonApproval" &&
        afterSecond.returned.length === 1,
      JSON.stringify(
        { first, gate: allowed, returned: afterSecond.returned, second },
        null,
        1
      )
    );
  });

const worker = (name: string) =>
  layer({ description: "audible website proof", name, version: "0.0.0" });

const shown = await Effect.runPromise(
  asManager.pipe(
    Effect.provide(worker("audible-web-proof")),
    Effect.scoped,
    Effect.orDie
  )
);
if (shown !== undefined) {
  await Effect.runPromise(
    viaHarness(shown).pipe(
      Effect.provide(worker("harness")),
      Effect.scoped,
      Effect.orDie
    )
  );
}

// The worker's log: no session cookie, API token or password, by value.
const end = await Effect.runPromise(websiteState);
const log = readFileSync(workerLog, "utf-8");
const leaked = [...end.sessions, token, PASSWORD].filter((value) =>
  log.includes(value)
);
verdict(
  "(h) the audible worker's log holds no session cookie, token or password",
  leaked.length === 0 && end.sessions.length > 0,
  JSON.stringify(
    {
      checked: {
        log_bytes: log.length,
        sessions: end.sessions.length,
        site: SITE,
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
