import assert from "node:assert/strict";

import { test } from "vitest";

import { dictationOf } from "../src/cleanup-request.ts";
import {
  CONTEXT,
  PROBE,
  RAW,
  REFUSED,
  APPS,
  voiceInk,
} from "./cleanup-apps.ts";
import type { Body } from "./cleanup-apps.ts";

const read = (body: Body) => dictationOf(Buffer.from(JSON.stringify(body)));

test.each(APPS)("only the dictation is taken: %s", (_app, body, hints) => {
  assert.deepEqual(read(body), { hints, stream: false, text: RAW });
});

test.each(REFUSED)("refused, not guessed: %s", (_what, body, code) => {
  const answer = read(body);
  assert.ok("refused" in answer);
  assert.equal(answer.refused.code, code);
  assert.equal(answer.refused.status, 400);
  assert.ok(!answer.refused.message.includes(CONTEXT));
});

test("the lines of a dictation stay as they are, and a stream is asked for by name", () => {
  const text = "first line\n\n  second & <third> line";
  assert.deepEqual(read({ ...voiceInk("", text), stream: true }), {
    hints: [],
    stream: true,
    text,
  });
  assert.deepEqual(read(PROBE), { hints: [], stream: false, text: "test" });
});

test("of a long vocabulary, as many names go along as Voice uses", () => {
  const names = Array.from({ length: 60 }, (_, index) => `Name ${index}`);
  const answer = read(
    voiceInk(`<VOCABULARY>\n${names.join("\n")}\n</VOCABULARY>\n\n`)
  );
  assert.ok("hints" in answer);
  assert.deepEqual(answer.hints, names.slice(0, 40));
});

test("a body with a name twice, or none, is no request", () => {
  for (const body of [
    '{"model":"voice-cleanup","model":"voice-cleanup","messages":[]}',
    "[]",
    "{",
    "",
  ]) {
    const answer = dictationOf(Buffer.from(body));
    assert.ok("refused" in answer);
    assert.equal(answer.refused.code, "invalid_request");
  }
});
