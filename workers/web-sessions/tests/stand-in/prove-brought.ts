// The proof of a sign-in brought from the person's own browser, on a scratch engine: connect, this
// worker, iii's browser and the stand-in shop (site.ts, shop.ts) must be running against III_URL,
// this worker with WEB_SESSIONS_ALLOW_LOOPBACK=1. It stands in for connect's page, under the name a
// console's tab has. The cookies are the stand-in's own; nothing reaches a real account.
// It prints what each step answered, never a cookie, and writes the cookies' values to the file
// named last, for the search through everything the engine kept.
import { writeFileSync } from "node:fs";

import {
  listAccounts,
  ownSignInFn,
  ownSignInNoFn,
  ownSignInYesFn,
} from "connect/contracts";
import { Effect } from "effect";
import { call, layer } from "iii-effect";

import { json } from "../../src/contracts.ts";
import { PASSWORD, USER } from "./site.ts";

const origin = process.argv[2] ?? "http://127.0.0.1:4719";
const marks = process.argv[3] ?? "marks.txt";
const host = new URL(origin).hostname;
const service = "stand-in";
const long = { timeout: 120_000 };

/** The person signs in in a browser of their own: what it then holds for the site. */
const ownBrowser = async () => {
  const answer = await fetch(`${origin}/login`, {
    body: new URLSearchParams({ email: USER, pw: PASSWORD }),
    method: "POST",
    redirect: "manual",
  });
  return answer.headers.getSetCookie().map((line) => {
    const [pair = "", ...rest] = line.split("; ");
    const at = pair.indexOf("=");
    const path = rest.find((part) => part.startsWith("Path="))?.slice(5) ?? "/";
    return {
      domain: host,
      host_only: true,
      http_only: rest.includes("HttpOnly"),
      name: pair.slice(0, at),
      path,
      value: pair.slice(at + 1),
    };
  });
};

const kept: string[] = [];
const brought = Effect.promise(async () => {
  const cookies = await ownBrowser();
  kept.push(...cookies.map(({ value }) => value));
  writeFileSync(marks, kept.join("\n"));
  return cookies;
});

const show =
  (label: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.result,
      Effect.tap((r) =>
        Effect.sync(() => {
          console.log(
            `── ${label}\n${JSON.stringify(r._tag === "Success" ? r.success : { failed: r.failure }, null, 1)}`
          );
        })
      )
    );

const accounts = call(listAccounts, { service }).pipe(
  Effect.map((answer) =>
    answer.accounts.map(({ account, identity, status }) => ({
      account,
      status,
      who: identity?.name,
    }))
  )
);
const bring = (
  cookies: (typeof ownSignInFn.input.Type)["secret_cookies"],
  account?: string
) =>
  call(
    ownSignInFn,
    account === undefined
      ? { secret_cookies: cookies, service }
      : { account, secret_cookies: cookies, service },
    long
  );

const proof = Effect.gen(function* prove() {
  const first = yield* brought;
  yield* show("a cookie of another address: the site is not asked")(
    bring(
      first.map((each) => ({
        ...each,
        domain: "shop.example.org",
      }))
    )
  );
  yield* show("a cookie the site does not know: refused")(
    bring(first.map((each) => ({ ...each, value: `${each.value}-old` })))
  );
  const asked = yield* bring(first);
  yield* show("whose account it is")(Effect.succeed(asked));
  yield* show("no account before the yes")(accounts);
  if (asked.outcome !== "ask") {
    return;
  }
  const answers = {
    account: asked.account,
    service,
    sign_in: asked.sign_in,
  };
  yield* show("a no")(call(ownSignInNoFn, answers, long));
  yield* show("a yes after the no")(call(ownSignInYesFn, answers, long));
  yield* show("still no account")(accounts);

  const again = yield* bring(yield* brought);
  if (again.outcome !== "ask") {
    yield* show("the second one was refused")(Effect.succeed(again));
    return;
  }
  yield* show("the yes")(
    call(
      ownSignInYesFn,
      { account: again.account, service, sign_in: again.sign_in },
      long
    )
  );
  yield* show("the account now")(accounts);
  yield* show("a page may not read the site's answers")(
    call(
      json,
      {
        account: again.account,
        method: "GET",
        path: "/api/cart",
        site: service,
      },
      long
    )
  );
  yield* show("another sign-in for the same account, never answered")(
    bring(yield* brought, again.account)
  );
});

await Effect.runPromise(
  proof.pipe(
    Effect.provide(
      layer({
        description: "Connect's page, for a proof",
        name: "browser:brought-proof",
        version: "0.0.0",
      })
    ),
    Effect.scoped,
    Effect.orDie
  )
);
process.exit(0);
