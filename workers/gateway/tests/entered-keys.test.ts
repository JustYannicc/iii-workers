import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { text as allOf } from "node:stream/consumers";
import { inspect } from "node:util";

import { Tracer } from "effect";
import { call } from "iii-effect";
import { beforeAll, expect, test } from "vitest";

import { usageRead } from "../src/contracts.ts";
import { enteredKeysCounter } from "../src/entered-keys.ts";
import { present } from "../src/fields.ts";
import { answered, HOST, KEYS, unreadable } from "./entered-keys-answers.ts";
import { accountList } from "./fixtures.ts";
import { harness } from "./harness.ts";
import type { Answer } from "./harness.ts";

const nothing = { keys: 0, requests: 0 };
const counted = {
  claude: nothing,
  codex: { keys: 1, requests: 4 },
  gemini: { keys: 1, requests: 0 },
  "gemini-interactions": { keys: 2, requests: 19 },
  meta: nothing,
  other: { keys: 1, requests: 7 },
  vertex: nothing,
  xai: nothing,
};

const count = (answer: string, size = answer.length) => {
  const counter = enteredKeysCounter();
  const bytes = new TextEncoder().encode(answer);
  for (let at = 0; at < bytes.length; at += size) {
    counter.feed(bytes.slice(at, at + size));
  }
  return counter.counts();
};

/** Every eight letters in a row of the keys and the host. */
const pieces = [...Object.values(KEYS), HOST].flatMap((secret) =>
  Array.from({ length: secret.length - 7 }, (_, at) => secret.slice(at, at + 8))
);
const leaked = (text: string) => pieces.filter((piece) => text.includes(piece));

test.each([1, 2, 7, 10_000])(
  "counts keys and requests per provider, %i bytes at a time",
  (size) => {
    assert.deepEqual(count(JSON.stringify(answered), size), counted);
    assert.deepEqual(count(JSON.stringify(answered, null, 2), size), counted);
  }
);

test("no key entered is zero everywhere, not unknown", () => {
  assert.deepEqual(count("{}"), {
    ...counted,
    codex: nothing,
    gemini: nothing,
    "gemini-interactions": nothing,
    other: nothing,
  });
});

const entry = '{"success":1,"failed":0}';
test.each([
  ["nothing", ""],
  ["not an object", "[]"],
  ["a text", `"${KEYS.gemini}"`],
  ["no JSON", `<html>${KEYS.gemini}</html>`],
  ["cut off in a key", `{"gemini":{"|${KEYS.gemini.slice(0, 12)}`],
  ["cut off after an entry", `{"gemini":{"|a":${entry}`],
  ["more after its end", `{"gemini":{"|a":${entry}}}{}`],
  ["a list of keys", JSON.stringify({ gemini: [KEYS.gemini] })],
  ["a key as a value", JSON.stringify({ gemini: { a: KEYS.gemini } })],
  ["a key as a count", `{"gemini":{"a":{"success":"${KEYS.gemini}"}}}`],
  ["a key without quotes", `{"gemini":{"a":{"success":${KEYS.gemini}}}}`],
  ["a count missing", '{"gemini":{"a":{"success":1}}}'],
  ["a count below zero", '{"gemini":{"a":{"success":-1,"failed":0}}}'],
  ["a count too large", `{"gemini":{"a":{"success":${"9".repeat(20)}}}}`],
  ["a comma too many", `{"gemini":{"a":${entry},}}`],
  ["the wrong bracket", `{"gemini":{"a":${entry}]}`],
  ["too deep", `{"gemini":{"a":{"more":${"[".repeat(9)}${"]".repeat(9)}}}}`],
  ["too long", `{"gemini":{"${"a".repeat(1024 * 1024)}":${entry}}}`],
])("an answer that is %s gives no counts", (_what, text) => {
  assert.equal(count(text), undefined);
  assert.equal(count(text, 1), undefined);
});

/** Everything the call leaves behind: its answer, wide event and spans. */
const traceOf = async (answer: Answer) => {
  const spans: Tracer.Span[] = [];
  const { eventsOf, run, seen } = harness(
    { "api-key-usage": answer, "auth-files": { body: accountList } },
    {
      tracer: Tracer.make({
        span: (options) => {
          const span = Tracer.nativeTracer.span(options);
          spans.push(span);
          return span;
        },
      }),
    }
  );
  const result = await run(call(usageRead, {}));
  const events = await eventsOf(usageRead.id);
  const everything = inspect(
    {
      events,
      result,
      spans: spans.map(({ attributes, name, status }) => ({
        attributes,
        name,
        status,
      })),
    },
    { depth: null, maxArrayLength: null, maxStringLength: null }
  );
  return { everything, events, result, seen, spans };
};

test("the search below finds a key, and a part of one", () => {
  assert.ok(leaked(JSON.stringify(answered)).length > 40);
  assert.equal(leaked(`x${KEYS.gemini.slice(3, 11)}x`).length, 1);
});

test("the read has the counts, and no trace of a key", async () => {
  const { everything, events, result, seen, spans } = await traceOf({
    text: JSON.stringify(answered),
  });
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success.enteredKeys, counted);
  assert.ok(spans.length > 0);
  expect(events[0]).toMatchObject({
    gateway: { enteredKeys: counted, enteredKeysStatus: 200 },
  });
  assert.deepEqual(leaked(everything), []);
  assert.deepEqual(
    seen.map(({ method, url }) => `${method} ${url.pathname}`),
    ["GET /v0/management/auth-files", "GET /v0/management/api-key-usage"]
  );
});

test.each(unreadable)(
  "an answer that is %s is unknown, never zero, and leaves no trace of a key",
  async (_what, answer, status) => {
    const { everything, events, result } = await traceOf(answer);
    assert.ok(result._tag === "Success");
    assert.equal(result.success.enteredKeys, "unknown");
    assert.ok(result.success.accounts.length > 0);
    expect(events[0]).toMatchObject({
      gateway: {
        enteredKeys: "unknown",
        ...present({ enteredKeysStatus: status }),
      },
    });
    assert.equal(
      everything.includes("enteredKeysStatus"),
      status !== undefined
    );
    assert.deepEqual(leaked(everything), []);
  }
);

/** What a process prints that gets each of these answers once. */
let printed = "";
beforeAll(async () => {
  const child = spawn(process.execPath, [
    path.join(import.meta.dirname, "entered-keys-program.ts"),
  ]);
  const said = await Promise.all([
    allOf(child.stdout),
    allOf(child.stderr),
    once(child, "exit"),
  ]);
  printed = said.slice(0, 2).join("");
});

test("none of these answers prints a key", () => {
  assert.ok(printed.includes(`calls: ${unreadable.length + 1}`), printed);
  assert.deepEqual(leaked(printed), []);
});
