import assert from "node:assert/strict";

import { test } from "vitest";

import { codeOnly } from "./code-text.ts";
import { onBehalfProblems } from "./on-behalf.ts";
import type { ActsFor } from "./on-behalf.ts";

const spend: ActsFor = {
  approvedBy: undefined,
  calledBy: undefined,
  callers: undefined,
  keeps: undefined,
  describes: true,
  errors: '{"_tag":{"const":"NeedsPersonApproval"}}',
  event: false,
  id: "aws::scripts::run",
  name: "runScript",
  onBehalf: "spends",
  readOnly: false,
  refuses: undefined,
};

/** A check of the input with `body`, beside the worker's own pure helpers, before the approval. */
const checked = (body: string, more = "") =>
  `${more}
export const credentialAt = (value, at = "arguments") => {
  if (Predicate.isString(value)) {
    return KEY_ID.test(value) ? at : undefined;
  }
  for (const [key, item] of Object.entries(value)) {
    const found = credentialAt(item, \`\${at}.\${key}\`);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
};
const canonical = (value) => JSON.stringify(value);
export const hiddenIn = (args) => {
  const point = HIDDEN.exec(canonical(args))?.[0].codePointAt(0);
  return point === undefined ? undefined : \`U+\${point.toString(16)}\`;
};
const check = (args) => {
  ${body}
};
export const runScriptLive = implement(runScript, ({ approval }) =>
  Effect.gen(function* () {
    yield* check(approval.arguments);
    yield* requirePersonApproval(runScript);
    return yield* service.send({});
  })
);`;

const refused = /it does `yield\* check\(approval\.arguments\)` first/u;

test("checks shaped as aws's refuseCredentials and visible pass: their helpers only compute", () => {
  for (const body of [
    "const field = credentialAt(args);\n  return field === undefined ? Effect.void : Effect.fail(new CredentialInArguments({ field }));",
    "const hidden = hiddenIn(args);\n  return hidden === undefined ? Effect.void : Effect.fail(new HiddenCharacters({ code_point: hidden }));",
  ]) {
    assert.deepEqual(onBehalfProblems([spend], checked(body)), [], body);
  }
});

test("a check that calls anything but the worker's own computing helpers is no check", () => {
  for (const [body, more] of [
    // A call inside the failure's arguments.
    [
      "return args.secret === undefined ? Effect.void : Effect.fail(new Refused({ at: sideEffect(args) }));",
      "",
    ],
    // A template holding a call.
    [
      `return args.secret === undefined ? Effect.void : Effect.fail(new Refused({ at: \`\${sideEffect(args)}\` }));`,
      "",
    ],
    // A const bound from a call, before an answer.
    ["const x = sideEffect(args);\n  return Effect.void;", ""],
    // A call in an if's condition.
    [
      "if (sideEffect(args)) {\n    return Effect.void;\n  }\n  return Effect.void;",
      "",
    ],
    // A call in a ternary's condition.
    [
      "return sideEffect(args) ? Effect.void : Effect.fail(new Refused({}));",
      "",
    ],
    // A method call, an optional call, a tagged template.
    ["const sent = mailer.deliver(args);\n  return Effect.void;", ""],
    ["const sent = hooks.onCheck?.(args);\n  return Effect.void;", ""],
    [`const sent = sql\`insert \${args}\`;\n  return Effect.void;`, ""],
    // The worker's own helper that acts, at any depth.
    [
      "const x = relay(args);\n  return Effect.void;",
      "const relay = (args) => forward(args);\nconst forward = (args) => fetch(args.url);",
    ],
    [
      "return credentialAt(args) === undefined ? Effect.void : Effect.fail(new Refused({ at: tell(args) }));",
      "const tell = (args) => Effect.runFork(call(notify, args));",
    ],
  ] as const) {
    assert.match(
      onBehalfProblems([spend], checked(body, more))[0] ?? "",
      refused,
      body
    );
  }
});

test("a template keeps the code of its interpolations, its text emptied", () => {
  assert.equal(
    codeOnly(`const a = \`x \${f(\`y \${g('z')}\`)} w\`;`),
    `const a = \`\${f(\`\${g('')}\`)}\`;`
  );
  assert.equal(
    codeOnly(`const b = "\`" + \`\${h()}\`;`),
    `const b = "" + \`\${h()}\`;`
  );
});
