// A flow on an event: each expense submitted is checked against a limit, asked about over it,
// with a reminder, and paid. One record per expense, keyed by its id.
import { Effect, Layer, Schema } from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  defineSettings,
  implement,
  observe,
  serve,
} from "iii-effect";
import { defineFlow, goto } from "iii-effect-flow";

const Expense = Schema.Struct({
  amount: Schema.Finite,
  id: Schema.String,
  payee: Schema.String,
});

// Functions other workers serve. These ids stand in for whatever the engine has.
export const submitted = defineFunction({
  description: "Takes an expense someone submitted.",
  id: "forms::expense",
  input: Expense,
  output: Schema.Struct({ ok: Schema.Boolean }),
});
export const chatAsk = defineFunction({
  description: "Puts a question to the person in chat, one per key.",
  id: "chat::ask",
  input: Schema.Struct({
    answerWith: Schema.String,
    body: Schema.optionalKey(Schema.String),
    key: Schema.String,
    options: Schema.Array(Schema.String),
    title: Schema.String,
  }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});
export const notify = defineFunction({
  description: "Tells the person something, once per key.",
  id: "chat::notify",
  input: Schema.Struct({ idempotencyKey: Schema.String, text: Schema.String }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});
export const transfer = defineFunction({
  description: "Pays someone, once per key.",
  id: "bank::transfer",
  input: Schema.Struct({
    amount: Schema.Finite,
    idempotencyKey: Schema.String,
    to: Schema.String,
  }),
  output: Schema.Struct({ ok: Schema.Boolean }),
});

// In iii's console, under the worker's configuration; a change applies on the next read.
export const settings = defineSettings({
  description: "How expenses are paid.",
  schema: Schema.Struct({
    limit: Schema.Finite.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(500))
    ),
    remindAfterHours: Schema.Int.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(24))
    ),
  }),
});

export const expenses = defineFlow({
  // Names the functions (expenses::…) and the state scopes (flow.expenses…).
  id: "expenses",
  // The name of the worker that serves it.
  worker: "expenses",
  description: "Pays expenses, asking first over a limit",
  data: Expense,
  // How a question reaches the person; see Questions to a person.
  askWith: (question) => call(chatAsk, question).pipe(Effect.asVoid),
  start: "check",
  stages: {
    check: {
      label: "Over the limit?",
      next: ["approve", "pay"],
      run: (expense) =>
        settings.get.pipe(
          Effect.map((s) =>
            expense.amount > s.limit ? goto("approve") : goto("pay")
          )
        ),
    },
    approve: {
      label: "Ask me whether to pay",
      next: ["pay", "refused"],
      ask: (expense) => ({
        options: ["pay", "refuse"],
        title: `Pay ${expense.amount} to ${expense.payee}?`,
      }),
      answer: (_, { choice }) =>
        choice === "pay" ? goto("pay") : goto("refused"),
      remind: {
        after: settings.get.pipe(
          Effect.map((s) => `${s.remindAfterHours} hours` as const)
        ),
        calls: [notify],
        run: (expense, { idempotencyKey }) =>
          call(notify, {
            idempotencyKey,
            text: `Still waiting: ${expense.payee}`,
          }).pipe(Effect.asVoid),
      },
    },
    pay: {
      label: "Pay it",
      next: ["paid"],
      calls: [transfer],
      run: (expense, { idempotencyKey }) =>
        call(transfer, {
          amount: expense.amount,
          idempotencyKey,
          to: expense.payee,
        }).pipe(Effect.as(goto("paid"))),
    },
    paid: "end",
    refused: "end",
  },
});

// The trigger: a function of this worker that observes the event and starts a record. An
// observer hands its target `{ input }`, the source's input; a delivery seen twice starts one.
export const onExpense = defineFunction({
  description: "Starts paying an expense that was submitted.",
  error: CallFailed,
  id: "expenses::on-expense",
  input: Schema.Struct({ input: Expense }),
  output: Schema.Struct({ started: Schema.Boolean }),
});
const onExpenseLive = implement(onExpense, ({ input }) =>
  expenses.start(input.id, input).pipe(
    Effect.map((started) => ({ started })),
    Effect.orDie
  )
);

/** The worker's functions. Its `main.ts`: `runMain(ExpensesLive.pipe(Layer.provide(layer({ … }))))`. */
export const ExpensesLive = serve(onExpenseLive).pipe(
  Layer.merge(
    Layer.effectDiscard(
      observe(submitted, onExpense, {
        id: "expenses::on-expense@forms::expense",
      })
    )
  ),
  Layer.provideMerge(expenses.layer),
  Layer.provide(settings.layer)
);
