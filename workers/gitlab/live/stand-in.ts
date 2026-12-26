// A stand-in for connect and for two accounts, each on a GitLab in memory (tests/fake-gitlab.ts), for
// live/events.ts on a scratch engine. It stops where connect::request is already served, so it never
// takes a real connect's place. Things happen by lines on stdin, `<account> <what> [<iid or id>]`,
// and each is answered with `DONE <id>` of what it made or changed.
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

import { fakeGitLab, person } from "../tests/fake-gitlab.ts";

const USERS = { home: 9, work: 7 };
const connected = connectAccounts("gitlab");
const gitlabs = new Map(
  Object.entries(USERS).map(([account, user]) => {
    connected.add(account);
    connected.change(account, {
      identity: { id: String(user), name: account },
      site: `${account}.example.com`,
    });
    return [account, { gitlab: fakeGitLab(Date.now), user }];
  })
);

const things = new Map<
  string,
  ReturnType<ReturnType<typeof fakeGitLab>["issue"]>
>();
const runs = new Map<
  string,
  ReturnType<ReturnType<typeof fakeGitLab>["pipeline"]>
>();

/** Makes something happen in an account's GitLab; the number of what it happened to. */
const happens = (account: string, what: string, number: string) => {
  const at = gitlabs.get(account);
  if (at === undefined) {
    throw new Error(`no account ${account}`);
  }
  const { gitlab, user } = at;
  const author = person(user);
  if (what === "pipeline") {
    const started = gitlab.pipeline({ user });
    runs.set(`${account}/${started.id}`, started);
    return started.id;
  }
  if (what === "merge-request" || what === "issue") {
    const made =
      what === "issue"
        ? gitlab.issue({ author })
        : gitlab.mergeRequest({ author });
    things.set(`${account}/${made.iid}`, made);
    return made.iid;
  }
  const run = runs.get(`${account}/${number}`);
  if (what === "finish" && run !== undefined) {
    gitlab.finish(run, "failed");
    return run.id;
  }
  const thing = things.get(`${account}/${number}`);
  if (thing === undefined) {
    throw new Error(`nothing is ${number} in ${account}`);
  }
  if (what === "merge") {
    gitlab.merge(thing, person(8));
  } else if (what === "close") {
    gitlab.close(thing, author);
  } else {
    gitlab.reopen(thing, author);
  }
  return thing.iid;
};

const listFunctions = defineFunction({
  description: "The engine's functions.",
  id: "engine::functions::list",
  input: Schema.Struct({}),
  output: Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  }),
});

const functions = Layer.unwrap(
  Effect.gen(function* whenAlone() {
    const listed = yield* call(listFunctions, {}).pipe(Effect.orDie);
    if (listed.functions.some((each) => each.function_id === request.id)) {
      return yield* Effect.die(
        new Error(`${request.id} is already served here: use a scratch engine`)
      );
    }
    createInterface({ input: process.stdin }).on("line", (line) => {
      const [account = "", what = "", number = ""] = line.split(" ");
      console.log(`DONE ${happens(account, what, number)}`);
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
            const at = gitlabs.get(account);
            const answer = at?.gitlab.answer(at.user, sent.path, sent.query);
            return {
              account,
              body: answer?.body ?? null,
              content_type: "application/json",
              headers: answer?.headers ?? {},
              labels: [],
              // As connect says it of each read: none here is a redirect.
              redirect: null,
              redirect_host: null,
              status: answer?.status ?? 404,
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
        description: "A stand-in for connect and GitLab, for a local proof.",
        name: "connect",
        version: "0.0.0",
      })
    )
  )
);
