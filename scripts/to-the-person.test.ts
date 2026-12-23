import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { afterAll, test } from "vitest";

import type { OnBehalf } from "../packages/iii-effect/src/contract.ts";
import { onBehalfProblems } from "./on-behalf.ts";
import type { ActsFor } from "./on-behalf.ts";
import { importsOf } from "./to-the-person.ts";
import { calleeMarks } from "./worker-contracts.ts";

const notify: ActsFor = {
  approvedBy: undefined,
  calledBy: undefined,
  callers: undefined,
  keeps: undefined,
  describes: false,
  errors: "{}",
  event: false,
  id: "notify::send",
  name: "send",
  onBehalf: "sends_to_person",
  readOnly: false,
  refuses: undefined,
};

const handler = (body: string) =>
  `export const sendLive = implement(send, ({ text }) =>\n  Effect.gen(function* () {\n${body}\n  })\n);`;

const problems = (
  body: string,
  callees: ReadonlyMap<string, OnBehalf | undefined> = new Map()
) =>
  onBehalfProblems([notify], handler(body), {
    barred: () => false,
    callees,
    exposed: () => false,
    hub: () => {},
  });

test("a message to the person may take its recipient from theOwnChat", () => {
  assert.deepEqual(
    problems(
      "    const chat = yield* theOwnChat({ backend });\n    return yield* client.send({ chat, text });"
    ),
    []
  );
});

test("a message to the person may call a contract that is itself sends_to_person", () => {
  const callees = new Map<string, OnBehalf | undefined>([
    ["notesSend", "sends_to_person"],
    ["notes.send", "sends_to_person"],
    ["chatSend", "sends"],
  ]);
  assert.deepEqual(
    problems("    return yield* call(notesSend, { text });", callees),
    []
  );
  assert.deepEqual(
    problems("    return yield* call(notes.send, { text });", callees),
    []
  );
  // A callee marked otherwise sends to whomever its arguments name.
  assert.equal(
    problems("    return yield* call(chatSend, { text });", callees).length,
    1
  );
  // Only a call of it counts: a mention of the name is not one.
  assert.equal(
    problems(
      "    const which = notesSend;\n    return yield* call(which, { text });",
      callees
    ).length,
    1
  );
});

test("a recipient from the arguments, or a function id written as a string, fails", () => {
  for (const body of [
    "    return yield* client.send({ chat: input.to, text });",
    '    return yield* call("messages::notes::send", { text });',
    "    return yield* call(notesSend, { text });",
  ]) {
    const [problem] = problems(body);
    assert.match(
      problem ?? "",
      /takes its recipient from none of thePerson, theOwnChat or a call of a function marked "sends_to_person"/u,
      body
    );
  }
});

test("imports are read by the name the source uses, type-only ones left out", () => {
  assert.deepEqual(
    importsOf(
      'import { send as notesSend, list } from "messages/contracts";\nimport * as notes from "./notes.ts";\nimport type { Thing } from "x";\nimport { type Other, kept } from "y";'
    ),
    [
      { from: "messages/contracts", imported: "send", local: "notesSend" },
      { from: "messages/contracts", imported: "list", local: "list" },
      { from: "./notes.ts", imported: "*", local: "notes" },
      { from: "y", imported: "kept", local: "kept" },
    ]
  );
});

const fixture = mkdtempSync(path.join(tmpdir(), "to-the-person-"));
afterAll(() => {
  rmSync(fixture, { force: true, recursive: true });
});

test("the marks of called contracts come from the module the source imports them from", async () => {
  const contract = pathToFileURL(
    path.join(import.meta.dirname, "../packages/iii-effect/src/contract.ts")
  ).href;
  writeFileSync(
    path.join(fixture, "notes.ts"),
    `import { Schema } from "${import.meta.resolve("effect")}";
import { defineFunction } from "${contract}";
const Text = Schema.Struct({ text: Schema.String });
const fn = (id: string, onBehalf: "sends" | "sends_to_person") =>
  defineFunction({ description: "x", id, input: Text, onBehalf, output: Text });
export const send = fn("messages::notes::send", "sends_to_person");
export const post = fn("messages::send", "sends");
`
  );
  mkdirSync(path.join(fixture, "src"));
  const file = path.join(fixture, "src/index.ts");
  const marks = await calleeMarks([
    {
      file,
      source:
        'import { send as notesSend, post } from "../notes.ts";\nimport * as notes from "../notes.ts";\nimport { missing } from "../nowhere.ts";\nconst a = call(notesSend, { text });\nconst b = call(post, { text });\nconst c = call(notes.send, { text });\nconst d = call(missing, {});',
    },
  ]);
  assert.equal(marks.get("notesSend"), "sends_to_person");
  assert.equal(marks.get("post"), "sends");
  assert.equal(marks.get("notes.send"), "sends_to_person");
  assert.equal(marks.has("missing"), false);
  // A name two files bind to contracts of different marks has none.
  const both = await calleeMarks([
    {
      file,
      source: 'import { send as it } from "../notes.ts";\ncall(it, {});',
    },
    {
      file,
      source: 'import { post as it } from "../notes.ts";\ncall(it, {});',
    },
  ]);
  assert.equal(both.get("it"), undefined);
  assert.equal(both.has("it"), true);
});
