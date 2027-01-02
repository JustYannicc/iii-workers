import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { test } from "vitest";

import { toolStepProblems } from "./tool-steps.ts";

const KIT = {
  path: "src/tools.ts",
  text: `import { defineTools } from "connect/tools";
const tools = defineTools(service, { send_message: "once" });
export const sendByTools = (id: string) =>
  tools.callTool("send_message", { arguments: { id } });
`,
};
const HANDLERS = {
  path: "src/drafts.ts",
  text: `import { implement } from "iii-effect";
import { sendDraft, listDrafts } from "./contracts.ts";
import { sendByTools } from "./tools.ts";
const viaHelper = (id: string) => sendByTools(id);
export const sendDraftLive = implement(sendDraft, ({ id }) => viaHelper(id));
export const listDraftsLive = implement(listDrafts, () => list());
`,
};
const asked = (contract: string) => ({
  path: "tests/tools.test.ts",
  text: `import { askedAtEveryStep } from "connect/testing";
test("each step", async () => {
  await askedAtEveryStep(${contract}, {}, options);
});
`,
});

test("a function that calls tools, through helpers too, has a test that asks at every step", () => {
  const sources = [KIT, HANDLERS];
  assert.deepEqual(
    toolStepProblems("gmail", sources, [asked("sendDraft")]),
    []
  );
  for (const tests of [
    [],
    [asked("listDrafts")],
    [{ path: "tests/a.test.ts", text: "// askedAtEveryStep(sendDraft, {})\n" }],
    [
      {
        path: "tests/a.test.ts",
        text: 'const s = "askedAtEveryStep(sendDraft)";\n',
      },
    ],
  ]) {
    const [problem, ...more] = toolStepProblems("gmail", sources, tests);
    assert.match(
      problem ?? "",
      /^src\/drafts\.ts: sendDraft calls the service's tools, and no test asks/u
    );
    assert.deepEqual(more, []);
  }
});

test("a test that does not run, or need not pass, is none", () => {
  const body = "await askedAtEveryStep(sendDraft, {}, options);";
  const inTest = (open: string, close = "});") => ({
    path: "tests/tools.test.ts",
    text: `${open}\n  ${body}\n${close}\n`,
  });
  for (const file of [
    inTest('test.skip("each step", async () => {'),
    inTest('test.todo("each step", async () => {'),
    inTest('test.fails("each step", async () => {'),
    inTest('test.skipIf(slow)("each step", async () => {'),
    inTest('test.skip.each([1])("each step", async () => {'),
    inTest(
      'describe.skip("tools", () => { test("each step", async () => {',
      "}); });"
    ),
    inTest("export const never = async () => {", "};"),
    inTest('test("each step", { skip: true }, async () => {'),
    inTest('test("each step", { skip: slow }, async () => {'),
    inTest(
      'describe("tools", { todo: true }, () => { test("each step", async () => {',
      "}); });"
    ),
    inTest('test("each step", async ({ skip }) => {\n  skip();'),
    inTest('test("each step", async (context) => {\n  context.skip(slow);'),
    {
      path: "tests/tools.test.ts",
      text: 'test("each step", () => {\n  askedAtEveryStep(sendDraft, {}, options);\n});\n',
    },
  ]) {
    assert.equal(
      toolStepProblems("gmail", [KIT, HANDLERS], [file]).length,
      1,
      file.text
    );
  }
  for (const file of [
    inTest('it("each step", async () => {'),
    inTest('test.each([1, 2])("each step", async () => {'),
    inTest('test("each step", { skip: false }, async () => {'),
    {
      path: "tests/tools.test.ts",
      text: 'test("each step", async () =>\n  askedAtEveryStep(sendDraft, {}, options));\n',
    },
  ]) {
    assert.deepEqual(
      toolStepProblems("gmail", [KIT, HANDLERS], [file]),
      [],
      file.text
    );
  }
});

test("a use no handler reaches by name is refused, not passed over", () => {
  const behind = {
    path: "src/service-layer.ts",
    text: "export const layer = Layer.succeed(Mail, { send: tools.callTool });\n",
  };
  const [problem] = toolStepProblems(
    "gmail",
    [KIT, HANDLERS, behind],
    [asked("sendDraft")]
  );
  assert.match(problem ?? "", /^src\/service-layer\.ts:1: callTool is used/u);
});

test("a kit's method taken out or named by a string counts as a use", () => {
  for (const line of [
    'const { callTool } = tools;\nexport const live = implement(send, () => callTool("x", {}));\n',
    'export const live = implement(send, () => tools["callTool"]("x", {}));\n',
  ]) {
    assert.notDeepEqual(
      toolStepProblems("gmail", [{ path: "src/a.ts", text: line }], []),
      []
    );
  }
});

test("no worker but connect asks connect::call-tool past the kit", () => {
  for (const text of [
    'import { callTool } from "connect/contracts";\ncall(callTool, input);\n',
    'import {\n  AccountLabel,\n  callTool as door,\n} from "connect/contracts";\ncall(door, input);\n',
    'iii.trigger({ function_id: "connect::call-tool", payload });\n',
    'export { callTool } from "connect/contracts";\n',
    'export { callTool as door } from "connect/contracts";\n',
    'export * from "connect/contracts";\n',
    'import * as contracts from "connect/contracts";\ncall(contracts.callTool, input);\n',
  ]) {
    const sources = [{ path: "src/a.ts", text }];
    assert.match(
      toolStepProblems("gmail", sources, [])[0] ?? "",
      /past the kit/u,
      text
    );
    assert.deepEqual(toolStepProblems("connect", sources, []), []);
  }
  for (const text of [
    "// connect::call-tool is the kit's.\n",
    'export { AccountLabel } from "connect/contracts";\n',
    'import { request } from "connect/contracts";\n',
  ]) {
    assert.deepEqual(
      toolStepProblems("gmail", [{ path: "src/a.ts", text }], []),
      [],
      text
    );
  }
});

test("gmail, the first worker with tools, breaks the rule without its test", () => {
  const dir = path.resolve(import.meta.dirname, "../workers/gmail");
  const files = (folder: string) =>
    readdirSync(path.join(dir, folder))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => ({
        path: `${folder}/${name}`,
        text: readFileSync(path.join(dir, folder, name), "utf-8"),
      }));
  assert.deepEqual(toolStepProblems("gmail", files("src"), files("tests")), []);
  const without = files("tests").filter(
    (file) => file.path !== "tests/tools.test.ts"
  );
  assert.deepEqual(
    toolStepProblems("gmail", files("src"), without)
      .map((problem) => problem.split(" calls ")[0])
      .toSorted((a = "", b = "") => a.localeCompare(b)),
    [
      "src/drafts.ts: getDraft",
      "src/drafts.ts: listDrafts",
      "src/drafts.ts: sendDraft",
      "src/filters.ts: listFilters",
      "src/labels.ts: listLabels",
      "src/mailbox.ts: listThreads",
      "src/messages.ts: getMessage",
      "src/messages.ts: readMessage",
      "src/messages.ts: readThread",
      "src/messages.ts: searchMessages",
    ]
  );
});
