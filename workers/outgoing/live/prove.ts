// The proof of outgoing on a scratch engine, with iii's own session-manager and storage:
//
//   pnpm engine --with session-manager
//   cd workers/outgoing
//   OUTGOING_BUCKET=scratch node --import ../../scripts/engine-check.ts --env-file=../../.env src/index.ts &
//   node --env-file=../../.env live/prove.ts
//
// It connects as the agent harness does, which is how a chat's call arrives, and as another worker.
// It makes a few chats, attaches files, writes the agent's calls into the chats' records, hands them on, and then does what a sender does: reads the
// note, reads the bytes in ranges, compares, deletes. The files are made up here. It leaves its
// chats behind, and it takes the harness's name, so it runs on this worktree's scratch engine only:
// the first import refuses any other, and the allowance for a shared engine does not count here.
import { randomBytes } from "node:crypto";

import "../../../scripts/engine-check.ts";
import { Effect, Option, Result, Schema } from "effect";
import { call, layer } from "iii-effect";
import { deleteObject, headObject } from "iii-effect-adapters/storage";
import { defineFunction } from "iii-effect/contract";

import { put } from "../src/contracts.ts";
import { chatMark, readNote, sha256 } from "../src/note.ts";
import { MB } from "../src/settings.ts";

if (process.env.III_ALLOW_SHARED_ENGINE !== undefined) {
  console.error(
    "Refused: III_ALLOW_SHARED_ENGINE is set, and this proof connects as the agent harness."
  );
  process.exit(1);
}

const BUCKET = process.env.OUTGOING_BUCKET ?? "scratch";
const RANGE = 8 * MB;

const createSession = defineFunction({
  description: "Create a session (iii's session-manager).",
  id: "session::create",
  input: Schema.Struct({ harness: Schema.String, title: Schema.String }),
  output: Schema.Struct({ session_id: Schema.String }),
});
const appendMessage = defineFunction({
  description: "Add a message to a session (iii's session-manager).",
  id: "session::append",
  input: Schema.Struct({ message: Schema.Json, session_id: Schema.String }),
  output: Schema.Struct({ entry_id: Schema.String }),
});
const putAttachment = defineFunction({
  description: "Attach a file (iii's session-manager).",
  id: "session::put-attachment",
  input: Schema.Struct({
    data: Schema.String,
    mime: Schema.String,
    name: Schema.String,
    session_id: Schema.String,
  }),
  output: Schema.Struct({
    attachment: Schema.Struct({ attachment_id: Schema.String }),
  }),
});
const getObject = defineFunction({
  description: "A range of an object (iii's storage worker).",
  id: "storage::getObject",
  input: Schema.Struct({
    bucket: Schema.String,
    key: Schema.String,
    length: Schema.Int,
    offset: Schema.Int,
  }),
  output: Schema.Struct({ body_base64: Schema.String }),
});

const failures: string[] = [];
const verdict = (name: string, holds: boolean, detail: string) => {
  console.log(`${holds ? "PASS" : "FAIL"} ${name}`);
  if (!holds) {
    failures.push(name);
    console.log(detail);
  }
};

const handOn = (attachment: string, session: string | undefined) =>
  Effect.result(
    call(
      put,
      { from: { attachment } },
      {
        metadata: session === undefined ? {} : { __harness_session: session },
        timeout: "60 seconds",
      }
    )
  );

const reasonOf = (result: Effect.Success<ReturnType<typeof handOn>>) => {
  if (Result.isSuccess(result)) {
    return "went through";
  }
  return result.failure._tag === "NotPut"
    ? result.failure.reason
    : `${result.failure._tag} ${result.failure.code}`;
};

const attach = (session_id: string, name: string, bytes: Uint8Array) =>
  call(
    putAttachment,
    {
      data: Buffer.from(bytes).toString("base64"),
      mime: "application/pdf",
      name,
      session_id,
    },
    { timeout: "60 seconds" }
  ).pipe(Effect.map(({ attachment }) => attachment.attachment_id));

/** The agent's call in the chat's record, as the harness writes it down before it makes it. */
const writeDown = (session_id: string, attachment: string) =>
  call(appendMessage, {
    message: {
      content: [
        {
          arguments: {
            description: "Hand on the file",
            function: put.id,
            payload: { from: { attachment } },
          },
          function_id: "agent_call",
          id: `call_${attachment}`,
          type: "function_call",
        },
      ],
      model: "none",
      provider: "none",
      role: "assistant",
      stop_reason: "function_call",
      timestamp: Date.now(),
    },
    session_id,
  });

