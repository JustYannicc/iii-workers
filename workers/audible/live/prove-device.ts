// The proof of an Audible account signed in with Amazon, end to end on a throwaway engine, as a
// person connects one: nothing but stand-ins on loopback (live/stand-in.ts). It reads connect's
// services, follows a link to connect's start page for audible-app, which shows where the sign-in
// goes, and presses its Continue: the page's own form, a POST to its action with the page's Origin,
// as a browser sends it. It reads the code off the waiting page, plays the person entering it at
// Amazon, and reloads the page until it says connected. Then it lists the library, reads a title
// and the membership, copies a book (connect answering the registered device, whose voucher must
// open), and looks through the engine's logs and the workers' own logs for the refresh token, the
// ADP token and the device key. It starts from an engine where no Audible account is connected.
//
// Before signing in it asks the engine for three observers (live/observers.ts): on
// connect::request-secret, which carries a licence's answer and its voucher, and on
// connect::accounts::device, which answers the device's facts, each of which the engine must
// refuse (NOT_OBSERVABLE), and on connect::request as the control, which it must take. After the
// copy it shows that the control saw the ordinary reads and never the licence, the voucher, the
// device's serial or the customer id; that the download's trace in engine::logs::list holds none of
// them; and that the licence went through connect::request-secret, whose voucher opened the book.
// An observer that should have been refused and was taken fails the proof.
//
// It does not remove the account. A person removes one on the Connections page in iii's console,
// whose calls of connect::accounts::remove come from the console's own browser connection, and
// connect takes that call from nothing else; a script would have to pose as that connection. So
// whether removing the account deregisters the device at Amazon is not proven here: remove it on
// the Connections page and read the Amazon stand-in's /admin/state, or throw the engine away.
//
//   pnpm engine --with secrets --with cron
//   node workers/audible/live/stand-in.ts                   # the proof server
//   CONNECT_AMAZON_API_URL=http://127.0.0.1:4712 pnpm --dir workers/connect dev
//   AUDIBLE_API_URL=http://127.0.0.1:4710 AUDIBLE_ALLOW_PRIVATE_CONTENT=1 \
//     pnpm --dir workers/audible dev
//   pnpm call configuration::set '{"id":"audible","value":{"bucket":"scratch"}}'
//   cd workers/audible
//   III_HTTP_URL=<the http worker's address, which pnpm engine prints> \
//   AUDIBLE_PROOF_LOGS=<the connect and audible workers' logs, comma-separated> \
//     pnpm exec node --env-file=../../.env live/prove-device.ts
//   pnpm engine stop
//
// AUDIBLE_PROOF_AMAZON_URL is the Amazon stand-in, http://127.0.0.1:4712 unless set, and
// AUDIBLE_PROOF_AUDIBLE_URL the Audible one, http://127.0.0.1:4710 unless set. Connect's
// public_url, when set, must be the address III_HTTP_URL names: its form takes a POST only with
// its own Origin.
import { readFileSync } from "node:fs";

import { listServices } from "connect/contracts";
import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, layer } from "iii-effect";

import {
  downloadBook,
  getAccount,
  getBook,
  listLibrary,
} from "../src/contracts.ts";
import {
  ADP_TOKEN,
  CUSTOMER_ID,
  PRIVATE_KEY,
  PUBLIC_CODE,
  REFRESH_TOKEN,
} from "./amazon.ts";
import {
  holding,
  observeConnect,
  observerTargets,
  PROOF_WORKER,
  seen,
} from "./observers.ts";

