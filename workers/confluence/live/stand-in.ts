// A stand-in for connect and for two accounts, one of them on two Confluence sites, all in
// memory (tests/fake-content.ts), for live/events.ts on a scratch engine. It stops where connect::request is
// already served, so it never takes a real connect's place. Things happen by lines on stdin,
// `<account> <site> <what> [<id>]`, each answered with `DONE <id>`.
import { createInterface } from "node:readline";

import { registerService, request } from "connect/contracts";
import { asSent } from "connect/testing";
import type { Answer, Sent } from "connect/testing";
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

import { fakeClock, fakeSite } from "../tests/fake-content.ts";
import type { FakeSite } from "../tests/fake-content.ts";

const REACHED = { home: ["cloud-3"], work: ["cloud-1", "cloud-2"] };
const USERS = new Map([
  ["home", "eve"],
  ["work", "ada"],
]);
const OTHER = "bob";
const connected = connectAccounts("confluence", "atlassian");
const clock = fakeClock(Date.now);
const sites = new Map<string, FakeSite>();
for (const [account, ids] of Object.entries(REACHED)) {
  connected.add(account);
  connected.change(account, {
    identity: { id: USERS.get(account) ?? "", name: account },
  });
  for (const id of ids) {
    // The same ids at every site, as different sites may have.
    sites.set(id, fakeSite(clock));
  }
}

/** Makes something happen at a site; the id of the page or blog post it happened to. */
const happens = (account: string, at: string, what: string, id: string) => {
  const site = sites.get(at);
  const user = USERS.get(account);
  if (site === undefined || user === undefined) {
    throw new Error(`no ${account} at ${at}`);
  }
  const list = what.endsWith("page") ? site.pages : site.posts;
  if (!what.startsWith("edit-")) {
    return list.add({ author: user }).id;
  }
  const one = list.all.find((each) => each.id === id);
  if (one === undefined) {
    throw new Error(`nothing ${id} at ${at}`);
  }
  list.edit(one, OTHER);
  return one.id;
};

const answerOf = (
  account: string,
  path: string,
  query: Sent["query"]
): Answer => {
  const reached = Object.entries(REACHED).find(([name]) => name === account);
  if (path === "/oauth/token/accessible-resources") {
    return {
      body: (reached?.[1] ?? []).map((id) => ({
        id,
        name: id,
        scopes: ["read:page:confluence"],
        url: `https://${id}.example.com`,
      })),
      status: 200,
    };
  }
  const { rest = "", site = "" } =
    /^\/ex\/confluence\/(?<site>[^/]+)\/wiki\/api\/v2(?<rest>\/.*)$/u.exec(path)
      ?.groups ?? {};
  return (
    sites.get(site)?.answer(rest, query) ?? {
      body: null,
      status: 404,
    }
  );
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
      const [account = "", at = "", what = "", id = ""] = line.split(" ");
      console.log(`DONE ${happens(account, at, what, id)}`);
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
            const answer = answerOf(account, sent.path, sent.query);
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
        description:
          "A stand-in for connect and Confluence, for a local proof.",
        name: "connect",
        version: "0.0.0",
      })
    )
  )
);
