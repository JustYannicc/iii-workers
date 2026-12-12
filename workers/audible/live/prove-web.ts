// The proof of what goes through Audible's website, on a real engine. Running against III_URL:
// the stock state, secrets and browser workers, connect, web-sessions and this worker, and both
// stand-ins on loopback (`live/website.ts`, `live/stand-in.ts`). The worker runs with
// AUDIBLE_WEB_URL and AUDIBLE_API_URL pointing at them; web-sessions with
// WEB_SESSIONS_ALLOW_LOOPBACK=1 and WEB_SESSIONS_MANAGERS=connect,audible-web-proof (this proof
// passes a vault login, as Connect would).
//
//   AUDIBLE_WEB_URL=http://127.0.0.1:4711 AUDIBLE_API_URL=http://localhost:4710 \
//   AUDIBLE_PROOF_TOKEN=<what the API stand-in expects> AUDIBLE_WORKER_LOG=<the worker's log> \
//   III_URL=ws://127.0.0.1:<port> node live/prove-web.ts
//
// It signs the stand-in account in, reads the credits, previews a return, and asks to return and
// to buy without a person's approval, both of which must be refused with nothing changed. Last, it
// checks that the worker's log holds no session cookie, token or password. Every value is the
// stand-ins' own; nothing reaches a real account.
import { readFileSync } from "node:fs";

import { linkKey } from "connect/contracts";
import { Effect, Schema } from "effect";
import { call, defineFunction, layer } from "iii-effect";
import type { CallOptions } from "iii-effect";
import { listAccounts, signIn } from "web-sessions/contracts";

import {
  buyBook,
  getCredits,
  previewReturn,
  returnBook,
} from "../src/contracts.ts";
import { CREDITS, PASSWORD, PURCHASES, USER } from "./website.ts";

const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
};

const web = env("AUDIBLE_WEB_URL");
const api = env("AUDIBLE_API_URL");
const token = env("AUDIBLE_PROOF_TOKEN");
const workerLog = env("AUDIBLE_WORKER_LOG");
const ACCOUNT = "personal";
const [book] = PURCHASES;
/** A title the API stand-in sells and the account does not own. */
const TO_BUY = { asin: "B0PROOF004", title: "A Stand-in To Buy" };
const long: CallOptions = { timeout: "180 seconds" };

const setSecret = defineFunction({
  description: "Store a secret.",
  id: "secrets::set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({}),
});

// The engine names a connection's caller only once the worker has registered: the first call on a
// fresh connection can arrive with no caller at all. One harmless call first, so the calls that
// matter carry the name.
const functionInfo = defineFunction({
  description: "Describe functions.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_ids: Schema.Array(Schema.String) }),
  output: Schema.Struct({}),
});
const named = call(functionInfo, { function_ids: [returnBook.id] }).pipe(
  Effect.ignore
);

const State = Schema.Struct({
  returned: Schema.Array(
    Schema.Struct({ asin: Schema.String, reason: Schema.String })
  ),
  sessions: Schema.Array(Schema.String),
});
const websiteState = Effect.promise(async () => {
  const answer = await fetch(`${web}/__state`);
  return Schema.decodeUnknownSync(State)(await answer.json());
});

const Library = Schema.Struct({
  items: Schema.Array(Schema.Struct({ asin: Schema.String })),
});
const owned = Effect.promise(async () => {
  const answer = await fetch(`${api}/1.0/library`, {
    headers: { "x-amz-access-token": token },
  });
  const { items } = Schema.decodeUnknownSync(Library)(await answer.json());
  return items.map((item) => item.asin);
});

let failures = 0;
const verdict = (label: string, ok: boolean, detail: string) => {
  if (!ok) {
    failures += 1;
  }
  console.log(`── ${ok ? "PASS" : "FAIL"} ${label}\n${detail}`);
};

const Failed = Schema.Record(Schema.String, Schema.Unknown);

/** A call's outcome as plain JSON: its result, or its failure with the failure's fields. */
const outcome = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.result,
    Effect.map((r) =>
      r._tag === "Success"
        ? { ok: true as const, value: r.success }
        : {
            failure: Schema.decodeUnknownSync(Failed)(r.failure),
            ok: false as const,
          }
    )
  );

const waitConnected = Effect.gen(function* waiting() {
  let mine: (typeof listAccounts.output.Type)["accounts"][number] | undefined;
  for (let i = 0; i < 120; i += 1) {
    const { accounts } = yield* call(listAccounts, { site: "audible" });
    mine = accounts.find((a) => a.account === ACCOUNT);
    if (mine !== undefined && mine.state !== "signing_in") {
      break;
    }
    yield* Effect.sleep("500 millis");
  }
  return mine;
});

