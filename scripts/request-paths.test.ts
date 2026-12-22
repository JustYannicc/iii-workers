import assert from "node:assert/strict";

import { test } from "vitest";

import { growth, pendingOf } from "./request-paths-pending.ts";
import { requestPathProblems, valuesInPaths } from "./request-paths.ts";

const PRIVATE =
  'import "iii-effect/private";\nimport { Layer } from "effect";\n';
const PAYLOADS_ON =
  "// Trace payloads stay on: nothing of a person's passes here.\n";
const SERVICE = [
  'import { defineService } from "connect/service";',
  'export const ME = "/v1/users/me";',
  'export const service = defineService({ id: "notes" });',
].join("\n");

/** A worker: its entry, its service, and `code` in src/functions.ts. */
const worker = (code: string, entry = PRIVATE) => [
  { path: "src/index.ts", text: entry },
  { path: "src/service.ts", text: SERVICE },
  {
    path: "src/functions.ts",
    text: `import { ME, service } from "./service.ts";\nimport { implement } from "iii-effect";\n${code}`,
  },
];

/** The findings for a handler whose body is `body`, its input `input`. */
const judged = (body: string) =>
  valuesInPaths(
    worker(`export const live = implement(spec, (input) => ${body});`)
  );

const WITH_VALUE = `export const live = implement(spec, (input) => service.send({ method: "GET", path: \`\${ME}/\${input.id}\` }));`;

test("a template of constants and placeholders, with its values in params, holds no value", () => {
  assert.deepEqual(
    judged(
      `service.send({ method: "GET", params: { id: input.id }, path: \`\${ME}/notes/{id}\` })`
    ),
    []
  );
});

test("requests that report limits follow the same path rules", () => {
  assert.equal(
    judged(
      'service.sendForLimits({ method: "GET", path: "/teams/" + input.id })'
    ).length,
    1
  );
  assert.deepEqual(
    judged(
      'service.sendForLimits({ method: "GET", path: "/teams/{id}", params: { id: input.id } })'
    ),
    []
  );
});

test("a value put in a path by a template, or by +, holds one", () => {
  const [found] = judged(
    `service.send({ method: "GET", path: \`\${ME}/notes/\${input.id}\` })`
  );
  assert.match(
    found ?? "",
    /^src\/functions\.ts:3: a request's path holds a value \(input\.id/u
  );
  assert.equal(
    judged(`service.send({ method: "GET", path: "/v1/notes/" + input.id })`)
      .length,
    1
  );
});

test("planted: a path that starts with a value of a helper's parameter", () => {
  const helper = `const at = (base: string) => ({ method: "GET", path: \`\${base}/notes\` });`;
  const found = valuesInPaths(
    worker(
      `${helper}\nexport const live = implement(spec, (input) => service.send(at(input.base)));`
    )
  );
  assert.equal(found.length, 1, found.join("\n"));
  // The same helper called only with what the worker wrote holds none.
  assert.deepEqual(
    valuesInPaths(
      worker(
        `${helper}\nexport const live = implement(spec, () => service.send(at(ME)));`
      )
    ),
    []
  );
});

test("planted: an UPPER_SNAKE local that holds a value is a value, not a constant", () => {
  assert.equal(
    judged(
      `{ const ID = input.id; return service.send({ method: "GET", path: \`\${ME}/notes/\${ID}\` }); }`
    ).length,
    1
  );
});

test("planted: a .path or a name ending in Path that holds a value is a value", () => {
  assert.equal(
    judged(`service.send({ method: "GET", path: input.path })`).length,
    1
  );
  assert.equal(
    judged(
      `{ const filePath = input.file; return service.send({ method: "GET", path: \`/files/\${filePath}\` }); }`
    ).length,
    1
  );
});

test("planted: a path joined from a value is a value; one joined from literals is not", () => {
  assert.equal(
    judged(
      `service.send({ method: "GET", path: ["", "notes", input.id].join("/") })`
    ).length,
    1
  );
  assert.deepEqual(
    judged(`service.send({ method: "GET", path: ["", "notes"].join("/") })`),
    []
  );
});

