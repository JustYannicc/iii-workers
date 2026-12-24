// Views: the metadata a contract's view becomes, `<worker>::ui-read`, and the helper script a view
// gets, driven the way an MCP host drives it.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import vm from "node:vm";

import { Duration, Effect, Exit, Layer, Schema, Stream } from "effect";
import { initLoggerLayer, loggerLayer } from "evlog/effect";
import { test } from "vitest";

import { FAILURE_DETAIL_SUFFIX } from "../src/failure-detail-contract.ts";
import { setFailureWireModeForTests } from "../src/failure-wire-mode.ts";
import {
  CallFailed,
  call,
  defineFunction,
  implement,
  keysGuarded,
  NoSuchView,
  serve,
  testLayer,
  viewFiles,
  viewReader,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";
import { fromClient } from "../src/sdk-client.ts";
import { IIIWorker as Worker } from "../src/service.ts";
import type { ViewWindow } from "../src/view-client.ts";
import { withViewClient } from "../src/view.ts";
import { guarded } from "./events.ts";
import { fakeSdk } from "./fake-sdk.ts";

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Object.entries(value).find(([name]) => name === key)?.[1]
    : undefined;

const FIXTURES = new URL("fixtures/views/", import.meta.url);
const Text = Schema.Struct({ text: Schema.String });

const show = defineFunction({
  description: "Shows a board.",
  id: "test::show",
  input: Text,
  output: Text,
  readOnly: true,
  view: { name: "board", prefersBorder: true },
});
const save = defineFunction({
  description: "Saves the board; only its view calls it.",
  id: "test::save",
  input: Text,
  output: Text,
  visibility: ["app"],
});
const plain = defineFunction({
  description: "Has nothing to do with views.",
  id: "test::plain",
  input: Text,
  output: Text,
});
const hook = defineFunction({
  description: "Plumbing an observer calls.",
  id: "test::hook",
  input: Text,
  internal: true,
  output: Text,
});
const spends = defineFunction({
  approvalDescribe: "test::spends::describe",
  description: "Spends something; approval-gate can describe a call of it.",
  onBehalf: "spends",
  id: "test::spends",
  input: Text,
  output: Text,
});
const backendSend = defineFunction({
  approvalDescribe: "test::backend-send::describe",
  approvedBy: "hub::send",
  description: "A backend's send; its hub asks the person.",
  id: "test::backend-send",
  input: Text,
  internal: true,
  onBehalf: "sends",
  output: Text,
});
const echo = (spec: typeof show) =>
  implement(spec, (input) => Effect.succeed({ text: input.text }));

/** Serve on a stand-in SDK client and return what each function was registered with. */
const registrations = async (
  name: string,
  ...served: readonly ReturnType<typeof echo>[]
) => {
  const sdk = fakeSdk();
  const layer = serve(...served).pipe(
    Layer.provide(viewFiles(FIXTURES)),
    Layer.provideMerge(
      Layer.succeed(
        Worker,
        fromClient(sdk.client, {
          name,
          reconnects: Stream.never,
          shutdownGrace: Duration.zero,
        })
      )
    ),
    Layer.provideMerge(
      Layer.mergeAll(initLoggerLayer({ silent: true }), loggerLayer())
    )
  );
  await Effect.runPromise(Effect.scoped(Layer.build(layer)));
  return sdk.registrations;
};

const onTestLayer = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  functions: Layer.Layer<never, never, IIIWorker> = serve(
    echo(show),
    echo(save)
  ).pipe(Layer.provide(viewFiles(FIXTURES)))
) =>
  await Effect.runPromise(
    Effect.exit(
      effect.pipe(
        Effect.provide(functions.pipe(Layer.provideMerge(testLayer())))
      )
    )
  );