/** The bytes as a sender reads them. */
const readWhole = (key: string, size: number) =>
  Effect.gen(function* reading() {
    const parts: Buffer[] = [];
    for (let offset = 0; offset < size; offset += RANGE) {
      const { body_base64 } = yield* call(getObject, {
        bucket: BUCKET,
        key,
        length: RANGE,
        offset,
      });
      parts.push(Buffer.from(body_base64, "base64"));
    }
    return Buffer.concat(parts);
  });

const roundTrip = (what: string, name: string, bytes: Uint8Array) =>
  Effect.gen(function* handing() {
    const { session_id } = yield* call(createSession, {
      harness: "iii",
      title: "proof",
    });
    const id = yield* attach(session_id, name, bytes);
    yield* writeDown(session_id, id);
    const started = Date.now();
    const result = yield* handOn(id, session_id);
    console.log(`     ${what}: ${Date.now() - started} ms`);
    if (Result.isFailure(result)) {
      verdict(`${what} is handed on`, false, reasonOf(result));
      return;
    }
    const { filename, key, size, sha256: digest } = result.success;
    const head = yield* call(headObject, { bucket: BUCKET, key });
    const note = Option.getOrUndefined(readNote(head.metadata));
    verdict(
      `${what} is handed on, its note says whose it is and what`,
      digest === sha256(bytes) &&
        size === bytes.byteLength &&
        filename === name &&
        head.content_type === "application/octet-stream" &&
        note?.chat === chatMark(session_id) &&
        note.sha256 === digest &&
        note.size === size &&
        note.filename === name,
      JSON.stringify({ head, note, result: result.success })
    );
    const read = yield* readWhole(key, size);
    verdict(
      `${what} reads back whole in ranges`,
      sha256(read) === digest,
      `${read.byteLength} bytes of ${size}`
    );
    const { deleted } = yield* call(deleteObject, { bucket: BUCKET, key });
    verdict(`${what} is deleted by its sender`, deleted, "it was not there");
  });

const asHarness = Effect.gen(function* proving() {
  yield* roundTrip(
    "a small file",
    "Übersicht „Plan“ 計画.pdf",
    new TextEncoder().encode("%PDF-1.7 the plan")
  );
  yield* roundTrip("a file of 45 MB", "large.pdf", randomBytes(45 * MB));

  const mine = yield* call(createSession, {
    harness: "iii",
    title: "mine",
  });
  const other = yield* call(createSession, {
    harness: "iii",
    title: "other",
  });
  const theirs = yield* attach(
    other.session_id,
    "theirs.pdf",
    new TextEncoder().encode("theirs")
  );
  const unasked = yield* handOn(theirs, other.session_id);
  verdict(
    "a call in the chat's name that its record does not hold is refused",
    reasonOf(unasked) === "no_chat",
    reasonOf(unasked)
  );
  yield* writeDown(mine.session_id, theirs);
  const across = yield* handOn(theirs, mine.session_id);
  verdict(
    "another chat's file is not found",
    reasonOf(across) === "not_found",
    reasonOf(across)
  );
  const nobody = yield* handOn(theirs, undefined);
  verdict(
    "the harness without a chat is refused",
    reasonOf(nobody) === "no_chat",
    reasonOf(nobody)
  );
  const large = yield* attach(
    mine.session_id,
    "larger.pdf",
    randomBytes(45 * MB + 1)
  );
  yield* writeDown(mine.session_id, large);
  const over = yield* handOn(large, mine.session_id);
  verdict(
    "a file over the limit is refused",
    reasonOf(over) === "too_large",
    reasonOf(over)
  );
  const elsewhere = yield* call(createSession, {
    harness: "another-harness",
    title: "elsewhere",
  });
  const foreign = yield* attach(
    elsewhere.session_id,
    "foreign.pdf",
    new TextEncoder().encode("foreign")
  );
  yield* writeDown(elsewhere.session_id, foreign);
  const run = yield* handOn(foreign, elsewhere.session_id);
  verdict(
    "a chat that another harness runs is refused",
    reasonOf(run) === "no_chat",
    reasonOf(run)
  );
  // Open in its own chat from here on, so only the caller's name is left to refuse it by.
  yield* writeDown(other.session_id, theirs);
  return { session: other.session_id, theirs };
});

const connectAs = (name: string) =>
  layer({ description: "The proof of outgoing.", name, version: "0.0.0" });

const { session, theirs } = await Effect.runPromise(
  asHarness.pipe(Effect.provide(connectAs("harness")))
);
const forged = await Effect.runPromise(
  handOn(theirs, session).pipe(Effect.provide(connectAs("some-worker")))
);
verdict(
  "another worker that writes the chat's mark is refused",
  reasonOf(forged) === "no_chat",
  reasonOf(forged)
);
console.log(failures.length === 0 ? "ALL PASS" : `${failures.length} FAILED`);
process.exitCode = failures.length === 0 ? 0 : 1;