test("a path is followed through spreads, helpers, wrappers, tables and other files", () => {
  const files = [
    ...worker(
      [
        'import { Effect } from "effect";',
        'import { notesAt } from "./paths.ts";',
        'const TABLE = { a: "/v1/a", b: "/v1/b" };',
        'const send = Effect.fn("send")(function* (call: { path: string }) { return yield* service.send({ method: "GET", ...call }); });',
        "export const one = implement(spec, (input) => send({ path: TABLE[input.which] }));",
        'export const two = implement(spec, (input) => service.send({ method: "GET", ...notesAt(input.id) }));',
      ].join("\n")
    ),
    {
      path: "src/paths.ts",
      text: `import { ME } from "./service.ts";\nexport const notesAt = (id: string) => ({ params: { id }, path: \`\${ME}/notes/{id}\` });`,
    },
  ];
  assert.deepEqual(valuesInPaths(files), []);
  // The same wrapper handed a value: found, at the request it reaches.
  const valued = files.map((file) =>
    file.path === "src/functions.ts"
      ? {
          path: file.path,
          text: `${file.text}\nexport const three = implement(spec, (input) => send({ path: input.path }));`,
        }
      : file
  );
  assert.equal(valuesInPaths(valued).length, 1);
});

test("connect::request and web-sessions' requests are judged; other objects are not", () => {
  const files = [
    { path: "src/index.ts", text: PRIVATE },
    {
      path: "src/functions.ts",
      text: [
        'import { request } from "connect/contracts";',
        'import { json } from "web-sessions/contracts";',
        'import { defineSite } from "web-sessions/site";',
        'import { call } from "iii-effect/client";',
        'const site = defineSite({ id: "shop" });',
        'export const a = (input) => call(request, { method: "GET", path: input.path, service: "x" });',
        'export const b = (input) => call(json, { method: "GET", path: input.path });',
        'export const c = (input) => site.json({ method: "GET", path: input.path });',
        'export const d = (input) => site.run({ steps: [{ do: "json", method: "GET", path: input.path }] });',
        'export const e = (input) => ({ method: "GET", path: input.path });',
        "export const f = () => Schema.Struct({ method: Schema.String, path: Schema.String });",
      ].join("\n"),
    },
  ];
  assert.deepEqual(
    valuesInPaths(files).map((each) => each.split(":")[1]),
    ["6", "7", "8", "9"]
  );
});

test("a worker with payloads on is not held; one with payloads off is, unless it says why its paths are ids only", () => {
  assert.deepEqual(
    requestPathProblems("notes", worker(WITH_VALUE, PAYLOADS_ON), undefined),
    []
  );
  const [problem] = requestPathProblems("notes", worker(WITH_VALUE), undefined);
  assert.match(problem ?? "", /holds a value .*Fix: put each value in params/u);
  const reasoned = `${PRIVATE}// Request paths are ids only: every value in them is a note's id from the service.\n`;
  assert.deepEqual(
    requestPathProblems("notes", worker(WITH_VALUE, reasoned), undefined),
    []
  );
  const bare = `${PRIVATE}// Request paths are ids only: ids\n`;
  assert.match(
    requestPathProblems("notes", worker(WITH_VALUE, bare), undefined)[0] ?? "",
    /without saying why/u
  );
});

test("the pending list holds exact: a listed worker passes until its paths hold no value, then comes off", () => {
  assert.deepEqual(requestPathProblems("notes", worker(WITH_VALUE), "ids"), []);
  assert.match(
    requestPathProblems("notes", worker("export const x = 1;"), "words")[0] ??
      "",
    /no request path of it holds a value now\. Fix: take it off the list/u
  );
  assert.match(
    requestPathProblems("notes", worker(WITH_VALUE, PAYLOADS_ON), "ids")[0] ??
      "",
    /keeps payloads on\. Fix: take it off the list/u
  );
});