test("a view, a visibility, a read-only, an internal mark and a backend's hub become the function's metadata", async () => {
  const seen = await registrations(
    "test-worker",
    echo(show),
    echo(save),
    echo(plain),
    echo(hook),
    echo(spends),
    echo(backendSend)
  );
  const metadata = (id: string) => field(seen.get(id), "metadata");
  assert.deepEqual(
    metadata("test::show"),
    guarded({
      read_only: true,
      ui: {
        resourceUri: "ui://test-worker/board.html",
        visibility: ["model", "app"],
      },
      ui_read: "test-worker::ui-read",
    })
  );
  assert.deepEqual(
    metadata("test::save"),
    guarded({ ui: { visibility: ["app"] } })
  );
  assert.deepEqual(
    metadata("test::plain"),
    keysGuarded() ? { keys_guarded: true } : undefined
  );
  assert.deepEqual(metadata("test::hook"), guarded({ internal: true }));
  assert.deepEqual(
    metadata("test::spends"),
    guarded({
      approval_describe: "test::spends::describe",
      on_behalf: "spends",
    })
  );
  assert.deepEqual(
    metadata("test::backend-send"),
    guarded({
      approval_describe: "test::backend-send::describe",
      approved_by: "hub::send",
      caller_bound: true,
      internal: true,
      on_behalf: "sends",
    })
  );
  assert.deepEqual(
    metadata("test-worker::ui-read"),
    guarded({ internal: true })
  );
});

test("a worker without views registers no ui-read", async () => {
  const seen = await registrations("test-worker", echo(plain));
  assert.deepEqual([...seen.keys()], ["test::plain"]);
  assert.equal(seen.has("test-worker::ui-read"), false);
});

test("only redacted serving registers the managed Watch failure-detail route", async () => {
  const restoreLegacy = setFailureWireModeForTests("legacy");
  let legacy: Map<string, unknown>;
  try {
    legacy = await registrations("watch", echo(plain));
  } finally {
    restoreLegacy();
  }

  const restoreRedacted = setFailureWireModeForTests("redacted");
  let redacted: Map<string, unknown>;
  try {
    redacted = await registrations("watch", echo(plain));
  } finally {
    restoreRedacted();
  }

  assert.deepEqual([...legacy.keys()], ["test::plain"]);
  // The managed startup probe pins this id in examples/pool-runtime/test_managed_task.py.
  assert.equal(`watch${FAILURE_DETAIL_SUFFIX}`, "watch::failure-detail");
  assert.deepEqual(
    [...redacted.keys()],
    ["test::plain", "watch::failure-detail"]
  );
});

test("ui-read hands out the view with the helper first in its head", async () => {
  const exit = await onTestLayer(
    call(viewReader("test-worker"), { uri: "ui://test-worker/board.html" })
  );
  assert.ok(Exit.isSuccess(exit));
  const view = exit.value;
  assert.equal(view.mimeType, "text/html;profile=mcp-app");
  assert.deepEqual(view._meta, { ui: { prefersBorder: true } });
  assert.match(
    view.text,
    /^<!doctype html>\s*<html>\s*<head><script>\(.*\)\(window\);<\/script>\s*<meta charset/su
  );
  assert.ok(view.text.includes('<h1 id="out"></h1>'));
});

test("ui-read refuses an address that is not one of the worker's views", async () => {
  const uris = [
    "ui://test-worker/other.html",
    "ui://another-worker/board.html",
  ];
  const all = await onTestLayer(
    Effect.all(
      uris.map((uri) => Effect.exit(call(viewReader("test-worker"), { uri })))
    )
  );
  assert.ok(Exit.isSuccess(all));
  for (const exit of all.value) {
    assert.ok(Exit.isFailure(exit));
    assert.ok(
      exit.cause.reasons.some(
        (reason) => reason._tag === "Fail" && reason.error instanceof NoSuchView
      )
    );
  }
});

test("a declared view whose file is missing stops the worker at start, naming the file", async () => {
  const exit = await onTestLayer(
    Effect.void,
    serve(echo(show)).pipe(
      Layer.provide(viewFiles(new URL("nowhere/", FIXTURES)))
    )
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit.cause), /nowhere\/board\.html cannot be read/u);
});

test("views served from two serve calls of one worker stop it at start", async () => {
  const other = defineFunction({ ...show, id: "test::other" });
  const exit = await onTestLayer(
    Effect.void,
    Layer.mergeAll(serve(echo(show)), serve(echo(other))).pipe(
      Layer.provide(viewFiles(FIXTURES))
    )
  );
  assert.ok(Exit.isFailure(exit));
  assert.match(String(exit.cause), /serves views from two serve calls/u);
});

