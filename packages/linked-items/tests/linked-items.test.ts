// Who is asked for what, and what is left when an account hangs or is refused. Time is the
// test's: nothing here waits.
import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { firstAnswer, inOrder, readInTurn, titleLine } from "../src/index.ts";

const late = (waitedFor: string) => `late: ${waitedFor}`;
const item = (id: string) => ({ id });
type Items = readonly { readonly id: string }[];
type Tell = (found: Items) => void;
/** An account that knows these. */
const knows = (tell: Tell, items: Items) =>
  Effect.sync(() => {
    tell(items);
    return true;
  });
const on = (...accounts: string[]) => Effect.succeed(() => accounts);

/** Runs `work`, with 20 seconds going by while it waits. */
const passing = async <A, E>(work: Effect.Effect<A, E>) =>
  await Effect.runPromise(
    Effect.gen(function* whileTimePasses() {
      const running = yield* Effect.forkChild(Effect.result(work));
      for (let second = 0; second < 20; second += 1) {
        yield* TestClock.adjust("1 second");
      }
      return yield* Fiber.join(running);
    }).pipe(Effect.provide(TestClock.layer()))
  );

test("an account is asked for what the ones before it didn't know", async () => {
  const asked: string[] = [];
  const read = await passing(
    readInTurn({
      accounts: on("one", "two", "three"),
      ask: (account, { items }, tell: Tell) => {
        asked.push(`${account}: ${items.map(({ id }) => id).join(" ")}`);
        return knows(tell, account === "one" ? items.slice(0, 1) : items);
      },
      groups: [{ host: "a", items: [item("1"), item("2")] }],
      late,
    })
  );
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success, {
    found: [item("1"), item("2")],
    unreached: [],
    unread: [],
  });
  assert.deepEqual(asked, ["one: 1 2", "two: 2"]);
});

test("a host that hangs costs no other host its answer, and gets no more once time is up", async () => {
  const asked: string[] = [];
  const hanging = Array.from({ length: 9 }, (_, n) => ({
    host: "hangs",
    items: [item(`h${n}`)],
  }));
  const read = await passing(
    readInTurn({
      accounts: on("work"),
      ask: (_, { host, items }, tell: Tell) => {
        asked.push(host);
        return host === "hangs" ? Effect.never : knows(tell, items);
      },
      groups: [...hanging, { host: "answers", items: [item("1")] }],
      late,
    })
  );
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success.found, [item("1")]);
  // It may know them: nobody could ask.
  assert.equal(read.success.unread.length, 9);
  assert.equal(asked.filter((host) => host === "hangs").length, 4);
});

test("an account that hangs leaves the next one its turn, and what is known stays", async () => {
  const accounts = on("one", "two", "three");
  const groups = [{ host: "a", items: [item("1"), item("2")] }];
  const read = await passing(
    readInTurn({
      accounts,
      ask: (account, { items }, tell: Tell) =>
        account === "two"
          ? Effect.never
          : knows(
              tell,
              items.filter(({ id }) => id === (account === "one" ? "1" : "2"))
            ),
      groups,
      late,
    })
  );
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success, {
    found: [item("1"), item("2")],
    unreached: [],
    unread: [],
  });
  // The last one hangs: the first one's answer is kept.
  const kept = await passing(
    readInTurn({
      accounts,
      ask: (account, { items }, tell: Tell) =>
        account === "one" ? knows(tell, items.slice(0, 1)) : Effect.never,
      groups,
      late,
    })
  );
  assert.ok(kept._tag === "Success");
  assert.deepEqual(kept.success, {
    found: [item("1")],
    unreached: [],
    unread: ["2"],
  });
  const found = await passing(
    firstAnswer({
      accounts: Effect.succeed(["one", "two"]),
      ask: (account) =>
        account === "one" ? Effect.never : Effect.succeed(account),
      late,
    })
  );
  assert.ok(found._tag === "Success");
  assert.equal(found.success, "two");
});

