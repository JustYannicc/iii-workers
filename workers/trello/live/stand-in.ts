// A stand-in for connect and for two Trello accounts, one of them on two boards, all in memory
// (tests/fake-boards.ts), for live/events.ts on a scratch engine. It stops where connect::request is
// already served, so it never takes a real connect's place. Things happen by lines on stdin,
// `<account> <board, 0 or 1> <action type> <card id or -> <what it replaced, as JSON>`, each answered
// with `DONE <card id>`.
import { createInterface } from "node:readline";

import { registerService, request } from "connect/contracts";
import { asSent } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import {
  call,
  defineFunction,
  implement,
  layer,
  runMain,
  serve,
} from "iii-effect";
import { connectAccounts } from "removed-accounts/testing";

import {
  ADA,
  answerFor,
  BOB,
  fakeBoard,
  fakeClock,
  newId,
} from "../tests/fake-boards.ts";

const connected = connectAccounts("trello");
const clock = fakeClock(Date.now);
const boards = new Map([
  ["work", [fakeBoard(clock), fakeBoard(clock)]],
  ["home", [fakeBoard(clock)]],
]);
for (const [account, id] of [
  ["work", ADA],
  ["home", BOB],
] as const) {
  connected.add(account);
  connected.change(account, { identity: { id, name: account } });
}
const oldIn = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
);

/** Does something to a card, a new one for `-`; the card's id. */
const happens = (line: string) => {
  const [account = "", at = "", type = "", named = "-", old = "{}"] =
    line.split(" ");
  const board = boards.get(account)?.[Number(at)];
  if (board === undefined) {
    throw new Error(`no board ${at} of ${account}`);
  }
  const card = named === "-" ? newId() : named;
  board.act(type, card, { old: oldIn(old) });
  return card;
};

const listFunctions = defineFunction({
  description: "The engine's functions.",
  id: "engine::functions::list",
  input: Schema.Struct({ include_internal: Schema.Boolean }),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});

const functions = Layer.unwrap(
  Effect.gen(function* whenAlone() {
    const listed = yield* call(listFunctions, { include_internal: true }).pipe(
      Effect.orDie
    );
    if (listed.functions.some((each) => each.function_id === request.id)) {
      return yield* Effect.die(
        new Error(`${request.id} is already served here: use a scratch engine`)
      );
    }
    createInterface({ input: process.stdin }).on("line", (line) => {
      console.log(`DONE ${happens(line)}`);
    });
    return Layer.mergeAll(
      connected.layer,
      serve(
        implement(registerService, ({ id }) =>
          Effect.succeed({
            service: id,
            sign_in_url: "http://127.0.0.1:3111/connect/start",
          })
        ),
        implement(request, (given) =>
          Effect.sync(() => {
            const sent = asSent(given);
            const account = sent.account ?? "work";
            const answer = answerFor(boards.get(account) ?? [], clock, sent);
            return {
              account,
              body: answer.body,
              content_type: "application/json",
              headers: answer.headers ?? {},
              labels: [],
              status: answer.status,
            };
          })
        )
      )
    );
  })
);

runMain(
  functions.pipe(
    Layer.provide(
      layer({
        description: "A stand-in for connect and Trello, for a local proof.",
        name: "connect",
        version: "0.0.0",
      })
    )
  )
);