test("functions that share a view agree when their fields do, in any order", async () => {
  const fields = {
    csp: { resourceDomains: ["https://esm.sh"] },
    prefersBorder: true,
  } as const;
  const one = defineFunction({
    ...show,
    id: "test::one",
    view: { name: "board", ...fields },
  });
  const other = defineFunction({
    ...show,
    id: "test::other",
    view: { prefersBorder: true, csp: fields.csp, name: "board" },
  });
  const differs = defineFunction({
    ...show,
    id: "test::differs",
    view: { name: "board" },
  });
  const agree = await onTestLayer(
    Effect.void,
    serve(echo(one), echo(other)).pipe(Layer.provide(viewFiles(FIXTURES)))
  );
  assert.ok(Exit.isSuccess(agree));
  const disagree = await onTestLayer(
    Effect.void,
    serve(echo(one), echo(differs)).pipe(Layer.provide(viewFiles(FIXTURES)))
  );
  assert.ok(Exit.isFailure(disagree));
  assert.match(
    String(disagree.cause),
    /test::differs declares view "board" with other fields/u
  );
});

test("a view whose file is gone after start fails ui-read as a defect, not as NoSuchView", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "views-"));
  cpSync(new URL("board.html", FIXTURES), path.join(directory, "board.html"));
  const exit = await onTestLayer(
    Effect.sync(() => {
      rmSync(path.join(directory, "board.html"));
    }).pipe(
      Effect.andThen(
        call(viewReader("test-worker"), { uri: "ui://test-worker/board.html" })
      )
    ),
    serve(echo(show)).pipe(Layer.provide(viewFiles(directory)))
  );
  rmSync(directory, { force: true, recursive: true });
  assert.ok(Exit.isFailure(exit));
  assert.ok(
    exit.cause.reasons.some(
      (reason) =>
        reason._tag === "Fail" &&
        reason.error instanceof CallFailed &&
        reason.error.code === "invocation_failed"
    ),
    String(exit.cause)
  );
});

test("defineFunction refuses an internal function with a view, which door would never offer", () => {
  assert.throws(
    () =>
      defineFunction({
        description: "Hidden, with a view.",
        id: "test::hidden",
        input: Text,
        internal: true,
        output: Text,
        view: "board",
      }),
    /cannot have a view/u
  );
});

test("defineFunction refuses a view name that is not a file name, and an empty visibility", () => {
  const base = { description: "x", id: "test::x", input: Text, output: Text };
  assert.throws(
    () => defineFunction({ ...base, view: "../secret" }),
    /not a view name/u
  );
  assert.throws(
    () => defineFunction({ ...base, visibility: [] }),
    /visibility: name "model", "app" or both/u
  );
});

test("the helper goes after the doctype when there is no head tag, and never into a comment", () => {
  assert.match(
    withViewClient("<!doctype html><title>x</title><p>hi"),
    /^<!doctype html><script>.*<\/script><title>x<\/title>/su
  );
  assert.match(
    withViewClient("<!doctype html><!-- <head> --><head><meta>"),
    /^<!doctype html><!-- <head> --><head><script>.*<\/script><meta>$/su
  );
});

test("a document without a head gets the helper at its start", () => {
  assert.match(
    withViewClient("<p>hi</p>"),
    /^<script>.*<\/script><p>hi<\/p>$/su
  );
});

/** The helper in a fake window, with a stand-in MCP host answering on the other side. */
const fakeHost = () => {
  // Messages cross from the view's realm: cloned into this one to compare them.
  const sent: unknown[] = [];
  const listeners: ((event: { source: unknown; data: unknown }) => void)[] = [];
  const parent = {
    postMessage: (message: unknown) => {
      sent.push(structuredClone(message));
    },
  };
  const style = new Map<string, string>();
  const dataset: Record<string, string | undefined> = {};
  const win: ViewWindow = {
    addEventListener: (_type, listener) => {
      listeners.push(listener);
    },
    document: {
      documentElement: {
        dataset,
        getBoundingClientRect: () => ({ height: 120 }),
        style: {
          setProperty: (name, value) => {
            style.set(name, value);
          },
        },
      },
    },
    parent,
  };
  const script = /<script>(?<code>.*)<\/script>/su.exec(withViewClient(""))
    ?.groups?.code;
  vm.runInNewContext(script ?? "", { window: win });
  const deliver = (data: unknown, source: unknown = parent) => {
    for (const listener of listeners) {
      listener({ data, source });
    }
  };
  const last = () => sent.at(-1);
  return { dataset, deliver, last, sent, style, win };
};

