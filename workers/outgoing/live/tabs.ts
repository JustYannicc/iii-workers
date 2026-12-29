// The proof of outgoing's tabs on a scratch engine: iii's own session-manager and storage, and a
// stand-in for the browser that answers in its form. It says how long the search for the call that
// opened a tab takes in a long chat. How many steps that chat has is the first argument:
//
//   node --env-file=../../.env live/tabs.ts 5000
//
// Everything else is as in prove.ts: start session-manager and the worker the same way. It takes the
// names of the harness and the browser, so it runs on this worktree's scratch engine only.
import { Effect, Layer, Option, Result, Schema } from "effect";

import "../../../scripts/engine-check.ts";
import { call, implement, layer, serve } from "iii-effect";
import { deleteObject, headObject } from "iii-effect-adapters/storage";
import { defineFunction } from "iii-effect/contract";

import { put } from "../src/contracts.ts";
import type { From } from "../src/contracts.ts";
import { readNote, sha256 } from "../src/note.ts";
import {
  listDownloads,
  listTabs,
  readDownload,
  takeScreenshot,
} from "../src/stock.ts";

if (process.env.III_ALLOW_SHARED_ENGINE !== undefined) {
  console.error(
    "Refused: III_ALLOW_SHARED_ENGINE is set, and this proof connects as the agent harness."
  );
  process.exit(1);
}

const BUCKET = process.env.OUTGOING_BUCKET ?? "scratch";
const STEPS = Number(process.argv[2] ?? "300");
/** What one answer in the long chat holds: 8 KB, as a page's text or a file's does. */
const ANSWER = "x".repeat(8192);

const createSession = defineFunction({
  description: "Create a session (iii's session-manager).",
  id: "session::create",
  input: Schema.Struct({ harness: Schema.String, title: Schema.String }),
  output: Schema.Struct({
    meta: Schema.Struct({ created_at: Schema.Int }),
    session_id: Schema.String,
  }),
});
const appendMany = defineFunction({
  description: "Add messages to a session (iii's session-manager).",
  id: "session::append-many",
  input: Schema.Struct({
    messages: Schema.Array(Schema.Json),
    session_id: Schema.String,
  }),
  output: Schema.Struct({ last_entry_id: Schema.String }),
});
const forkSession = defineFunction({
  description: "Copy a session up to an entry (iii's session-manager).",
  id: "session::fork",
  input: Schema.Struct({ entry_id: Schema.String, session_id: Schema.String }),
  output: Schema.Struct({ session_id: Schema.String }),
});
const setHarness = defineFunction({
  description: "Say which harness runs a session (iii's session-manager).",
  id: "session::set-harness",
  input: Schema.Struct({ harness: Schema.String, session_id: Schema.String }),
  output: Schema.Json,
});

const failures: string[] = [];
const verdict = (name: string, holds: boolean, detail: string) => {
  console.log(`${holds ? "PASS" : "FAIL"} ${name}`);
  if (!holds) {
    failures.push(name);
    console.log(detail);
  }
};

const PICTURE = Buffer.from("a picture");
const FILE = Buffer.from("%PDF-1.7 a download");
const PAGE = "https://example.org/plan?key=1";

interface Told {
  agents_changed: boolean;
  created_ms: number;
  handoffs: readonly Schema.Json[];
}
/** What the stand-in browser says of its one tab. */
const browser: Told = { agents_changed: false, created_ms: 0, handoffs: [] };

const standIn = Layer.mergeAll(
  serve(
    implement(listTabs, () =>
      Effect.sync(() => ({
        sessions: [{ ...browser, agents: "use", session_id: "b7", url: PAGE }],
      }))
    )
  ),
  serve(
    implement(takeScreenshot, () =>
      Effect.succeed({
        content: [
          {
            data: PICTURE.toString("base64"),
            mime: "image/png",
            type: "image",
          },
        ],
        details: { session_id: "b7", url: PAGE },
      })
    )
  ),
  serve(
    implement(listDownloads, () =>
      Effect.sync(() => ({
        downloads: [
          {
            file_name: "plan.pdf",
            guid: "g-1",
            received_bytes: FILE.byteLength,
            started_ms: browser.created_ms,
            state: "completed",
            url: PAGE,
          },
        ],
      }))
    )
  ),
  serve(
    implement(readDownload, () =>
      Effect.succeed({ data: FILE.toString("base64") })
    )
  )
);

