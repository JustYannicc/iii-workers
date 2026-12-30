import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, request } from "node:http";
import {
  gunzipSync,
  gzipSync,
  zstdCompressSync,
  zstdDecompressSync,
} from "node:zlib";

import { Effect, Layer, Schema } from "effect";
import { waitFor } from "iii-effect";
import { test } from "vitest";

import { frontDoorWith } from "../src/front-door.ts";
import { hiderOf, NOT_FOR_CHAT } from "../src/not-for-chat.ts";
import { doorBeside, freePort } from "./door-fixture.ts";
import { raw } from "./limits-door-fixture.ts";
import { listen, responseOf } from "./relay-fixtures.ts";

const MOST = 8 * 1024 * 1024;

/** A row as the proxy writes it: any model it doesn't know better gets a chat model's fields. */
const row = (slug: string, instructions = "You are … <b>", shown = slug) => ({
  base_instructions: instructions,
  display_name: shown,
  shell_type: "shell_command",
  slug,
  visibility: "list",
});
const list = (...models: ReturnType<typeof row>[]) => ({ extra: 1, models });

const decodeRows = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      models: Schema.Array(
        Schema.Struct({ slug: Schema.String, visibility: Schema.String })
      ),
    })
  )
);
const hiddenIn = (body: Buffer) =>
  decodeRows(body.toString())
    .models.filter(({ visibility }) => visibility === "hide")
    .map(({ slug }) => slug);

const FOR_CHAT = [
  "claude-opus-9",
  "gemini-9-flash",
  "gemini-9-flash-lite",
  "gpt-9-luna",
  "grok-9-build",
  "imagine-9",
  "table-9",
  "prefix/gpt-9",
];
const NOT = [
  "gemini-9-flash-image",
  "gemini-9-flash-image-preview",
  "gemini-nano-banana-9",
  "gpt-image-9-flare",
  "grok-imagine-video-9-lite",
  "grok-tts",
  "grok-voice-tts-9.0",
  "tab_flash_lite_preview",
  "prefix/gpt-image-9",
];

test("picture, video, voice and editor models are hidden, chat models are not, and nothing else changes", () => {
  const code = row("code-name-9", undefined, "Gemini 9 Flash Image");
  const sent = list(...[...FOR_CHAT, ...NOT].map((slug) => row(slug)), code);
  const changed = hiderOf(NOT_FOR_CHAT)?.(
    Buffer.from(JSON.stringify(sent)),
    "",
    MOST
  );
  assert.ok(changed);
  assert.deepEqual(hiddenIn(changed), [...NOT, "code-name-9"]);
  assert.deepEqual(JSON.parse(changed.toString()), {
    ...sent,
    models: sent.models.map((model) =>
      FOR_CHAT.includes(model.slug) ? model : { ...model, visibility: "hide" }
    ),
  });
});

test.each([
  ["a", "a", true],
  ["a", "ab", false],
  ["*", "anything", true],
  ["a*", "a", true],
  ["*b", "ab", true],
  ["A*C", "abc", true],
  ["ab*ba", "aba", false],
  ["*b*b*", "ab", false],
  ["*b*b*", "abcb", true],
  ["a.c", "abc", false],
  [" a ", "a", true],
  [`${"*x".repeat(90)}*y`, "x".repeat(5000), false],
])("%s against %s", (pattern, slug, matches) => {
  const changed = hiderOf([pattern])?.(
    Buffer.from(JSON.stringify(list(row(slug)))),
    "",
    MOST
  );
  assert.equal(changed !== undefined, matches);
});

test.each<[string, Buffer | string, string]>([
  ["no JSON", "{", ""],
  ["another shape", '{"data":[]}', ""],
  ["a model without a name", '{"models":[{"visibility":"list"}]}', ""],
  ["no such model", JSON.stringify(list(row("gpt-9"))), ""],
  [
    "only what is hidden already",
    JSON.stringify(list({ ...row("gpt-image-9"), visibility: "hide" })),
    "",
  ],
  ["not what it is labelled as", "plain", "gzip"],
  ["larger than allowed", gzipSync("x".repeat(MOST + 1)), "gzip"],
])("a list that is %s stays as it is", (_what, body, encoding) => {
  assert.equal(
    hiderOf(NOT_FOR_CHAT)?.(Buffer.from(body), encoding, MOST),
    undefined
  );
});

/** Asks for the Codex list through a real front door, and says what it asked the proxy for. */
const askDoor = async (
  notForChat: readonly string[] | undefined,
  accept: string,
  path = "/v1/models?client_version=9.0.0",
  agent = "codex-tui/9.0.0"
) => {
  // As large as the real one, which is over 1 MiB.
  const rows = [...FOR_CHAT, ...NOT].map((slug) =>
    row(slug, "x".repeat(70_000))
  );
  const plain = Buffer.from(JSON.stringify(list(...rows)));
  const pack = { gzip: gzipSync, zstd: zstdCompressSync }[accept];
  const body = pack?.(plain) ?? plain;
  let asked = 0;
  const proxy = createServer((_req, res) => {
    asked += 1;
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      ...(pack && { "content-encoding": accept }),
      "content-length": body.length,
    });
    res.end(body);
  });
  const proxyPort = await listen(proxy);
  const port = await freePort();
  const layer = frontDoorWith(100).pipe(
    Layer.provide(doorBeside(port, proxyPort, [], undefined, false, notForChat))
  );
  try {
    return await Effect.runPromise(
      Effect.gen(function* ask() {
        // The door opens its listener in the background; its own segment never reaches the proxy.
        yield* waitFor(
          "the listener",
          Effect.promise(async () => {
            const answer = await raw(port, "/v1/iii").catch(() => null);
            return answer?.status === 404;
          })
        );
        const answer = yield* Effect.promise(async () => {
          // Node's own fetch would unpack the body.
          const req = request({
            headers: { "accept-encoding": accept, "user-agent": agent },
            host: "127.0.0.1",
            path,
            port,
          });
          req.end();
          const res = await responseOf(req);
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
          });
          await once(res, "end");
          return { body: Buffer.concat(chunks), headers: res.headers };
        });
        return { ...answer, asked, sent: body };
      }).pipe(Effect.provide(layer), Effect.scoped)
    );
  } finally {
    proxy.closeAllConnections();
    proxy.close();
  }
};

test.each([
  ["identity", (body: Buffer) => body],
  ["gzip", (body: Buffer) => gunzipSync(body)],
  ["zstd", (body: Buffer) => zstdDecompressSync(body)],
])(
  "without a setting the door hides them in the Codex list, also when it is %s",
  async (accept, unpack) => {
    const answer = await askDoor(undefined, accept);
    assert.deepEqual(hiddenIn(unpack(answer.body)), NOT);
    assert.equal(answer.headers["content-length"], String(answer.body.length));
    assert.equal(
      answer.headers["content-encoding"],
      accept === "identity" ? undefined : accept
    );
    assert.equal(answer.asked, 1);
  }
);

test("the setting names other models, and an empty one leaves the list alone", async () => {
  const other = await askDoor(["gpt-9-*"], "identity");
  assert.deepEqual(hiddenIn(other.body), ["gpt-9-luna"]);
  const none = await askDoor([], "gzip");
  assert.deepEqual(none.body, none.sent);
});

test("the Grok client's list and the plain one stay as they are", async () => {
  const grok = await askDoor(undefined, "identity", undefined, "grok-shell/9");
  assert.deepEqual(grok.body, grok.sent);
  const plain = await askDoor(undefined, "identity", "/v1/models");
  assert.deepEqual(plain.body, plain.sent);
});
