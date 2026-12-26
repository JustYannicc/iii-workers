import assert from "node:assert/strict";

import { Effect, Option } from "effect";
import type { TestLayerOptions } from "iii-effect";
import { test } from "vitest";

import { NotPut, put } from "../src/contracts.ts";
import { chatMark, readNote, sha256 } from "../src/note.ts";
import { MB } from "../src/settings.ts";
import {
  attached,
  CHAT,
  layerOf,
  limited,
  oneCall,
  OTHER_CHAT,
  putAs,
  storageSays,
  world,
} from "./stand-ins.ts";

type Outcome = Awaited<ReturnType<typeof putAs>>["result"];

const reasonOf = (result: Outcome) => {
  assert.ok(result._tag === "Failure", "the call was let through");
  assert.ok(result.failure instanceof NotPut, String(result.failure));
  return result.failure.reason;
};

const answerOf = (result: Outcome) => {
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return result.success;
};

/** Why a call was refused. */
const refused = async (...given: Parameters<typeof putAs>) => {
  const { result } = await putAs(...given);
  return reasonOf(result);
};

/** What a call that went through answered. */
const handedOn = async (...given: Parameters<typeof putAs>) => {
  const { result } = await putAs(...given);
  return answerOf(result);
};

const blob = (megabytes: number) => new Uint8Array(megabytes * MB).fill(7);

test("an attachment of the calling chat lies in the bucket with its note", async () => {
  const at = world();
  const [file] = at.files;
  assert.ok(file);
  const { result } = await putAs(at);
  const answer = answerOf(result);
  assert.equal(answer.filename, "plan.pdf");
  assert.equal(answer.size, file.bytes.byteLength);
  assert.equal(answer.sha256, sha256(file.bytes));

  // Only the file is left, not the copy it arrived as.
  assert.deepEqual([...at.objects.keys()], [answer.key]);
  const object = at.objects.get(answer.key);
  assert.equal(sha256(object?.bytes ?? ""), sha256(file.bytes));
  assert.equal(object?.contentType, "application/octet-stream");
  assert.deepEqual(Option.getOrThrow(readNote(object?.metadata)), {
    at: "2026-12-26T09:00:00.000Z",
    chat: chatMark(CHAT),
    filename: "plan.pdf",
    mime: "application/pdf",
    sha256: answer.sha256,
    size: answer.size,
    source: "attachment",
    v: 1,
  });
});

test("each file gets a key of its own, under its chat", async () => {
  const at = world();
  const first = await handedOn(at);
  const second = await handedOn(at);
  assert.notEqual(first.key, second.key);
  const form = new RegExp(`^chats/${chatMark(CHAT)}/[0-9a-f-]{36}$`, "u");
  assert.match(first.key, form);
  assert.match(second.key, form);
});

test("another chat's attachment is not found, and nothing is stored", async () => {
  const at = world([attached({ session: OTHER_CHAT })]);
  assert.equal(await refused(at), "not_found");
  assert.equal(at.objects.size, 0);
  assert.deepEqual(at.asked, [{ id: "a_1", withData: false }]);
});

const NO_CHAT: readonly (readonly [
  string,
  {
    readonly metadata?: Readonly<Record<string, string>>;
    readonly options?: TestLayerOptions;
  },
])[] = [
  ["the harness without a chat", { metadata: {} }],
  ["an empty chat", { metadata: { __harness_session: "" } }],
  [
    "another worker that writes the mark",
    { options: { caller: { worker: "todoist" } } },
  ],
  ["the MCP door", { options: { caller: { worker: "mcp-server" } } }],
  ["the command line", { options: { caller: { worker: "iii-cli:call" } } }],
  ["a console page", { options: { caller: { worker: "browser:4d58c11a" } } }],
  [
    "a connection that only calls itself the harness",
    { options: { caller: { recognised: "elsewhere", worker: "harness" } } },
  ],
  [
    "the approval gate, for a client outside iii's chats",
    {
      metadata: { __approval_session: CHAT },
      options: { caller: { worker: "approval-gate" } },
    },
  ],
  [
    "the approval gate, with a chat's mark",
    { options: { caller: { worker: "approval-gate" } } },
  ],
];

test.each(NO_CHAT)(
  "%s is refused before anything is read",
  async (_who, from) => {
    const at = world();
    assert.equal(await refused(at, from), "no_chat");
    assert.deepEqual(at.asked, []);
    assert.equal(at.objects.size, 0);
  }
);

test("the gate is told never to make this call in a client's place", () => {
  assert.equal(put.callerBound, true);
});

test("a file over the limit is refused by what session-manager says, before its bytes are asked for", async () => {
  const at = world([attached({ said: { size: 2 * MB + 1 } })]);
  assert.equal(await refused(at), "too_large");
  assert.deepEqual(at.asked, [{ id: "a_1", withData: false }]);
});