/** As the manager that signs accounts in. */
const asManager = Effect.gen(function* manager() {
  yield* call(setSecret, {
    consumers: ["connect"],
    name: "AUDIBLE_STANDIN_TOKEN",
    value: token,
  });
  const linked = yield* outcome(
    call(linkKey, {
      account: ACCOUNT,
      secret: "secret://AUDIBLE_STANDIN_TOKEN",
      service: "audible",
    })
  );
  verdict(
    "connect links the API stand-in's account",
    linked.ok,
    JSON.stringify(linked, null, 1)
  );

  for (const [name, value] of [
    ["AUDIBLE_STANDIN_USER", USER],
    ["AUDIBLE_STANDIN_PW", PASSWORD],
  ] as const) {
    yield* call(setSecret, { consumers: ["web-sessions"], name, value });
  }
  const started = yield* outcome(
    call(
      signIn,
      {
        account: ACCOUNT,
        login: {
          password: "secret://AUDIBLE_STANDIN_PW",
          username: "secret://AUDIBLE_STANDIN_USER",
        },
        site: "audible",
      },
      long
    )
  );
  const account = yield* waitConnected;
  verdict(
    "the stand-in account signs in from the vault",
    account?.state === "connected",
    JSON.stringify({ account, started }, null, 1)
  );

  const credits = yield* outcome(call(getCredits, { account: ACCOUNT }, long));
  verdict(
    "audible::credits::get reads the balance",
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
  const afterPreview = yield* websiteState;
  verdict(
    "audible::returns::preview reads title, paid and a digest, and returns nothing",
    shown?.title === book.title &&
      shown.paid === book.paid &&
      /^[0-9a-f]{64}$/u.test(shown.preview) &&
      afterPreview.returned.length === 0,
    JSON.stringify({ preview, returned: afterPreview.returned }, null, 1)
  );
  return shown;
});

const returnInput = (shown: typeof previewReturn.output.Type) =>
  ({
    account: ACCOUNT,
    asin: shown.asin,
    paid: shown.paid,
    preview: shown.preview,
    reason: shown.reason,
    title: shown.title,
  }) as const;

const buyInput = {
  account: ACCOUNT,
  asin: TO_BUY.asin,
  pay: { credits: 1, with: "credit" },
  title: TO_BUY.title,
} as const;

const refused = (
  label: string,
  result:
    | { readonly ok: true }
    | { readonly ok: false; readonly failure: typeof Failed.Type }
) => {
  verdict(
    label,
    !result.ok && result.failure._tag === "NeedsPersonApproval",
    JSON.stringify(result, null, 1)
  );
};

/** Without an approval, from a worker: refused before the gate is asked. */
const unapproved = (shown: typeof previewReturn.output.Type) =>
  Effect.gen(function* plain() {
    yield* named;
    refused(
      "audible::book::return from a worker, no approval",
      yield* outcome(call(returnBook, returnInput(shown), long))
    );
    refused(
      "audible::book::buy from a worker, no approval",
      yield* outcome(call(buyBook, buyInput, long))
    );
  });

/**
 * As the agent harness releasing a held call of a session, which is what a person's approval
 * would come through: the engine names the caller, so this proof connects as `harness`. With no
 * gate keeping receipts on this engine, nothing is approved.
 */
const viaHarness = (shown: typeof previewReturn.output.Type) =>
  Effect.gen(function* harness() {
    yield* named;
    const session: CallOptions = {
      ...long,
      metadata: { __harness_session: "proof-session" },
    };
    refused(
      "audible::book::return through the harness, no gate receipt",
      yield* outcome(call(returnBook, returnInput(shown), session))
    );
    refused(
      "audible::book::buy through the harness, no gate receipt",
      yield* outcome(call(buyBook, buyInput, session))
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
if (shown === undefined) {
  console.log("── no preview, so no return to ask for");
  process.exit(1);
}
const ownedBefore = await Effect.runPromise(owned);
await Effect.runPromise(
  unapproved(shown).pipe(
    Effect.provide(worker("audible-web-proof")),
    Effect.scoped,
    Effect.orDie
  )
);
await Effect.runPromise(
  viaHarness(shown).pipe(
    Effect.provide(worker("harness")),
    Effect.scoped,
    Effect.orDie
  )
);

const end = await Effect.runPromise(websiteState);
const ownedAfter = await Effect.runPromise(owned);
verdict(
  "nothing was returned on the website stand-in",
  end.returned.length === 0,
  JSON.stringify({ returned: end.returned }, null, 1)
);
verdict(
  "nothing was ordered at the API stand-in",
  !ownedAfter.includes(TO_BUY.asin) && ownedAfter.length === ownedBefore.length,
  JSON.stringify(
    { library_after: ownedAfter, library_before: ownedBefore },
    null,
    1
  )
);

// The worker's log: no session cookie, API token or password, by value.
const log = readFileSync(workerLog, "utf-8");
const secrets = [...end.sessions, token, PASSWORD];
const leaked = secrets.filter((value) => log.includes(value));
verdict(
  "the audible worker's log holds no session cookie, token or password",
  leaked.length === 0,
  JSON.stringify(
    {
      checked: { log_bytes: log.length, sessions: end.sessions.length },
      leaked: leaked.length,
    },
    null,
    1
  )
);

console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
