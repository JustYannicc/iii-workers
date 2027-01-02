// Contracts and settings refuse schemas whose JSON form admits NaN and ±Infinity, and a contract
// refuses a `refuses` that is not on a write marked onBehalf.
import assert from "node:assert/strict";

import { Effect, Schema } from "effect";
import { test } from "vitest";

import { registration } from "../src/contract.ts";
import { defineFunction, defineSettings } from "../src/index.ts";
import type { OnBehalf } from "../src/index.ts";
import { viewMetadata } from "../src/view.ts";

const Ok = Schema.Struct({ amount: Schema.Finite, count: Schema.Int });
// @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction and defineSettings must refuse
const Bad = Schema.Struct({ amount: Schema.Number });
const advice =
  /admits NaN and ±Infinity at .*amount.*use Schema\.Finite, or Schema\.Int/u;

test("a contract with Schema.Number anywhere is refused, with what to use instead", () => {
  for (const place of ["input", "output", "error"] as const) {
    assert.throws(
      () =>
        defineFunction({
          description: "x",
          id: `test::${place}`,
          input: Ok,
          output: Ok,
          [place]:
            place === "error"
              ? Schema.Struct({
                  _tag: Schema.Literal("E"),
                  // @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction and defineSettings must refuse
                  amount: Schema.Number,
                })
              : Bad,
        }),
      (thrown: unknown) =>
        thrown instanceof Error &&
        thrown.message.startsWith(`test::${place} ${place}:`) &&
        advice.test(thrown.message)
    );
  }
});

test("a contract with Schema.Finite and Schema.Int is accepted", () => {
  assert.doesNotThrow(() =>
    defineFunction({ description: "x", id: "test::ok", input: Ok, output: Ok })
  );
});

test("settings with Schema.Number are refused the same way", () => {
  assert.throws(
    () =>
      defineSettings({
        description: "x",
        schema: Schema.Struct({
          // @effect-diagnostics-next-line schemaNumber:off -- Schema.Number is what defineFunction and defineSettings must refuse
          amount: Schema.Number.pipe(
            Schema.withDecodingDefaultKey(Effect.succeed(1))
          ),
        }),
      }),
    (thrown: unknown) => thrown instanceof Error && advice.test(thrown.message)
  );
  assert.doesNotThrow(() =>
    defineSettings({
      description: "x",
      schema: Schema.Struct({
        amount: Schema.Finite.pipe(
          Schema.withDecodingDefaultKey(Effect.succeed(1))
        ),
      }),
    })
  );
});

const shownBy = (fields: {
  readonly byNameOnly?: string;
  readonly onBehalf?: OnBehalf;
  readonly private?: boolean;
  readonly readOnly?: boolean;
}) =>
  defineFunction({
    description: "x",
    id: "test::view",
    input: Ok,
    output: Ok,
    ...fields,
  });

// Prevents: a list somebody forgot opening a person's pictures to every agent.
test("a byNameOnly read tells the engine why, and no mark that opens it", () => {
  const spec = shownBy({ byNameOnly: "It shows a person's pictures" });
  // Also when somebody adds the marks past defineFunction.
  const added = { ...spec, onBehalf: "nobody_else", readOnly: true } as const;
  for (const each of [spec, added]) {
    const metadata = viewMetadata(each, "test");
    assert.equal(metadata?.by_name_only, "It shows a person's pictures");
    for (const opens of ["read_only", "on_behalf"]) {
      assert.ok(!Object.hasOwn(metadata, opens), opens);
    }
  }
  assert.equal(
    viewMetadata(shownBy({ readOnly: true }), "test")?.by_name_only,
    undefined
  );
});

test("byNameOnly beside a mark that opens it, on an event, or without a reason, is refused", () => {
  const byNameOnly = "It shows a person's pictures";
  for (const other of [
    { readOnly: true },
    { readOnly: false },
    { onBehalf: "nobody_else" },
    { onBehalf: "sends" },
    { private: true },
  ] as const) {
    assert.throws(
      () => shownBy({ byNameOnly, ...other }),
      /test::view: byNameOnly is for a read, and stands in place of readOnly/u
    );
  }
  assert.throws(
    () => shownBy({ byNameOnly: "  " }),
    /test::view: byNameOnly needs why/u
  );
});

const marked = (fields: {
  readonly onBehalf?: OnBehalf;
  readonly refuses?: string;
  readonly approvedBy?: string;
  readonly calledBy?: string;
  readonly callers?: "any" | "app";
  readonly keeps?: string;
}) =>
  defineFunction({
    description: "x",
    id: "test::order",
    input: Ok,
    output: Ok,
    ...fields,
  });

