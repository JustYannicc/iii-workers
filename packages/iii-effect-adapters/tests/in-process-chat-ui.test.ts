// effect/chat, effect/reactivity's Atom and effect/ui inside served handlers, on testLayer: a post
// through Chat to the in-memory adapter, a webhook route of SlackChat.layerWebhook's shape behind
// serveHttpRouter, an AtomRegistry shared by invocations, and a page rendered to HTML on the server.
import assert from "node:assert/strict";
import { test } from "node:test";

import { NodeCrypto } from "@effect/platform-node";
import { Effect, Layer, Result, Schema } from "effect";
import {
  Chat,
  ChatEvent,
  ChatHandler,
  ChatTest,
  ChatThread,
} from "effect/chat";
import { Mac } from "effect/crypto";
import { Hex } from "effect/encoding";
import { HttpRouter, HttpServerResponse } from "effect/http";
import { Atom, AtomRegistry } from "effect/reactivity";
import { Head } from "effect/ui";
import { Html, HtmlServer } from "effect/ui/html";
import { call, defineFunction, implement, serve } from "iii-effect";
import { InputStream } from "iii-sdk";

import { HttpReply, HttpRequest, serveHttpRouter } from "../src/http-api.ts";
import { testWorker } from "./support/test-worker.ts";

// --- effect/chat: posting is the adapter's business; the handler only needs `Chat`.

const post = defineFunction({
  description: "Posts a message to a chat thread.",
  id: "chatui::post",
  input: Schema.Struct({ text: Schema.String, thread: ChatThread.ChatThread }),
  output: Schema.Struct({ id: Schema.String }),
});

const postLive = implement(post, ({ text, thread }) =>
  Effect.gen(function* postMessage() {
    const chat = yield* Chat.Chat;
    const posted = yield* Effect.orDie(chat.post(thread, { markdown: text }));
    return { id: posted.id };
  })
);