test("a file of exactly the limit is taken", async () => {
  const at = world([attached({ bytes: blob(2) })]);
  const { size } = await handedOn(at);
  assert.equal(size, 2 * MB);
});

test("bytes of another size than session-manager says are refused", async () => {
  const at = world([attached({ said: { size: 5 } })]);
  assert.equal(await refused(at), "changed");
  assert.equal(at.objects.size, 0);
});

test("bytes with another checksum than session-manager says are refused", async () => {
  const at = world([attached({ said: { sha256: "0".repeat(64) } })]);
  assert.equal(await refused(at), "changed");
  assert.equal(at.objects.size, 0);
});

test("a file swapped in storage before it was read back is refused and deleted", async () => {
  const at = world();
  at.onCopied = (key) => {
    const object = at.objects.get(key);
    assert.ok(object);
    object.bytes = new TextEncoder().encode("something else");
  };
  assert.equal(await refused(at), "changed");
  assert.equal(at.objects.size, 0);
});

test("a file whose note storage did not keep is refused and deleted", async () => {
  const at = world();
  at.onCopied = (key) => {
    const object = at.objects.get(key);
    assert.ok(object);
    object.metadata = {};
  };
  assert.equal(await refused(at), "changed");
  assert.equal(at.objects.size, 0);
});

test("a file larger than a chat's space is too large, not a matter of waiting", async () => {
  const at = world([attached({ bytes: blob(2) })]);
  const { result } = await putAs(at, { limits: { maxChatMb: 1 } });
  assert.equal(reasonOf(result), "too_large");
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /larger than 1 MB/u);
});

test("a chat's space is counted over every page of the list", async () => {
  const at = world();
  at.pageSize = 1;
  const limits = { maxChatMb: 3 };
  await handedOn(at, { limits });
  await handedOn(at, { limits });
  await handedOn(at, { limits });
  assert.equal(await refused(at, { limits }), "chat_full");
});

test("a chat that used its space is refused, and another chat is not", async () => {
  const at = world([
    attached({ bytes: blob(2) }),
    attached({ bytes: blob(2), session: OTHER_CHAT }),
  ]);
  await handedOn(at);
  await handedOn(at);
  assert.equal(await refused(at), "chat_full");
  await handedOn(at, {
    metadata: { __harness_session: OTHER_CHAT },
  });
});

test("a small file counts as 1 MB, so a chat cannot fill the bucket with tiny ones", async () => {
  const at = world();
  const limits = { maxChatMb: 2 };
  await handedOn(at, { limits });
  await handedOn(at, { limits });
  assert.equal(await refused(at, { limits }), "chat_full");
});

test("a full bucket is refused, whoever filled it", async () => {
  const at = world([
    attached({ bytes: blob(2) }),
    attached({ bytes: blob(2), session: OTHER_CHAT }),
  ]);
  const limits = { maxBucketMb: 3 };
  await handedOn(at, { limits, metadata: { __harness_session: OTHER_CHAT } });
  assert.equal(await refused(at, { limits }), "bucket_full");
});

test("two calls at once do not pass a limit together", async () => {
  const at = world([attached({ bytes: blob(2) })]);
  const one = Effect.result(oneCall());
  const results = await Effect.runPromise(
    Effect.all([one, one], { concurrency: "unbounded" }).pipe(
      Effect.provide(layerOf(at, {}, limited({ maxChatMb: 3 })))
    )
  );
  assert.deepEqual(results.map(({ _tag }) => _tag).toSorted(), [
    "Failure",
    "Success",
  ]);
  assert.equal(at.objects.size, 1);
});

test("storage failing half way leaves nothing behind, and its words stay out", async () => {
  const at = world();
  const { events, result } = await putAs(at, {
    options: {
      intercept: ({ functionId }, proceed) =>
        functionId === "storage::copyObject"
          ? Effect.fail(storageSays(functionId, "PROVIDER_ERROR"))
          : proceed,
    },
  });
  assert.equal(reasonOf(result), "unavailable");
  assert.equal(at.objects.size, 0);
  assert.equal(JSON.stringify(events).includes("PROVIDER_ERROR"), false);
});

test("a bucket that does not exist is said in words", async () => {
  const { result } = await putAs(world(), {
    options: {
      intercept: ({ functionId }, proceed) =>
        functionId === "storage::listObjects"
          ? Effect.fail(storageSays(functionId, "UNKNOWN_BUCKET"))
          : proceed,
    },
  });
  assert.equal(reasonOf(result), "unavailable");
  assert.ok(result._tag === "Failure");
  assert.match(result.failure.message, /bucket .* does not exist/u);
});

test("the wide event holds neither the file's name nor the chat's id", async () => {
  const at = world([attached({ name: "my secret plan.pdf" })]);
  const { events, result } = await putAs(at);
  answerOf(result);
  const said = JSON.stringify(events);
  assert.equal(said.includes("secret plan"), false);
  assert.equal(said.includes(CHAT), false);
});
