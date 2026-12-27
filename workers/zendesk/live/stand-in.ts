// A stand-in for connect and for two accounts, each on a Zendesk in memory (tests/fake-tickets.ts),
// for live/events.ts on a scratch engine. It stops where connect::request is already served, so it
// never takes a real connect's place. Things happen by lines on stdin, `<account> create` or
// `<account> <status> <ticket>`, each answered with `DONE <id>` of the ticket. Each request that would go
// to Zendesk is printed as `ASKED`.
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

import { fakeTickets } from "../tests/fake-tickets.ts";

const HOUR = 3600;
const connected = connectAccounts("zendesk");
const connect = (account: string, firstId: number) => {
  connected.add(account);
  connected.change(account, {
    identity: { id: `${firstId}`, name: account },
    site: account,
  });
  const zendesk = fakeTickets({ now: Date.now }, firstId);
  // More than a page, from before the watch began.
  for (let n = 0; n < 40; n += 1) {
    zendesk.create(HOUR + n, "open");
  }
  return zendesk;
};
const zendesks = new Map([
  ["work", connect("work", 100)],
  ["home", connect("home", 500)],
]);

/** Makes something happen in an account's Zendesk; the ticket it happened to. */
const happens = (account: string, what: string, about: string) => {
  const zendesk = zendesks.get(account);
  if (zendesk === undefined) {
    throw new Error(`no account ${account}`);
  }
  if (what === "create") {
    return zendesk.create().id;
  }
  const ticket = zendesk.tickets.find(({ id }) => id === Number(about));
  if (ticket === undefined) {
    throw new Error(`no ticket ${about}`);
  }
  zendesk.change(ticket, what);
  return ticket.id;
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
      const [account = "", what = "", about = ""] = line.split(" ");
      console.log(`DONE ${happens(account, what, about)}`);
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
            console.log("ASKED");
            const account = sent.account ?? "work";
            const answered =
              sent.path === "/api/v2/tickets.json"
                ? zendesks.get(account)?.list(sent.query)
                : undefined;
            return {
              account,
              body: answered?.body ?? null,
              content_type: "application/json",
              headers: answered?.headers ?? {},
              labels: [],
              status: answered?.status ?? 404,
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
        description: "A stand-in for connect and Zendesk, for a local proof.",
        name: "connect",
        version: "0.0.0",
      })
    )
  )
);
