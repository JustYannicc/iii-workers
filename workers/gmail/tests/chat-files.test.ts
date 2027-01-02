// A draft uses only files of the chat the harness is calling for. No Gmail request before that.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import {
  createDraft,
  describeSendDraft,
  getDraft,
  InvalidMessage,
  TooLarge,
  updateDraft,
} from "../src/contracts.ts";
import { lineOf, untyped } from "./approvals.ts";
import { SESSION } from "./gate.ts";
import { gmail, ok } from "./harness.ts";
import { gmailWith, PLAIN } from "./written-drafts.ts";

const CONNECTION = "harness-connection";
const metadata = { __harness_session: SESSION, __test_connection: CONNECTION };
const bytes = Buffer.from("Confidential file content\0\u00FF", "latin1");
const sha = (file: Buffer) => createHash("sha256").update(file).digest("hex");
const reference = { attachment_id: "a_own_file", sha256: sha(bytes) };
const inline = {
  data: bytes.toString("base64"),
  filename: "confidential.pdf",
  mime_type: "application/pdf",
};
const other = { data: "YQ==", filename: "extra.txt", mime_type: "text/plain" };
const message = { body: "Here", to: ["ada@example.com"] };
const query = Schema.decodeUnknownSync(
  Schema.Struct({
    attachment_id: Schema.String,
    include_data: Schema.Boolean,
    session_id: Schema.String,
  })
);
const written = Schema.decodeUnknownSync(
  Schema.Struct({
    message: Schema.Struct({ raw: Schema.String }),
  })
);

interface Store {
  readonly session?: string;
  readonly registered?: string;
  readonly namespace?: string;
  readonly file?: Buffer;
  readonly size?: number;
  readonly gone?: boolean;
  readonly changed?: boolean;
  readonly missingData?: boolean;
  readonly wrongId?: boolean;
  readonly mime?: string;
  readonly differentOnRead?: boolean;
}

const withStore = (store: Store = {}) => {
  const file = store.file ?? bytes;
  const reads: ReturnType<typeof query>[] = [];
  const old = gmailWith(PLAIN);
  const worker = gmail((sent) => ok(old(sent)), {
    maxMessageMegabytes: 1,
    intercept: ({ functionId, payload }, proceed) => {
      if (functionId === "engine::workers::info") {
        assert.deepEqual(payload, { name: "harness", namespace: "default" });
        return Effect.succeed({
          functions: [{ function_id: store.registered ?? "harness::send" }],
          worker: { id: CONNECTION, namespace: store.namespace ?? "default" },
        });
      }
      if (functionId !== "session::get-attachment") {
        return proceed;
      }
      const read = query(payload);
      reads.push(read);
      if (
        store.gone === true ||
        read.session_id !== SESSION ||
        read.attachment_id !== reference.attachment_id
      ) {
        return Effect.succeed(null);
      }
      const content = store.changed === true ? Buffer.alloc(file.length) : file;
      return Effect.succeed({
        attachment: {
          attachment_id:
            store.wrongId === true ? "a_other" : read.attachment_id,
          mime: store.mime ?? inline.mime_type,
          name:
            store.differentOnRead === true && read.include_data
              ? "renamed.pdf"
              : inline.filename,
          session_id: store.session ?? SESSION,
          sha256: sha(file),
          size: store.size ?? file.length,
        },
        data:
          read.include_data && store.missingData !== true
            ? content.toString("base64")
            : null,
      });
    },
  });
  return { ...worker, reads };
};

const noDetails = (text: string) => {
  for (const privatePart of [
    reference.attachment_id,
    reference.sha256,
    inline.filename,
    inline.data,
    "Confidential file content",
  ]) {
    assert.ok(!text.includes(privatePart));
  }
};

const write = async (
  update: boolean,
  attachments: NonNullable<typeof createDraft.input.Type.attachments>
) => {
  const { run, sent, reads, eventOf } = withStore();
  const input = { ...message, attachments };
  const result = update
    ? await run(call(updateDraft, { ...input, id: "r1" }, { metadata }))
    : await run(call(createDraft, input, { metadata }));
  assert.equal(result._tag, "Success", JSON.stringify(result));
  const request = sent.at(-1);
  assert.equal(request?.method, update ? "PUT" : "POST");
  const raw = Buffer.from(
    written(request?.body).message.raw,
    "base64url"
  ).toString("latin1");
  noDetails(
    JSON.stringify(await eventOf(update ? updateDraft.id : createDraft.id))
  );
  return { raw, reads };
};

// Each MIME writer draws a fresh random boundary, even for two identical calls.
const normalized = (raw: string) =>
  raw.replaceAll(/[=]_[a-f0-9]{24}/gu, "=_boundary");