test("the helper does the MCP Apps handshake, takes input and result, and calls a function by id", async () => {
  const host = fakeHost();
  const connecting = host.win.iiiView?.();
  const [hello] = host.sent;
  assert.equal(field(hello, "method"), "ui/initialize");
  assert.equal(field(field(hello, "params"), "protocolVersion"), "2026-01-26");
  host.deliver({
    id: field(hello, "id"),
    jsonrpc: "2.0",
    result: {
      hostContext: {
        styles: { variables: { "--color-text-primary": "#111" } },
        theme: "dark",
      },
    },
  });
  const view = await connecting;
  assert.ok(view !== undefined);
  // One connection, however often a view asks for it.
  assert.equal(await host.win.iiiView?.(), view);
  assert.equal(field(host.sent[1], "method"), "ui/notifications/initialized");
  assert.equal(host.dataset.theme, "dark");
  assert.equal(host.style.get("--color-text-primary"), "#111");

  const inputs: unknown[] = [];
  const outputs: unknown[] = [];
  view.onInput((input) => {
    inputs.push(structuredClone(input));
  });
  host.deliver({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-input",
    params: { arguments: { text: "a" } },
  });
  host.deliver({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: {
      content: [{ text: '{"text":"a"}', type: "text" }],
      structuredContent: { text: "a" },
    },
  });
  // A listener added after the result still gets it.
  view.onResult((output) => {
    outputs.push(structuredClone(output));
  });
  assert.deepEqual(inputs, [{ text: "a" }]);
  assert.deepEqual(outputs, [{ text: "a" }]);

  // A message from anything but the MCP host is ignored.
  host.deliver(
    {
      jsonrpc: "2.0",
      method: "ui/notifications/tool-input",
      params: { arguments: 1 },
    },
    {}
  );
  assert.equal(inputs.length, 1);

  const calling = view.call("test::save", { text: "b" });
  assert.equal(field(host.last(), "method"), "tools/call");
  assert.deepEqual(field(host.last(), "params"), {
    arguments: { text: "b" },
    name: "test__save",
  });
  host.deliver({
    id: field(host.last(), "id"),
    jsonrpc: "2.0",
    result: { content: [{ text: '{"text":"b"}', type: "text" }] },
  });
  assert.deepEqual(structuredClone(await calling), { text: "b" });

  const refused = view.call("other::thing", {});
  host.deliver({
    id: field(host.last(), "id"),
    jsonrpc: "2.0",
    result: {
      content: [{ text: "Unknown tool: other__thing", type: "text" }],
      isError: true,
    },
  });
  await assert.rejects(refused, /Unknown tool: other__thing/u);

  // The MCP host's own requests are answered.
  host.deliver({
    id: 99,
    jsonrpc: "2.0",
    method: "ui/resource-teardown",
    params: {},
  });
  await setImmediate();
  assert.deepEqual(host.last(), { id: 99, jsonrpc: "2.0", result: {} });
});

test("a failed or cancelled call reaches onError", async () => {
  const host = fakeHost();
  const connecting = host.win.iiiView?.();
  host.deliver({ id: field(host.sent[0], "id"), jsonrpc: "2.0", result: {} });
  const view = await connecting;
  assert.ok(view !== undefined);
  const errors: string[] = [];
  view.onError((message) => {
    errors.push(message);
  });
  host.deliver({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-result",
    params: { content: [{ text: "BlankName", type: "text" }], isError: true },
  });
  host.deliver({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-cancelled",
    params: { reason: "the person stopped it" },
  });
  assert.deepEqual(errors, ["BlankName", "the person stopped it"]);
  // A listener that was stopped hears nothing more.
  const later: string[] = [];
  const stop = view.onError((message) => {
    later.push(message);
  });
  stop();
  host.deliver({
    jsonrpc: "2.0",
    method: "ui/notifications/tool-cancelled",
    params: { reason: "again" },
  });
  assert.deepEqual(later, ["the person stopped it"]);
});
