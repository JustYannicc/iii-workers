// A stand-in for connect and for two accounts, each on a Vercel in memory (tests/fake-vercel.ts), for
// live/events.ts on a scratch engine. It stops where connect::request is already served, so it never
// takes a real connect's place. One team of `work` always fails, one of `home` takes three seconds.
// Things happen by lines on stdin, `<account> <what> <team or deployment>`, each answered with
// `DONE <id>` of the deployment it made or changed.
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

import { fakeVercel } from "../tests/fake-vercel.ts";
import type { Row } from "../tests/fake-vercel.ts";

const DOWN = "team_down";
const SLOW = "team_slow";
const HOUR_MS = 3_600_000;
const connected = connectAccounts("vercel");
const connect = (account: string, teams: readonly string[]) => {
  const user = `${account}er`;
  connected.add(account);
  connected.change(account, { identity: { id: user, name: account } });
  return fakeVercel({ clock: Date.now, teams, user });
};
const vercels = new Map([
  ["work", connect("work", [DOWN, "team_a", "team_b"])],
  ["home", connect("home", ["team_h", SLOW])],
]);
const rows = new Map<string, Row>();

/** Makes something happen in an account's Vercel; the deployment it happened to. */
const happens = (account: string, what: string, about: string) => {
  const vercel = vercels.get(account);
  if (vercel === undefined) {
    throw new Error(`no account ${account}`);
  }
  if (what === "build" || what === "build-live" || what === "began-long-ago") {
    const made = vercel.build({
      created: what === "began-long-ago" ? Date.now() - HOUR_MS : Date.now(),
      ownerId: about,
      target: what === "build-live" ? "production" : null,
    });
    rows.set(made.uid, made);
    return made.uid;
  }
  const row = rows.get(about);
  if (row === undefined) {
    throw new Error(`no deployment ${about}`);
  }
  if (what === "finish") {
    vercel.finish(row);
  } else if (what === "promote") {
    vercel.promote(row);
  } else if (what === "cancel") {
    vercel.cancel(row);
  } else {
    vercel.fail(row);
  }
  return row.uid;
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
          Effect.gen(function* answer() {
            const sent = asSent(given);
            const account = sent.account ?? "work";
            const team = sent.query?.teamId;
            if (team === SLOW) {
              yield* Effect.sleep("3 seconds");
            }
            const answered =
              team === DOWN
                ? { body: null, headers: {}, status: 500 }
                : vercels.get(account)?.answer(sent.path, sent.query);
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
        description: "A stand-in for connect and Vercel, for a local proof.",
        name: "connect",
        version: "0.0.0",
      })
    )
  )
);
