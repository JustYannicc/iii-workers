// Proof on an engine with iii's queue worker: what iii offers in place of a cluster entity. Deposits
// to two accounts go through a `fifo` queue grouped by the account and through a `standard` queue;
// the consumer reads a balance, waits, and writes it back. Grouped, each account's deposits run one
// at a time in the order sent and none is lost; standard, they overlap. iii cannot delete a queue
// definition, so this runs only on a scratch engine (III_LIVE_ALLOW_RESIDUE=1).
import { Effect, Exit, Layer, Schema } from "effect";
import { layer } from "iii-effect";

import { defineQueue } from "../src/queue.ts";

if (process.env.III_LIVE_ALLOW_RESIDUE !== "1") {
  console.error(
    "iii cannot delete a queue definition, so this leaves two behind: run it on a scratch engine with III_LIVE_ALLOW_RESIDUE=1"
  );
  process.exit(2);
}

const NAME = `effx-cluster-${process.pid}`;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const DepositMessage = Schema.Struct({
  account: Schema.String,
  amount: Schema.Int,
});

/** One queue's consumer: a read-modify-write of the account's balance with a pause in between. */
const ledger = (type: "fifo" | "standard") => {
  const balances = new Map<string, number>();
  const order = new Map<string, number[]>();
  let handled = 0;
  const queue = defineQueue({
    config: {
      concurrency: 10,
      ...(type === "fifo"
        ? { message_group_field: "account", type: "fifo" as const }
        : { type: "standard" as const }),
    },
    description: `Applies a deposit, from a ${type} queue.`,
    id: `${NAME}::deposit-${type}`,
    name: `${NAME}-${type}`,
    payload: DepositMessage,
  });
  const consumer = queue.consume(({ account, amount }) =>
    Effect.gen(function* apply() {
      const before = balances.get(account) ?? 0;
      yield* Effect.sleep("30 millis");
      balances.set(account, before + amount);
      order.set(account, [...(order.get(account) ?? []), amount]);
      handled += 1;
    })
  );
  return { balances, consumer, handled: () => handled, order, queue, type };
};

const fifo = ledger("fifo");
const standard = ledger("standard");
const amounts = Array.from({ length: 10 }, (_, i) => i + 1);

const sendAndWait = (book: typeof fifo) =>
  Effect.gen(function* send() {
    // Sent one after another, alternating accounts, so the order sent is known.
    for (const amount of amounts) {
      for (const account of ["a", "b"]) {
        yield* book.queue.enqueue({ account, amount });
      }
    }
    yield* Effect.sync(book.handled).pipe(
      Effect.delay("100 millis"),
      Effect.repeat({ until: (n) => n === amounts.length * 2 }),
      Effect.timeout("60 seconds")
    );
    return {
      balances: Object.fromEntries(book.balances),
      inOrder: ["a", "b"].every(
        (account) =>
          JSON.stringify(book.order.get(account)) === JSON.stringify(amounts)
      ),
    };
  });

const main = Effect.gen(function* main() {
  const grouped = yield* sendAndWait(fifo);
  check(
    "fifo grouped by account: each account's deposits in the order sent, none lost",
    grouped.inOrder && grouped.balances.a === 55 && grouped.balances.b === 55,
    JSON.stringify(grouped.balances)
  );
  const plain = yield* sendAndWait(standard);
  check(
    "standard: deposits to one account overlap and updates are lost",
    plain.balances.a !== 55 || plain.balances.b !== 55,
    JSON.stringify(plain.balances)
  );
});

const live = Layer.mergeAll(fifo.consumer, standard.consumer).pipe(
  Layer.provideMerge(
    layer({
      description:
        "Live check of a grouped queue in place of a cluster entity.",
      name: NAME,
      version: "0.0.0-live",
    })
  )
);

const exit = await Effect.runPromiseExit(main.pipe(Effect.provide(live)));
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures.push("the script failed");
}
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