let made = 0;
/** One call of the agent, as the harness writes it. */
const calls = (name: string, payload: Schema.Json, timestamp: number) => {
  made += 1;
  const id = `call_${made}`;
  const message = {
    content: [
      {
        arguments: { description: "A step", function: name, payload },
        function_id: "agent_call",
        id,
        type: "function_call",
      },
    ],
    model: "none",
    provider: "none",
    role: "assistant",
    stop_reason: "function_call",
    timestamp,
  };
  return { id, message };
};
const answers = (
  id: string,
  name: string,
  details: Schema.Json,
  timestamp: number
) => ({
  content: [{ text: ANSWER, type: "text" }],
  details,
  function_call_id: id,
  function_id: name,
  is_error: false,
  role: "function_result",
  timestamp,
});
const says = (text: string, timestamp: number) => ({
  content: [{ text, type: "text" }],
  role: "user",
  timestamp,
});

const add = (session_id: string, messages: readonly Schema.Json[]) =>
  Effect.gen(function* adding() {
    let last = "";
    for (let from = 0; from < messages.length; from += 500) {
      ({ last_entry_id: last } = yield* call(
        appendMany,
        { messages: messages.slice(from, from + 500), session_id },
        { timeout: "60 seconds" }
      ));
    }
    return last;
  });

/** A chat whose agent opened b7 in its first step. */
const chatWithTab = Effect.gen(function* opening() {
  const { meta, session_id } = yield* call(createSession, {
    harness: "iii",
    title: "tabs",
  });
  const at = meta.created_at;
  const opened = calls("browser::sessions::start", { url: PAGE }, at + 100);
  browser.created_ms = at + 200;
  browser.agents_changed = false;
  const last = yield* add(session_id, [
    says("Open the page", at + 50),
    opened.message,
    answers(
      opened.id,
      "browser::sessions::start",
      { session_id: "b7", url: PAGE },
      at + 300
    ),
  ]);
  return { at, last, session_id };
});

const asked = (session_id: string, from: From, timestamp: number) =>
  Effect.gen(function* asking() {
    yield* add(session_id, [calls(put.id, { from }, timestamp).message]);
    const started = Date.now();
    const result = yield* Effect.result(
      call(
        put,
        { from },
        {
          metadata: { __harness_session: session_id },
          timeout: "120 seconds",
        }
      )
    );
    return { result, took: Date.now() - started };
  });
type Asked = Effect.Success<ReturnType<typeof asked>>["result"];

const reasonOf = (result: Asked) => {
  if (Result.isSuccess(result)) {
    return "went through";
  }
  return result.failure._tag === "NotPut"
    ? result.failure.reason
    : `${result.failure._tag} ${result.failure.code}`;
};

const picture: From = { screenshot: { tab: "b7" } };
const download: From = { download: { guid: "g-1", tab: "b7" } };

const handedOn = (
  what: string,
  result: Asked,
  bytes: Uint8Array,
  source: string
) =>
  Effect.gen(function* checking() {
    if (Result.isFailure(result)) {
      verdict(what, false, reasonOf(result));
      return;
    }
    const { key, sha256: digest } = result.success;
    const head = yield* call(headObject, { bucket: BUCKET, key });
    const note = Option.getOrUndefined(readNote(head.metadata));
    verdict(
      what,
      digest === sha256(bytes) &&
        note?.page === "example.org/plan" &&
        note.source === source,
      JSON.stringify({ note, result: result.success })
    );
    yield* call(deleteObject, { bucket: BUCKET, key });
  });

const refusedAs = (what: string, result: Asked, reason: string) => {
  verdict(what, reasonOf(result) === reason, reasonOf(result));
};