test("it fails only when nobody answered, with the first refusal", async () => {
  const read = async (
    answers: Readonly<Record<string, "gone" | "away" | "no">>
  ) =>
    await passing(
      readInTurn({
        accounts: on(...Object.keys(answers)),
        ask: (account) => {
          const answer = answers[account];
          if (answer === "no") {
            return Effect.fail(`refused ${account}`);
          }
          return Effect.succeed(answer === "gone");
        },
        groups: [{ host: "a", items: [item("1")] }],
        late,
      })
    );
  // That one doesn't show it is an answer, but the refused one may.
  const gone = await read({ one: "no", two: "gone" });
  assert.ok(gone._tag === "Success");
  assert.deepEqual(gone.success, { found: [], unreached: [], unread: ["1"] });
  const nowhere = await read({ one: "gone", two: "gone" });
  assert.ok(nowhere._tag === "Success");
  assert.deepEqual(nowhere.success, {
    found: [],
    unreached: [],
    unread: [],
  });
  // An account that doesn't reach the host is none.
  const refused = await read({ one: "away", three: "no", two: "no" });
  assert.ok(refused._tag === "Failure");
  assert.equal(refused.failure, "refused three");
  const away = await read({ one: "away" });
  assert.ok(away._tag === "Success");
  assert.deepEqual(away.success, { found: [], unreached: ["1"], unread: [] });
  // With nothing to ask, nobody is needed.
  const nothing = await passing(
    readInTurn({
      accounts: Effect.fail("connect is away"),
      ask: () => Effect.fail("no"),
      groups: [],
      late,
    })
  );
  assert.equal(nothing._tag, "Success");
  const nobody = await passing(
    firstAnswer({
      accounts: Effect.succeed([]),
      ask: () => Effect.fail("no"),
      late,
    })
  );
  assert.ok(nobody._tag === "Success");
  assert.equal(nobody.success, undefined);
  const slow = await passing(
    firstAnswer({
      accounts: Effect.succeed(["one"]),
      ask: () => Effect.never,
      late,
    })
  );
  assert.ok(slow._tag === "Failure");
  assert.equal(slow.failure, "late: answer");
});

test("what an account told stays when it hangs or is refused after it", async () => {
  for (const rest of [Effect.never, Effect.fail("no")]) {
    // oxlint-disable-next-line no-await-in-loop -- each has a clock of its own.
    const read = await passing(
      readInTurn({
        accounts: on("one"),
        ask: (_, { items }, tell: Tell) =>
          knows(tell, items.slice(0, 1)).pipe(Effect.andThen(rest)),
        groups: [{ host: "a", items: [item("1"), item("2")] }],
        late,
      })
    );
    assert.ok(read._tag === "Success");
    assert.deepEqual(read.success, {
      found: [item("1")],
      unreached: [],
      unread: ["2"],
    });
  }
});

test("a slow list of accounts takes its time from the same 20 seconds", async () => {
  const slowly = on("one").pipe(Effect.delay("6 seconds"));
  const read = await passing(
    readInTurn({
      accounts: slowly,
      ask: (_, { items }, tell: Tell) =>
        items[0]?.id === "1" ? knows(tell, items) : Effect.never,
      groups: [
        { host: "a", items: [item("1")] },
        { host: "a", items: [item("2")] },
      ],
      late,
    })
  );
  assert.ok(read._tag === "Success");
  assert.deepEqual(read.success, {
    found: [item("1")],
    unreached: [],
    unread: ["2"],
  });
  // It gets half: what it leaves would be too little to ask anybody.
  const slower = await passing(
    firstAnswer({
      accounts: Effect.succeed(["one"]).pipe(Effect.delay("12 seconds")),
      ask: Effect.succeed,
      late,
    })
  );
  assert.ok(slower._tag === "Failure");
  assert.equal(slower.failure, "late: accounts");
});

test("an answer has the order of the call, and each id once", () => {
  const items = ["3", "1", "2", "3", "4"].map(item);
  const read = { found: [item("1"), item("3")], unread: ["2", "3"] };
  const why = { message: "a number", reason: "invalid_key" } as const;
  // What was answered, or may be there, was asked about.
  const refused = new Map([
    ["4", why],
    ["1", why],
    ["2", why],
  ]);
  assert.deepEqual(inOrder(items, read, refused), {
    items: [item("3"), item("1")],
    refused: [{ id: "4", ...why }],
    unread: ["2"],
  });
  assert.deepEqual(inOrder(items, read).refused, []);
});

test("a title is one line of at most 300 characters, cut between two of them", () => {
  assert.equal(titleLine(" Fix\nthe  till "), "Fix the till");
  assert.equal(titleLine("é".repeat(400)), `${"é".repeat(299)}…`);
  const family = "👩‍👩‍👧";
  const cut = titleLine(family.repeat(60));
  assert.equal(cut.replaceAll(family, ""), "…");
});
