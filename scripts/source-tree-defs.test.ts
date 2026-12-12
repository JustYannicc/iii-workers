import assert from "node:assert/strict";
import { test } from "node:test";

import { definedIds, handlersOf } from "./source-tree-defs.ts";
import type { Handler } from "./source-tree-defs.ts";
import { callsIn, callsWithin, within } from "./source-tree.ts";

const only = (text: string): Handler => {
  const [handler, ...more] = handlersOf(text, "a.ts");
  assert.ok(handler);
  assert.equal(more.length, 0);
  return handler;
};

const firstOf = (text: string) => {
  const { first } = only(text);
  return first && [first.kind, first.path.join("."), first.firstArg];
};

await test("handlersOf gives the range of each handler", () => {
  const text = [
    "export const placeLive = implement(placeOrder, (input) =>",
    "  Effect.gen(function* () {",
    "    yield* requirePersonApproval(placeOrder);",
    "  })",
    ");",
    "export const a = implement(contracts.a, (input) => one(input));",
    "export const b = implement(b, handleB);",
    "const handleB = (input) => two(input);",
  ].join("\n");
  const handlers = handlersOf(text, "a.ts");
  assert.deepEqual(
    handlers.map((handler) => handler.contract),
    ["placeOrder", "contracts.a", "b"]
  );
  const calls = callsIn(text, "a.ts");
  const inside = (name: string) =>
    handlers
      .filter((handler) =>
        calls.some((call) => call.callee === name && within(handler, call))
      )
      .map((handler) => handler.contract);
  assert.deepEqual(inside("requirePersonApproval"), ["placeOrder"]);
  assert.deepEqual(inside("one"), ["contracts.a"]);
  // A handler passed by name is the function of that name in the file.
  assert.deepEqual(inside("two"), ["b"]);
});

await test("a handler nested in a handler is within both, and listed after the outer one", () => {
  const text =
    "implement(outer, () => serve(implement(inner, () => spend(x))));";
  const handlers = handlersOf(text, "a.ts");
  const spend = callsIn(text, "a.ts").find((call) => call.callee === "spend");
  assert.ok(spend);
  assert.deepEqual(
    handlers
      .filter((handler) => within(handler, spend))
      .map((handler) => handler.contract),
    ["outer", "inner"]
  );
});

await test("a generator handler's first is its first yield*, with the call it delegates to", () => {
  const text = [
    "implement(placeOrder, function* (order) {",
    "  const later = function* () { yield* early(order); };",
    "  yield* requirePersonApproval(order);",
    "  yield* charge(order);",
    "});",
  ].join("\n");
  const { first } = only(text);
  assert.deepEqual(
    first && [first.kind, first.callee, first.firstArg, first.line],
    ["yield*", "requirePersonApproval", "order", 3]
  );
});

await test("a handler returning Effect.gen has the generator's statements in order as its body", () => {
  const generator = [
    "Effect.gen(function* () {",
    "  const log = yield* EvlogLogger;",
    "  log.set({ order: input.id });",
    "  const x = input.a;",
    "  yield* requirePersonApproval(order);",
    "  yield* charge(x);",
    "})",
  ].join("\n");
  const kinds = [
    "VariableDeclaration",
    "ExpressionStatement",
    "VariableDeclaration",
    "ExpressionStatement",
    "ExpressionStatement",
  ];
  for (const text of [
    `implement(placeOrder, (input) => ${generator});`,
    `implement(placeOrder, (input) => ${generator}.pipe(Effect.withSpan("place")));`,
    `implement(placeOrder, (input) => { return ${generator}; });`,
  ]) {
    const handler = only(text);
    assert.deepEqual(
      handler.body.map((statement) => statement.type),
      kinds
    );
    assert.deepEqual(firstOf(text), ["yield*", "EvlogLogger", undefined]);
  }
});

await test("an expression-bodied handler has one statement, and its first call", () => {
  const text = "implement(get, (input) => Effect.succeed(lookUp(input)));";
  const [statement, ...more] = only(text).body;
  assert.equal(statement?.type, "ReturnStatement");
  assert.equal(more.length, 0);
  assert.deepEqual(firstOf(text), ["call", "Effect.succeed", undefined]);
  // Of a chain, the call it starts from.
  assert.deepEqual(
    firstOf("implement(get, (input) => fetchIt(input).pipe(Effect.map(f)));"),
    ["call", "fetchIt", "input"]
  );
  // A block body's first call, by where it starts.
  assert.deepEqual(
    firstOf(
      "implement(get, (input) => { const a = input.a; return send(a, b); });"
    ),
    ["call", "send", "a"]
  );
});

await test("a handler passed by name is the file's function of that name, body and all", () => {
  const text = [
    "export const live = implement(placeOrder, place);",
    "function* place(order) { yield* requirePersonApproval(order); }",
  ].join("\n");
  const handler = only(text);
  assert.equal(handler.node.type, "FunctionDeclaration");
  assert.equal(handler.body.length, 1);
  assert.deepEqual(firstOf(text), ["yield*", "requirePersonApproval", "order"]);
});

await test("callsWithin a handler's node gives its calls with their member chains", () => {
  const handler = only(
    "implement(sync, (input) => Effect.gen(function* () { yield* iii.call(x); yield* client.trigger(y); }));\nafter(z);"
  );
  assert.deepEqual(
    callsWithin(handler.node).map((call) => [
      call.path.join("."),
      call.firstArg,
    ]),
    [
      ["Effect.gen", undefined],
      ["iii.call", "x"],
      ["client.trigger", "y"],
    ]
  );
});

await test("definedIds reads each defineFunction's id and the name it is exported as", () => {
  const text = [
    'const ID = "shop::refund";',
    'export const place = defineFunction({ id: "shop::place", input });',
    "export const list = defineFunction<Order>({ id: `shop::list`, input });",
    "const refund = defineFunction({ ...base, id: ID });",
    `const built = defineFunction({ id: \`shop::\${verb}\` });`,
    'const hidden = defineFunction({ id: "shop::hidden" });',
    "export { refund as refundOrder };",
  ].join("\n");
  assert.deepEqual(
    definedIds(text, "a.ts").map(({ exportedAs, id, line }) => [
      id,
      exportedAs,
      line,
    ]),
    [
      ["shop::place", "place", 2],
      ["shop::list", "list", 3],
      ["shop::refund", "refundOrder", 4],
      [undefined, undefined, 5],
      ["shop::hidden", undefined, 6],
    ]
  );
});