await test("effect/chat: a served handler posts through Chat to the in-memory adapter", async () => {
  const { id, messages } = await Effect.runPromise(
    Effect.gen(function* postAndRead() {
      const fake = yield* ChatTest.ChatTest;
      const thread = yield* fake.makeThread();
      const posted = yield* call(post, { text: "deployed", thread });
      const stored = yield* fake.messages(thread);
      return {
        id: posted.id,
        messages: stored.map((message) => ({
          id: message.id,
          text: message.text,
        })),
      };
    }).pipe(
      Effect.provide(
        serve(postLive).pipe(
          Layer.provideMerge(ChatTest.layer()),
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.deepEqual(messages, [{ id, text: "deployed" }]);
});

// --- A webhook built as SlackChat.layerWebhook is (@effect/chat-slack 4.2.1): `HttpRouter.use`,
// one POST route reading the raw body, a `Mac` check, each event handed to `ChatHandler`.

const SIGNING = new TextEncoder().encode("chat-signing-secret");
const PATH = "/chat/events";

const webhookLayer = HttpRouter.use((router) =>
  Effect.gen(function* mountWebhook() {
    const handler = yield* ChatHandler.ChatHandler;
    const fake = yield* ChatTest.ChatTest;
    const mac = yield* Mac.Mac;
    const key = yield* Effect.orDie(Mac.key(Mac.hmacSha256, SIGNING));
    yield* router.add("POST", PATH, (request) =>
      Effect.gen(function* onEvent() {
        const raw = new Uint8Array(yield* Effect.orDie(request.arrayBuffer));
        const tag = Hex.decode(request.headers["x-signature"] ?? "");
        const valid =
          Result.isSuccess(tag) &&
          (yield* Effect.orDie(mac.verify(key, tag.success, raw)));
        if (!valid) {
          return HttpServerResponse.empty({ status: 401 });
        }
        const body = Schema.decodeUnknownSync(
          Schema.fromJsonString(
            Schema.Struct({
              text: Schema.String,
              thread: ChatThread.ChatThread,
            })
          )
        )(new TextDecoder().decode(raw));
        const event = yield* fake.userPosts(body.thread, { text: body.text });
        yield* Effect.orDie(handler.handle(event));
        return HttpServerResponse.empty({ status: 200 });
      })
    );
  })
);

const route = defineFunction({
  description: "The chat platform's event webhook.",
  id: "chatui::events",
  input: HttpRequest,
  output: HttpReply,
});

await test("effect/chat: a webhook of SlackChat.layerWebhook's shape mounts behind serveHttpRouter", async () => {
  const received: string[] = [];
  const chatHandler = ChatHandler.layer((event) =>
    Effect.sync(() => {
      if (event._tag === "MessageCreated") {
        received.push(event.message.text);
      }
      received.push(ChatEvent.dedupeKey(event));
    })
  );
  const send = (raw: string, signature: string) =>
    call(route, {
      body: null,
      headers: { "content-type": "application/json", "x-signature": signature },
      method: "POST",
      path: PATH,
      path_params: {},
      query_params: {},
      request_body: InputStream.from(raw),
    });
  const statuses = await Effect.runPromise(
    Effect.gen(function* deliver() {
      const fake = yield* ChatTest.ChatTest;
      const thread = yield* fake.makeThread();
      const raw = JSON.stringify({ text: "hi bot", thread });
      const key = yield* Mac.key(Mac.hmacSha256, SIGNING);
      const signature = Hex.encode(
        yield* (yield* Mac.Mac).sign(key, new TextEncoder().encode(raw))
      );
      const good = yield* send(raw, signature);
      const forged = yield* send(raw.replace("hi", "yo"), signature);
      return [good?.status_code, forged?.status_code];
    }).pipe(
      Effect.provide(
        serveHttpRouter(webhookLayer, [
          {
            description: "",
            id: route.id,
            input: HttpRequest,
            method: "POST",
            path: PATH,
          },
        ]).pipe(
          Layer.provide(chatHandler),
          Layer.provideMerge(
            Layer.mergeAll(ChatTest.layer(), NodeCrypto.layerMac)
          ),
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.deepEqual(statuses, [200, 401]);
  assert.equal(received[0], "hi bot");
  assert.equal(
    received.length,
    2,
    "the forged event never reached the handler"
  );
});

// --- effect/reactivity: an AtomRegistry built in a layer, shared by every invocation, no render loop.

const count = Atom.make(0).pipe(Atom.keepAlive);
const doubled = count.pipe(Atom.map((value) => value * 2));

const bump = defineFunction({
  description: "Adds one to a counter held in an Atom.",
  id: "chatui::bump",
  input: Schema.Struct({}),
  output: Schema.Struct({ count: Schema.Int, doubled: Schema.Int }),
});

const bumpLive = implement(bump, () =>
  Effect.gen(function* bumpCount() {
    const registry = yield* AtomRegistry.AtomRegistry;
    registry.set(count, registry.get(count) + 1);
    return { count: registry.get(count), doubled: registry.get(doubled) };
  })
);

await test("effect/reactivity: an AtomRegistry in the worker's layer is shared by invocations", async () => {
  const seen: number[] = [];
  const answers = await Effect.runPromise(
    Effect.gen(function* bumpThrice() {
      const registry = yield* AtomRegistry.AtomRegistry;
      const stop = registry.subscribe(doubled, (value) => {
        seen.push(value);
      });
      const results = [
        yield* call(bump, {}),
        yield* call(bump, {}),
        yield* call(bump, {}),
      ];
      stop();
      return results;
    }).pipe(
      Effect.provide(
        serve(bumpLive).pipe(
          Layer.provideMerge(AtomRegistry.layer),
          Layer.provideMerge(testWorker())
        )
      )
    )
  );
  assert.deepEqual(answers, [
    { count: 1, doubled: 2 },
    { count: 2, doubled: 4 },
    { count: 3, doubled: 6 },
  ]);
  assert.deepEqual(seen, [2, 4, 6]);
});

// --- effect/ui: a component rendered to HTML on the server; no DOM and no render loop.

const Page = Html.component({
  message: Schema.Never,
  model: Schema.Struct({}),
  name: "Page",
  props: Schema.Struct({ title: Schema.String }),
}).make({
  head: ({ props }) => [Head.title(props.title)],
  init: () => ({}),
  update: ($) => $.model,
  view: (h) => h.h1(h.props.title),
});

const render = defineFunction({
  description: "Renders a page to HTML.",
  id: "chatui::render",
  input: Schema.Struct({ title: Schema.String }),
  output: Schema.Struct({ head: Schema.String, html: Schema.String }),
});

const renderLive = implement(render, ({ title }) =>
  Effect.map(HtmlServer.renderToHtml(Page, { title }), ({ head, html }) => ({
    head,
    html,
  }))
);

await test("effect/ui: HtmlServer.renderToHtml renders a component inside a handler", async () => {
  const page = await Effect.runPromise(
    call(render, { title: "Orders <today>" }).pipe(
      Effect.provide(serve(renderLive).pipe(Layer.provideMerge(testWorker())))
    )
  );
  assert.match(page.html, /<h1[^>]*>Orders &lt;today&gt;<\/h1>/u);
  assert.match(page.head, /<title[^>]*>Orders &lt;today&gt;<\/title>/u);
});