const env = (name: string) => {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is not set`);
  }
  return value;
};

const http = env("III_HTTP_URL");
const amazon = process.env.AUDIBLE_PROOF_AMAZON_URL ?? "http://127.0.0.1:4712";
const audibleStandIn =
  process.env.AUDIBLE_PROOF_AUDIBLE_URL ?? "http://127.0.0.1:4710";
const workerLogs = (process.env.AUDIBLE_PROOF_LOGS ?? "")
  .split(",")
  .filter((path) => path !== "");
const ACCOUNT = "personal";
const SECRETS = { adp: ADP_TOKEN, key: PRIVATE_KEY, refresh: REFRESH_TOKEN };

let failures = 0;
/** A check's verdict, with what it saw. */
const verdict = (label: string, ok: boolean, detail: string) => {
  if (!ok) {
    failures += 1;
  }
  console.log(`── ${ok ? "PASS" : "FAIL"} ${label}\n${detail}`);
};

/** The engine's own log store, a page at a time. */
const logsList = defineFunction({
  description: "List stored logs.",
  id: "engine::logs::list",
  input: Schema.Struct({
    limit: Schema.Int,
    offset: Schema.Int,
    trace_id: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({ logs: Schema.Array(Schema.Unknown) }),
});

/** A page's text with its tags taken out, as a person reads it. */
const words = (html: string) =>
  html
    .replaceAll(/<(?:style|script)[^>]*>[\s\S]*?<\/(?:style|script)>/gu, " ")
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim();

interface Page {
  readonly html: string;
  readonly location: string | null;
  readonly status: number;
  readonly text: string;
  readonly url: string;
}

const pageOf = async (url: string, answer: Response): Promise<Page> => {
  const html = await answer.text();
  return {
    html,
    location: answer.headers.get("location"),
    status: answer.status,
    text: words(html),
    url,
  };
};

/** A link to connect's pages followed as the person's browser follows it from connect's own page. */
const open = (url: string) =>
  Effect.promise(
    async () =>
      await pageOf(
        url,
        await fetch(url, {
          headers: { "sec-fetch-site": "same-origin" },
          redirect: "manual",
        })
      )
  );

const FORM =
  /<form method="post" action="(?<action>[^"]+)">(?<fields>.*?)<\/form>/su;
const HIDDEN =
  /<input type="hidden" name="(?<name>[^"]*)" value="(?<value>[^"]*)">/gu;
const ENTITIES = new Map([
  ["&#39;", "'"],
  ["&amp;", "&"],
  ["&gt;", ">"],
  ["&lt;", "<"],
  ["&quot;", '"'],
]);
const ENTITY = /&(?:amp|lt|gt|quot|#39);/gu;
const unescaped = (text: string) =>
  text.replaceAll(ENTITY, (entity) => ENTITIES.get(entity) ?? entity);

/**
 * Press the submit button of the one form on `page`, as a browser does: a POST of its hidden
 * fields, urlencoded, to its action, carrying the Origin of the page the form is on.
 */
const submit = (page: Page) =>
  Effect.promise(async () => {
    const form = FORM.exec(page.html)?.groups;
    if (form === undefined) {
      throw new Error(`no form on ${page.url}: ${page.text.slice(0, 200)}`);
    }
    const fields = new URLSearchParams();
    for (const { groups } of (form.fields ?? "").matchAll(HIDDEN)) {
      fields.append(
        unescaped(groups?.name ?? ""),
        unescaped(groups?.value ?? "")
      );
    }
    const action = new URL(unescaped(form.action ?? ""), page.url).href;
    return await pageOf(
      action,
      await fetch(action, {
        body: fields.toString(),
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: new URL(page.url).origin,
          "sec-fetch-dest": "document",
          "sec-fetch-mode": "navigate",
          "sec-fetch-site": "same-origin",
        },
        method: "POST",
        redirect: "manual",
      })
    );
  });

const amazonAdmin = (path: string, method = "GET") =>
  Effect.promise(async () => {
    const answer = await fetch(`${amazon}${path}`, { method });
    return Schema.decodeUnknownSync(
      Schema.Record(Schema.String, Schema.Unknown)
    )(await answer.json());
  });

/** What `read` finds, asked once a second until it finds something or `tries` run out. */
const until = <A, E, R>(
  read: Effect.Effect<A | undefined, E, R>,
  tries: number
) =>
  Effect.gen(function* waiting() {
    let found: A | undefined;
    for (let i = 0; i < tries && found === undefined; i += 1) {
      if (i > 0) {
        yield* Effect.sleep("1 second");
      }
      found = yield* read;
    }
    return found;
  });

/** (a) One Audible row: the app's service, with the website drawn on it. */
const theRow = Effect.gen(function* row() {
  const { services } = yield* call(listServices, {});
  const audible = services.filter((s) => s.id.startsWith("audible"));
  const app = audible.find((s) => s.id === "audible-app");
  const web = audible.find((s) => s.id === "audible");
  verdict(
    "(a) connect lists audible-app, and the website audible drawn on its row",
    app !== undefined && web?.connecting?.part_of === "audible-app",
    JSON.stringify(audible, null, 1)
  );
});

/** (b) The sign-in as the person does it, on connect's own pages. */
const signIn = Effect.gen(function* signingIn() {
  const start = new URL("/connect/start", http);
  start.search = new URLSearchParams({
    account: ACCOUNT,
    service: "audible-app",
  }).toString();
  // A link is shown where its sign-in goes; the page's own button starts it.
  const shown = yield* open(start.href);
  const started = yield* submit(shown);
  const waitingUrl = new URL(started.location ?? "", http).href;
  const waiting = yield* open(waitingUrl);
  const code = /enter this code[^:]*: (?<code>[A-Z0-9]+)/u.exec(waiting.text)
    ?.groups?.code;
  // The person takes a moment: connect asks Amazon at least once before the code is entered.
  const asked = yield* until(
    amazonAdmin("/admin/state").pipe(
      Effect.map((state) =>
        JSON.stringify(state.seen).includes("POST /auth/register 401")
          ? true
          : undefined
      )
    ),
    30
  );
  const reloaded = yield* open(waitingUrl);
  const entered = yield* amazonAdmin("/admin/enter-code", "POST");
  const connected = yield* until(
    open(waitingUrl).pipe(
      Effect.map((page) =>
        page.text.includes("is connected") ? page : undefined
      )
    ),
    30
  );
  verdict(
    "(b) a link shows the start page's form, whose POST sends to the waiting page with Amazon's code, which waits through Amazon's 401 and says connected once the code is entered",
    shown.status === 200 &&
      started.status === 302 &&
      waiting.status === 200 &&
      asked === true &&
      reloaded.text.includes("Waiting for Amazon") &&
      code === PUBLIC_CODE &&
      connected?.status === 200,
    JSON.stringify(
      {
        connected: connected && {
          status: connected.status,
          text: connected.text,
        },
        entered,
        shown: { status: shown.status, text: shown.text },
        start: { location: started.location, status: started.status },
        still_waiting_after_a_401: reloaded.status,
        waiting: { status: waiting.status, text: waiting.text },
      },
      null,
      1
    )
  );
});

/** The download's trace, and whether it finished, for the checks after it. */
interface Download {
  trace: string;
  done: boolean;
}
const download: Download = { done: false, trace: "" };

/** Whether nothing of what was looked for was found. */
const none = (found: Readonly<Record<string, number>>) =>
  Object.values(found).every((count) => count === 0);

/** (e) Observers: the two doors that carry key material refused, the control taken. */
const watching = Effect.gen(function* observing() {
  const answers = yield* observeConnect;
  verdict(
    "(e) the engine refuses observers of connect::request-secret and connect::accounts::device (NOT_OBSERVABLE) and takes the control on connect::request",
    answers.every(({ answered, expected }) => answered === expected),
    JSON.stringify(answers, null, 1)
  );
});

/** Every log of one trace, a page at a time. */
const traceLogs = (trace: string) =>
  Effect.gen(function* reading() {
    const texts: string[] = [];
    for (let offset = 0; offset < 100_000; offset += 1000) {
      const { logs } = yield* call(logsList, {
        limit: 1000,
        offset,
        trace_id: trace,
      });
      texts.push(...logs.map((each) => JSON.stringify(each)));
      if (logs.length < 1000) {
        break;
      }
    }
    return texts;
  });

const vouchersIssued = Effect.promise(async () => {
  const answer = await fetch(`${audibleStandIn}/admin/vouchers`);
  return Schema.decodeUnknownSync(
    Schema.Struct({ vouchers: Schema.Array(Schema.String) })
  )(await answer.json()).vouchers;
});

/**
 * (f) What the observers and the download's trace hold: the control saw the ordinary reads and
 * never the licence; neither it nor the trace holds the voucher, the serial or the customer id;
 * the licence went through connect::request-secret, and its voucher opened the book.
 */
const notObserved = Effect.gen(function* checking() {
  const vouchers = yield* vouchersIssued;
  const state = yield* amazonAdmin("/admin/state");
  const { serial } = Schema.decodeUnknownSync(
    Schema.Struct({ serial: Schema.String })
  )(state.registered);
  // Deliveries are asynchronous: wait for the control's library read before reading the rest.
  yield* until(
    Effect.sync(() =>
      holding(seen["connect::request"], "/1.0/library") > 0 ? true : undefined
    ),
    30
  );
  const control = seen["connect::request"];
  const logs = yield* traceLogs(download.trace);
  const secrets = {
    customer_id: CUSTOMER_ID,
    device_serial: serial,
    license_response: "license_response",
    ...Object.fromEntries(
      vouchers.map((voucher, at) => [`voucher_${at + 1}`, voucher])
    ),
  };
  const counts = (texts: readonly string[]) =>
    Object.fromEntries(
      Object.entries(secrets).map(([name, value]) => [
        name,
        holding(texts, value),
      ])
    );
  const inControl = counts(control);
  const inTrace = counts(logs);
  const paths = control.map(
    (text) => /"path":"(?<path>[^"]*)"/u.exec(text)?.groups?.path ?? "?"
  );
  const secretDoor = holding(logs, "connect::request-secret");
  verdict(
    "(f) the control saw the ordinary reads and never the licence; no observer and no log of the download's trace holds the voucher, the device's serial or the customer id; the licence went through connect::request-secret, and its voucher opened",
    control.length > 0 &&
      holding(control, "/1.0/library") > 0 &&
      holding(control, '"status":200') > 0 &&
      holding(control, "licenserequest") === 0 &&
      none(inControl) &&
      seen["connect::request-secret"].length === 0 &&
      seen["connect::accounts::device"].length === 0 &&
      download.trace !== "" &&
      logs.length > 0 &&
      none(inTrace) &&
      secretDoor > 0 &&
      vouchers.length > 0 &&
      download.done,
    JSON.stringify(
      {
        control: {
          // What a delivery carries, and how many carried the service's answer, so the counts
          // below are of answers seen, not only of requests.
          delivered: Object.keys(
            Schema.decodeUnknownSync(
              Schema.fromJsonString(
                Schema.Record(Schema.String, Schema.Unknown)
              )
            )(control[0] ?? "{}")
          ),
          with_answer: holding(control, '"status":200'),
          deliveries: control.length,
          licence_requests: holding(control, "licenserequest"),
          paths,
          secrets_found: inControl,
        },
        device_observer: seen["connect::accounts::device"].length,
        download: { ...download, vouchers_issued: vouchers.length },
        secret_observer: seen["connect::request-secret"].length,
        trace: {
          id: download.trace,
          logs: logs.length,
          logs_naming_request_secret: secretDoor,
          secrets_found: inTrace,
        },
      },
      null,
      1
    )
  );
});

/** (c) The functions, as the signed-in account. */
const useIt = Effect.gen(function* using() {
  const library = yield* call(listLibrary, { account: ACCOUNT });
  const [first] = library.items;
  const book =
    first === undefined
      ? undefined
      : yield* call(getBook, {
          account: ACCOUNT,
          asin: first.asin,
          marketplace: first.marketplace,
        });
  const membership = yield* call(getAccount, { account: ACCOUNT });
  // In a span of its own, so its trace id finds the download's wide events in the engine's logs.
  const copy =
    first === undefined
      ? undefined
      : yield* Effect.gen(function* downloading() {
          const span = yield* Effect.currentSpan;
          download.trace = span.traceId;
          return yield* call(
            downloadBook,
            {
              account: ACCOUNT,
              asin: first.asin,
              fresh: true,
              marketplace: first.marketplace,
              wait_seconds: 120,
            },
            { timeout: "180 seconds" }
          );
        }).pipe(Effect.withSpan("audible device proof: download"));
  download.done = copy?.status === "done";
  verdict(
    "(c) the library is the stand-in's, in us; a title, the membership, and a copy whose voucher opened",
    library.items.length > 0 &&
      library.items.every((item) => item.marketplace === "us") &&
      book?.owned === true &&
      membership.membership !== null &&
      copy?.status === "done",
    JSON.stringify(
      {
        book: book && {
          asin: book.asin,
          marketplace: book.marketplace,
          owned: book.owned,
          title: book.title,
        },
        copy:
          copy?.status === "done"
            ? {
                bytes: copy.bytes,
                chapters: copy.chapters.length,
                file: copy.file,
                status: copy.status,
              }
            : copy,
        library: library.items.map(({ asin, marketplace, title }) => ({
          asin,
          marketplace,
          title,
        })),
        membership,
      },
      null,
      1
    )
  );
});

/** (d) None of the device's secrets in the engine's logs or the workers' own. */
const nothingLeaked = Effect.gen(function* looking() {
  const pages: string[] = [];
  for (let offset = 0; offset < 100_000; offset += 1000) {
    const { logs } = yield* call(logsList, { limit: 1000, offset });
    pages.push(JSON.stringify(logs));
    if (logs.length < 1000) {
      break;
    }
  }
  const engineLogs = pages.join("");
  const local = workerLogs.map((path) => readFileSync(path, "utf-8")).join("");
  const found = Object.entries(SECRETS)
    .filter(([, value]) => engineLogs.includes(value) || local.includes(value))
    .map(([name]) => name);
  verdict(
    "(d) no refresh token, ADP token or device key in the engine's logs or the workers' logs",
    found.length === 0 && engineLogs.length > 0,
    JSON.stringify(
      {
        engine_log_bytes: engineLogs.length,
        found,
        worker_log_bytes: local.length,
      },
      null,
      1
    )
  );
});

await Effect.runPromise(
  Effect.all([theRow, watching, signIn, useIt, notObserved, nothingLeaked], {
    discard: true,
  }).pipe(
    Effect.provide(
      observerTargets.pipe(
        Layer.provideMerge(
          layer({
            description: "audible device sign-in proof",
            name: PROOF_WORKER,
            version: "0.0.0",
          })
        )
      )
    ),
    Effect.scoped,
    Effect.orDie
  )
);

console.log(failures === 0 ? "ALL PASS" : `${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