test("refuses is kept beside every onBehalf mark, and stays off the registration", () => {
  for (const onBehalf of [
    "spends",
    "sends",
    "acts_physically",
    "deletes_for_good",
    "administers",
    "sends_to_person",
    "nobody_else",
  ] as const) {
    const spec = marked({ onBehalf, refuses: "Ordering is not built yet" });
    assert.equal(spec.refuses, "Ordering is not built yet");
    // The engine sees what the function does in a person's name, not that its route is missing.
    assert.deepEqual(viewMetadata(spec, "test"), { on_behalf: onBehalf });
  }
  assert.equal(marked({ onBehalf: "nobody_else" }).onBehalf, "nobody_else");
});

test("approvedBy names the hub of a send, spend, physical act or deletion for good, and is kept", () => {
  for (const onBehalf of [
    "spends",
    "sends",
    "acts_physically",
    "deletes_for_good",
  ] as const) {
    assert.equal(
      marked({ approvedBy: "hub::send", onBehalf }).approvedBy,
      "hub::send"
    );
  }
  assert.equal(marked({ onBehalf: "sends" }).approvedBy, undefined);
});

test("approvedBy on any other mark, without a mark, or blank, is refused", () => {
  const other =
    /test::order: approvedBy is only for a write marked onBehalf "spends", "sends", "acts_physically" or "deletes_for_good"/u;
  for (const onBehalf of [
    "administers",
    "sends_to_person",
    "nobody_else",
  ] as const) {
    assert.throws(
      () => marked({ approvedBy: "hub::send", onBehalf, refuses: "Not yet" }),
      other,
      onBehalf
    );
  }
  assert.throws(() => marked({ approvedBy: "hub::send" }), other);
  assert.throws(
    () => marked({ approvedBy: " ", onBehalf: "sends" }),
    /test::order: approvedBy needs the hub function's full id/u
  );
});

test("keeps says why nothing is lost, for a nobody_else write only, and stays off the registration", () => {
  const spec = marked({
    keeps: "It can be added again",
    onBehalf: "nobody_else",
  });
  assert.equal(spec.keeps, "It can be added again");
  assert.deepEqual(viewMetadata(spec, "test"), { on_behalf: "nobody_else" });
  const elsewhere =
    /test::order: keeps is only for a write marked onBehalf "nobody_else"/u;
  for (const onBehalf of [
    "spends",
    "sends",
    "acts_physically",
    "deletes_for_good",
    "sends_to_person",
  ] as const) {
    assert.throws(() => marked({ keeps: "x", onBehalf }), elsewhere, onBehalf);
  }
  assert.throws(() => marked({ keeps: "x" }), elsewhere);
  assert.throws(
    () => marked({ keeps: " ", onBehalf: "nobody_else" }),
    /test::order: keeps needs why nothing is lost for good/u
  );
});

test("calledBy says who calls a deletion for good no agent can, and goes on the registration", () => {
  const calledBy = "The person, by a button on the worker's page";
  const spec = marked({ calledBy, onBehalf: "deletes_for_good" });
  assert.equal(spec.calledBy, calledBy);
  assert.deepEqual(viewMetadata(spec, "test"), {
    called_by: calledBy,
    on_behalf: "deletes_for_good",
  });
  const elsewhere =
    /test::order: calledBy is only for a write marked onBehalf "deletes_for_good" or "sends"/u;
  for (const onBehalf of ["spends", "nobody_else"] as const) {
    assert.throws(() => marked({ calledBy, onBehalf }), elsewhere, onBehalf);
  }
  assert.throws(() => marked({ calledBy }), elsewhere);
  assert.throws(
    () => marked({ calledBy: "  ", onBehalf: "deletes_for_good" }),
    /test::order: calledBy needs who calls it, and why not an agent/u
  );
  assert.throws(
    () =>
      marked({
        approvedBy: "hub::delete",
        calledBy,
        onBehalf: "deletes_for_good",
      }),
    /calledBy says that nobody is asked, approvedBy that its hub asked the person; keep one/u
  );
});

test("calledBy stands on a send only where serve keeps everybody but its page out", () => {
  const calledBy = "The person, by a click on the worker's page";
  const spec = marked({ calledBy, callers: "app", onBehalf: "sends" });
  assert.deepEqual(viewMetadata(spec, "test"), {
    called_by: calledBy,
    caller_bound: true,
    callers: "app",
    on_behalf: "sends",
  });
  for (const callers of [undefined, "any"] as const) {
    assert.throws(
      () =>
        marked({
          calledBy,
          onBehalf: "sends",
          ...(callers !== undefined && { callers }),
        }),
      /test::order: a send says calledBy only beside callers: "app"/u
    );
  }
});

test("an administers write without refuses is refused: it always refuses for now", () => {
  assert.throws(
    () => marked({ onBehalf: "administers" }),
    /test::order: onBehalf "administers" always refuses for now; say why with refuses: "…" and serve it with person-approval's refusing/u
  );
  assert.equal(
    marked({ onBehalf: "administers", refuses: "No approval bounds it" })
      .onBehalf,
    "administers"
  );
});