const small = Effect.gen(function* proving() {
  const { at, last, session_id } = yield* chatWithTab;
  const shot = yield* asked(session_id, picture, at + 1000);
  yield* handedOn(
    "a picture of the agent's own tab is handed on with its page",
    shot.result,
    PICTURE,
    "screenshot"
  );
  const loaded = yield* asked(session_id, download, at + 1100);
  yield* handedOn(
    "a download in the agent's own tab is handed on with its page",
    loaded.result,
    FILE,
    "download"
  );

  const fork = yield* call(forkSession, { entry_id: last, session_id });
  yield* call(setHarness, { harness: "iii", session_id: fork.session_id });
  const inFork = yield* asked(fork.session_id, picture, Date.now());
  refusedAs(
    "a fork does not get the first chat's tab",
    inFork.result,
    "not_its_tab"
  );

  browser.created_ms = at + 5000;
  const again = yield* asked(session_id, picture, at + 6000);
  refusedAs(
    "another tab that got the same number later is refused",
    again.result,
    "not_its_tab"
  );
  browser.created_ms = at + 200;
  browser.handoffs = [{ handoff_id: "h-1", instructions: "Sign in" }];
  const waiting = yield* asked(session_id, picture, at + 6050);
  refusedAs(
    "a tab that waits for the person is refused",
    waiting.result,
    "unavailable"
  );
  browser.handoffs = [];
  browser.agents_changed = true;
  const taken = yield* asked(session_id, picture, at + 6100);
  refusedAs(
    "a tab the person decided about is refused",
    taken.result,
    "not_its_tab"
  );
});

/** The longest search: the tab was opened first, and many steps came after it. */
const long = (what: string, stepAt: (at: number) => readonly Schema.Json[]) =>
  Effect.gen(function* searching() {
    const { at, session_id } = yield* chatWithTab;
    const steps = Array.from({ length: STEPS }, (_, step) =>
      stepAt(at + 1000 + step * 10)
    ).flat();
    yield* add(session_id, steps);
    const end = at + 1000 + STEPS * 10;
    const first = yield* asked(session_id, picture, end);
    yield* handedOn(
      `found behind ${what}`,
      first.result,
      PICTURE,
      "screenshot"
    );
    const second = yield* asked(session_id, picture, end + 10);
    console.log(
      `     ${what}, ${steps.length} messages: ${first.took} ms, again ${second.took} ms`
    );
    // The same chat with a tab opened a moment ago: what of that time is not the search.
    const fresh = calls("browser::sessions::start", { url: PAGE }, end + 100);
    yield* add(session_id, [
      says("Once more", end + 90),
      fresh.message,
      answers(
        fresh.id,
        "browser::sessions::start",
        { session_id: "b7", url: PAGE },
        end + 300
      ),
      says("And send it", end + 310),
    ]);
    browser.created_ms = end + 200;
    const near = yield* asked(session_id, picture, end + 400);
    console.log(
      `     ${what}, tab opened just now: ${near.took} ms, ${reasonOf(near.result)}`
    );
  });

const oneCall = (at: number) => {
  const { id, message } = calls("web::fetch", { url: PAGE }, at);
  return [message, answers(id, "web::fetch", { ok: true }, at + 5)];
};

const connectAs = (name: string) =>
  layer({ description: "The proof of outgoing.", name, version: "0.0.0" });

await Effect.runPromise(
  Effect.gen(function* all() {
    yield* small;
    yield* long(`${STEPS} calls in one turn`, oneCall);
    yield* long(`${STEPS} questions with a call each`, (at) => [
      says("Go on", at - 1),
      ...oneCall(at),
    ]);
  }).pipe(
    Effect.provide(
      Layer.merge(
        connectAs("harness"),
        standIn.pipe(Layer.provide(connectAs("browser")))
      )
    )
  )
);
console.log(failures.length === 0 ? "ALL PASS" : `${failures.length} FAILED`);
// The functions served as the browser would keep the process running.
process.exit(failures.length === 0 ? 0 : 1);
