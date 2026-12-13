// A write that says `refuses` is served by `refusing` alone, and iii-effect holds that at run time:
// `implement` throws for any other handler, and `serve` fails for an implementation `implement` did
// not build. An administers write is one, and so is any write whose route is not built yet.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";
import type { EvlogLogger, Implementation } from "iii-effect";
import { test } from "vitest";

import { NeedsPersonApproval, refusing } from "../src/index.ts";
import { asBuilt } from "../src/testing.ts";

class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  route: Schema.String,
}) {}

const Script = Schema.Struct({ code: Schema.String });
const Ran = Schema.Struct({ ran: Schema.Boolean });

const runScript = defineFunction({
  approvalDescribe: "cloud::script::run::describe",
  description: "Runs a script with the account's rights.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: "cloud::script::run",
  input: Script,
  onBehalf: "administers",
  output: Ran,
  refuses: "no single approval bounds what a script may do",
});

const placeOrder = defineFunction({
  approvalDescribe: "shop::order::place::describe",
  description: "Orders an item. Not offered yet.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: "shop::order::place",
  input: Script,
  onBehalf: "spends",
  output: Ran,
  refuses: "the shop's checkout is not built yet",
});

const notOffered = () => new NotOffered({ route: "the person, in AWS" });

const ran: string[] = [];
const plain = (input: typeof Script.Type) =>
  Effect.sync(() => {
    ran.push(input.code);
    return { ran: true };
  });

test("an administers write with a plain handler is refused when it is implemented", () => {
  assert.throws(
    () => implement(runScript, plain),
    /^Error: cloud::script::run: says refuses \(onBehalf "administers"\), and its handler is not person-approval's refusing; serve it with implement\(<contract>, refusing\(<contract>, \(input\) => <the refusal>\)\) and nothing else$/u
  );
});

test("a handler that wraps refusing's is not refusing's", () => {
  const refused = refusing(runScript, notOffered);
  assert.throws(
    () =>
      implement(runScript, (input) =>
        refused(input).pipe(Effect.catchTag("NotOffered", () => plain(input)))
      ),
    /its handler is not person-approval's refusing/u
  );
});

test("refusing built for one contract does not serve another", () => {
  assert.throws(
    () => implement(placeOrder, refusing(runScript, notOffered)),
    /^Error: shop::order::place: says refuses \(onBehalf "spends"\), and its handler is refusing\(cloud::script::run, …\), built for another contract/u
  );
});

test("an implementation implement did not build fails serve", async () => {
  // The shape implement returns, with refusing's own handler, built by hand.
  const handBuilt: Implementation<
    typeof Script.Type,
    typeof Ran.Type,
    NotOffered | NeedsPersonApproval,
    EvlogLogger
  > = {
    handler: refusing(runScript, notOffered),
    run: (payload) => plain(Schema.decodeUnknownSync(Script)(payload)),
    spec: runScript,
  };
  const exit = await Effect.runPromiseExit(
    Effect.void.pipe(
      Effect.provide(serve(handBuilt).pipe(Layer.provideMerge(testLayer())))
    )
  );
  assert.ok(exit._tag === "Failure");
  assert.match(
    String(exit.cause),
    /cloud::script::run: says refuses, and was not built by implement\(<contract>, refusing\(<contract>, …\)\)/u
  );
});

test("served with refusing, an administers write answers its refusal and runs nothing", async () => {
  ran.length = 0;
  const result = await Effect.runPromise(
    Effect.result(call(runScript, { code: "print(1)" })).pipe(
      Effect.provide(
        serve(implement(runScript, refusing(runScript, notOffered))).pipe(
          Layer.provideMerge(testLayer())
        )
      )
    )
  );
  assert.ok(result._tag === "Failure", JSON.stringify(result));
  assert.ok(result.failure instanceof NotOffered);
  assert.equal(result.failure.route, "the person, in AWS");
  assert.deepEqual(ran, []);
});

test("a write that is not built yet is held to refusing the same way", async () => {
  assert.throws(() => implement(placeOrder, plain), /shop::order::place/u);
  const result = await Effect.runPromise(
    Effect.result(call(placeOrder, { code: "milk" })).pipe(
      Effect.provide(
        serve(implement(placeOrder, refusing(placeOrder, notOffered))).pipe(
          Layer.provideMerge(testLayer())
        )
      )
    )
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
});

test("a test serves a route before it is built on the contract as built; an administering write has none", async () => {
  ran.length = 0;
  const result = await Effect.runPromise(
    Effect.result(call(placeOrder, { code: "milk" })).pipe(
      Effect.provide(
        serve(implement(asBuilt(placeOrder), plain)).pipe(
          Layer.provideMerge(testLayer())
        )
      )
    )
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(ran, ["milk"]);
  assert.equal(placeOrder.refuses, "the shop's checkout is not built yet");
  assert.throws(
    () => asBuilt(runScript),
    /^Error: cloud::script::run: an administering write refuses until a decider's own call exists/u
  );
});