test("refuses on a readOnly function, without a mark, or without a reason, is refused", () => {
  const refused =
    /test::order: refuses is only for a write, marked onBehalf as what it would be; never for one that is readOnly or unmarked/u;
  assert.throws(() => marked({ refuses: "Not built" }), refused);
  assert.throws(
    () =>
      defineFunction({
        description: "x",
        id: "test::order",
        input: Ok,
        onBehalf: "nobody_else",
        output: Ok,
        readOnly: true,
        refuses: "Not built",
      }),
    refused
  );
  assert.throws(
    () => marked({ onBehalf: "spends", refuses: "  " }),
    /test::order: refuses needs the reason/u
  );
});

test("returnsCredential is kept and goes on the registration; blank is refused", () => {
  const spec = defineFunction({
    description: "x",
    id: "test::codes",
    input: Ok,
    output: Ok,
    readOnly: true,
    returnsCredential: "An administrator handing codes to a locked-out user",
  });
  assert.equal(
    spec.returnsCredential,
    "An administrator handing codes to a locked-out user"
  );
  assert.deepEqual(viewMetadata(spec, "test"), {
    read_only: true,
    returns_credential: "An administrator handing codes to a locked-out user",
  });
  assert.throws(
    () =>
      defineFunction({
        description: "x",
        id: "test::codes",
        input: Ok,
        output: Ok,
        returnsCredential: " ",
      }),
    /test::codes: returnsCredential needs who the credential is for/u
  );
});

test("a flow's declaration goes on the registration", () => {
  const flow = { id: "orders", stages: [] };
  const spec = defineFunction({
    description: "x",
    flow,
    id: "orders::get",
    input: Ok,
    output: Ok,
    readOnly: true,
  });
  assert.deepEqual(viewMetadata(spec, "test"), { flow, read_only: true });
});

test("a notification way names itself and never admits observers", () => {
  const way = defineFunction({
    callerBound: true,
    description: "Tell the person.",
    id: "test::tell",
    input: Ok,
    notificationWay: { name: "Phone", titles: false },
    output: Ok,
  });
  const offered = registration(way, viewMetadata(way, "test"));
  assert.ok("observable" in offered);
  assert.equal(offered.observable, false);
  assert.deepEqual(offered.metadata, {
    caller_bound: true,
    notification_way: { name: "Phone", titles: false },
  });
});

/** The metadata the engine lists for a contract with these fields. */
const listed = (fields: Partial<Parameters<typeof defineFunction>[0]>) =>
  viewMetadata(
    defineFunction({
      description: "x",
      id: "test::order",
      input: Ok,
      output: Ok,
      ...fields,
    }),
    "test"
  );

test("a title goes on the registration; one iii would not take is refused", () => {
  // Counted in characters, as iii counts, not in UTF-16 units.
  for (const title of ["Skip only the next run", "🔔".repeat(40)]) {
    assert.deepEqual(listed({ title }), { title });
  }
  for (const title of [
    "",
    " ",
    "a".repeat(41),
    "Pay a bill.",
    " Pay a bill",
    "Pay\na bill",
  ]) {
    assert.throws(
      () => listed({ title }),
      /test::order: title ".*" is not 1 to 40 characters on one plain line, without a period at the end/u,
      title
    );
  }
});

test("callerBound goes on the registration, by itself for callers app and approvedBy", () => {
  assert.deepEqual(listed({ callerBound: true }), { caller_bound: true });
  assert.deepEqual(listed({ callers: "app" }), {
    caller_bound: true,
    callers: "app",
  });
  assert.deepEqual(listed({ approvedBy: "hub::send", onBehalf: "sends" }), {
    approved_by: "hub::send",
    caller_bound: true,
    on_behalf: "sends",
  });
  // Any worker may call these, approval-gate in a client's place included.
  assert.equal(listed({}), undefined);
  assert.deepEqual(listed({ callers: "any" }), { callers: "any" });
  assert.equal(
    listed({ callerBound: { no: "it only logs who asked" } }),
    undefined
  );
});

test("callerBound survives a spread contract, and is refused where it contradicts itself or says no why", () => {
  const base = { description: "x", id: "test::order", input: Ok, output: Ok };
  const kept = defineFunction({ ...base, callerBound: true });
  assert.equal(
    defineFunction({ ...kept, id: "test::order2" }).callerBound,
    true
  );
  assert.throws(
    () => defineFunction({ ...base, callerBound: { no: " " } }),
    /test::order: callerBound\.no needs why/u
  );
  assert.throws(
    () =>
      defineFunction({
        ...base,
        callerBound: { no: "it only logs who asked" },
        callers: "app",
      }),
    /test::order: callers "app" and approvedBy let one caller in/u
  );
});