test("the pending list only shrinks: a new worker, or words relabelled to ids, fails", () => {
  const before = pendingOf('{ "a": "ids", "b": "words", "c": "words" }');
  assert.deepEqual(
    growth(before, pendingOf('{ "a": "ids", "c": "words" }')),
    []
  );
  assert.deepEqual(
    growth(before, pendingOf('{ "a": "words", "b": "words" }')),
    []
  );
  const grown = growth(
    before,
    pendingOf('{ "a": "ids", "b": "ids", "d": "ids" }')
  ).join("\n");
  assert.match(grown, /b was relabelled from words to ids/u);
  assert.match(grown, /d was added/u);
});

test("a file that does not parse is a finding, never a pass", () => {
  assert.equal(
    valuesInPaths([
      { path: "src/index.ts", text: PRIVATE },
      { path: "src/a.ts", text: "const = ;" },
    ]).length,
    1
  );
});

test("a function a factory returns, and a callback handed to the worker's own function, are followed to their calls", () => {
  const curried = [
    'const reader = (schema: unknown) => (request: { path: string }) => service.send({ method: "GET", ...request });',
    "const readNote = reader(1);",
  ];
  const handed = [
    `const under = (use: (at: { path: string }) => unknown) => use({ path: \`\${ME}/notes\` });`,
  ];
  const fixedPaths = valuesInPaths(
    worker(
      [
        ...curried,
        ...handed,
        "export const one = implement(spec, () => readNote({ path: ME }));",
        'export const two = implement(spec, () => under(({ path }) => service.send({ method: "GET", path })));',
      ].join("\n")
    )
  );
  assert.deepEqual(fixedPaths, []);
  const valued = valuesInPaths(
    worker(
      [
        ...curried,
        `const under = (id: string, use: (at: { path: string }) => unknown) => use({ path: \`\${ME}/\${id}\` });`,
        "export const one = implement(spec, (input) => readNote({ path: input.path }));",
        'export const two = implement(spec, (input) => under(input.id, ({ path }) => service.send({ method: "GET", path })));',
      ].join("\n")
    )
  );
  assert.equal(valued.length, 2, valued.join("\n"));
});

test("a method of an object a factory returns is followed to its calls, and what a method returns is read", () => {
  const site = [
    'import { Effect } from "effect";',
    'const siteOf = Effect.fn("siteOf")(function* (input: { site: string }) {',
    '  const root = "/ex/{cloudId}";',
    "  return {",
    `    issue: (key: string) => ({ params: { key }, path: \`\${root}/issue/{key}\` }),`,
    "    root,",
    '    send: (request: { path: string }) => service.send({ ...request, account: "a" }),',
    "  };",
    "});",
    "const comments = (at: { send: (r: { path: string }) => unknown; issue: (k: string) => { path: string } }, key: string) => at.send({ ...at.issue(key) });",
  ];
  const fixedPaths = valuesInPaths(
    worker(
      [
        ...site,
        `export const one = implement(spec, (input) => Effect.gen(function* () { const at = yield* siteOf(input); return yield* at.send({ method: "GET", path: \`\${at.root}/x\` }); }));`,
        "export const two = implement(spec, (input) => Effect.gen(function* () { const at = yield* siteOf(input); return yield* comments(at, input.key); }));",
      ].join("\n")
    )
  );
  assert.deepEqual(fixedPaths, []);
  const valued = valuesInPaths(
    worker(
      [
        ...site,
        `export const one = implement(spec, (input) => Effect.gen(function* () { const at = yield* siteOf(input); return yield* at.send({ method: "GET", path: \`\${at.root}/\${input.id}\` }); }));`,
      ].join("\n")
    )
  );
  assert.equal(valued.length, 1, valued.join("\n"));
});

test("a request whose path cannot be read is a finding, never a pass", () => {
  const [found] = judged(`service.send(fromElsewhere(input))`);
  assert.match(found ?? "", /a request's path cannot be read/u);
});