test.each([false, true])(
  "id and data make the same draft, including a second file (update %s)",
  async (update) => {
    const byId = await write(update, [reference, other]);
    const byData = await write(update, [inline, other]);
    assert.deepEqual(byData.reads, []);
    assert.deepEqual(
      byId.reads,
      [false, true].map((include_data) => ({
        attachment_id: reference.attachment_id,
        include_data,
        session_id: SESSION,
      }))
    );
    assert.equal(normalized(byId.raw), normalized(byData.raw));
    assert.ok(byId.raw.includes(inline.data));
    assert.ok(byId.raw.includes("Content-Type: application/pdf;"));
    const { run } = gmail((sent) => ok(gmailWith(byId.raw)(sent)));
    const read = await run(call(getDraft, { id: "r1" }));
    assert.ok(read._tag === "Success" && read.success.sendable);
    const mail = read.success.sendable;
    assert.deepEqual(mail.files, [
      `${inline.filename} (${bytes.length} bytes)`,
      "extra.txt (1 byte)",
    ]);
    assert.match(
      await lineOf(describeSendDraft, { ...mail, id: "r1" }),
      /confidential\.pdf/u
    );
  }
);

const refused = async (
  store: Store,
  attachments: NonNullable<typeof createDraft.input.Type.attachments>,
  stamp: Record<string, string> = metadata
) => {
  const { run, sent, reads } = withStore(store);
  const input = { attachments, reply_to_message_id: "m1" };
  const create = await run(call(createDraft, input, { metadata: stamp }));
  const update = await run(
    call(updateDraft, { ...input, id: "r1" }, { metadata: stamp })
  );
  assert.deepEqual(sent, []);
  assert.ok(create._tag === "Failure" && update._tag === "Failure");
  noDetails(JSON.stringify([create.failure, update.failure]));
  assert.equal(create.failure._tag, update.failure._tag);
  return { failure: create.failure, reads };
};

test.each([
  [
    "another connection with the same worker name",
    { ...metadata, __test_connection: "elsewhere" },
    {},
  ],
  [
    "a connection without the function",
    metadata,
    { registered: "harness::other" },
  ],
  ["a worker in another namespace", metadata, { namespace: "other" }],
  ["no session", { __test_connection: CONNECTION }, {}],
] as const)("no chat read for %s", async (_, stamp, store) => {
  const { failure, reads } = await refused(store, [reference], stamp);
  assert.ok(failure instanceof InvalidMessage);
  assert.match(failure.reason, /give the file as data/u);
  assert.deepEqual(reads, []);
});

test.each([
  ["a different checksum", {}, { ...reference, sha256: "0".repeat(64) }],
  [
    "changed bytes with the expected stored checksum",
    { changed: true },
    reference,
  ],
  ["another chat", { session: "s_elsewhere" }, reference],
  ["another id", { wrongId: true }, reference],
  ["a new name on the second read", { differentOnRead: true }, reference],
  ["an invalid MIME type", { mime: "bad type" }, reference],
  ["a missing file", { gone: true }, reference],
  ["missing bytes", { missingData: true }, reference],
] as const)("refuses %s before even reading Gmail", async (_, store, entry) => {
  const { failure } = await refused(store, [other, entry]);
  assert.ok(failure instanceof InvalidMessage);
});

test("a file beyond the session store's whole-file limit is never fetched", async () => {
  const { failure, reads } = await refused({ size: 47 * 1024 * 1024 + 1 }, [
    reference,
  ]);
  assert.ok(failure instanceof InvalidMessage);
  assert.deepEqual(
    reads.map((read) => read.include_data),
    [false, false]
  );
});

test("the encoded files together exceed the limit even though each fits", async () => {
  const file = Buffer.alloc(400_000, 7);
  const { failure, reads } = await refused({ file }, [
    { ...inline, data: file.toString("base64") },
    { ...reference, sha256: sha(file) },
  ]);
  assert.ok(failure instanceof TooLarge);
  assert.equal(failure.most, 1_000_000);
  assert.deepEqual(
    reads.map((read) => read.include_data),
    [false, false]
  );
});

test.each([
  { ...reference, ...inline },
  { ...reference, filename: "rename.txt" },
  { ...reference, mime_type: "text/plain" },
  { ...inline, attachment_id: "a_extra" },
])("one entry cannot mix the two forms %#", async (entry) => {
  const { run, sent, reads } = withStore();
  const input = { attachments: [entry] };
  const create = await run(call(untyped(createDraft), input, { metadata }));
  const update = await run(
    call(untyped(updateDraft), { ...input, id: "r1" }, { metadata })
  );
  assert.equal(create._tag, "Failure");
  assert.equal(update._tag, "Failure");
  assert.deepEqual(sent, []);
  assert.deepEqual(reads, []);
  noDetails(JSON.stringify([create, update]));
});
