// The proof on a real engine: the stock browser worker, this worker and the stand-in site
// (`node tests/stand-in/site.ts 4719 --second-factor`) must be running against III_URL, the
// worker with WEB_SESSIONS_ALLOW_LOOPBACK=1 (the stand-in is on this machine) and
// WEB_SESSIONS_MANAGERS=connect,stand-in (this proof passes a vault login, as Connect would).
// Every value here is the stand-in's own; nothing reaches a real account.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { Effect, Schema } from "effect";
import { call, defineFunction, layer } from "iii-effect";

import { approvedIntent, freshNonce } from "../../src/approval.ts";
import {
  check,
  download,
  json,
  listAccounts,
  register,
  run,
  signIn,
  signOut,
} from "../../src/contracts.ts";
import { describeStandIn, PASSWORD, SEED, USER } from "./site.ts";

const origin = process.argv[2] ?? "http://127.0.0.1:4719";
const setSecret = defineFunction({
  description: "Store a secret.",
  id: "secrets::set",
  input: Schema.Struct({
    consumers: Schema.Array(Schema.String),
    name: Schema.String,
    value: Schema.String,
  }),
  output: Schema.Struct({}),
});
const mode = (query: string) =>
  Effect.promise(
    async () =>
      await fetch(`${origin}/__mode?${query}`, { method: "POST" }).then(
        async (r) => await r.json()
      )
  );
const long = { timeout: 180_000 };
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

const cart = [
  { do: "go" as const, path: "/cart" },
  {
    as: "items",
    do: "read" as const,
    each: ".cart-item",
    fields: { name: { css: ".name" }, price: { css: ".price" } },
  },
];

const proof = Effect.gen(function* prove() {
  yield* mode("captcha=0&newMarkup=0&secondFactor=1");
  // A proof starts from nothing: earlier runs' accounts would pin the site to its old hosts.
  for (const account of ["personal", "work"]) {
    yield* call(signOut, { account, site: "stand-in" }).pipe(Effect.ignore);
  }
  yield* show("register the stand-in")(call(register, describeStandIn(origin)));
  for (const [name, value] of [
    ["SHOP_USER", USER],
    ["SHOP_PW", PASSWORD],
    ["SHOP_CODE", SEED],
  ] as const) {
    yield* call(setSecret, { consumers: ["web-sessions"], name, value });
  }
  yield* show("sign in from the vault: password and one-time code")(
    call(
      signIn,
      {
        account: "personal",
        login: {
          one_time_code: "secret://SHOP_CODE",
          password: "secret://SHOP_PW",
          username: "secret://SHOP_USER",
        },
        site: "stand-in",
      },
      long
    )
  );
  yield* show("read the cart on its page")(
    call(
      run,
      { account: "personal", intent: "read", site: "stand-in", steps: cart },
      long
    )
  );
  yield* show("the site's own JSON, no page")(
    call(
      json,
      {
        account: "personal",
        method: "GET",
        path: "/api/cart",
        site: "stand-in",
      },
      long
    )
  );
  yield* show("an endpoint echoing the session cookie")(
    call(
      json,
      { account: "personal", method: "GET", path: "/api/me", site: "stand-in" },
      long
    )
  );
  yield* show("a path the site does not list")(
    call(
      run,
      {
        intent: "read",
        site: "stand-in",
        account: "personal",
        steps: [{ do: "go", path: "/admin" }],
      },
      long
    )
  );
  yield* mode("signOut=1");
  yield* show("the site signed everyone out: renewed from the vault once")(
    call(
      run,
      { account: "personal", intent: "read", site: "stand-in", steps: cart },
      long
    )
  );
  yield* mode("newMarkup=1");
  yield* show("the page changed")(
    call(
      run,
      {
        account: "personal",
        intent: "read",
        site: "stand-in",
        steps: [
          { do: "go", path: "/cart" },
          {
            as: "first",
            do: "read",
            fields: { name: { css: ".cart-item .name" } },
          },
        ],
      },
      long
    )
  );
  yield* mode("newMarkup=0&captcha=1");
  yield* show("a captcha")(
    call(
      run,
      { account: "personal", intent: "read", site: "stand-in", steps: cart },
      long
    )
  );
  yield* show("the account now")(call(listAccounts, { site: "stand-in" }));
  const t0 = Date.now();
  yield* show("the next call fails fast")(
    call(
      run,
      { account: "personal", intent: "read", site: "stand-in", steps: cart },
      long
    )
  );
  console.log(`   (${Date.now() - t0} ms)`);
  yield* mode("captcha=0");
  yield* show("the person asks for a check")(
    call(check, { account: "personal", site: "stand-in" }, long)
  );
  const as = { account: "personal", site: "stand-in" } as const;
  yield* show("an API on another host, with the bearer its pages keep")(
    call(json, { ...as, method: "GET", path: "/api/v2/me" }, long)
  );
  yield* show("a short-lived app token from sessionStorage")(
    call(json, { ...as, method: "GET", path: "/api/v3/me" }, long)
  );
  yield* show("a ticket's PDF")(
    call(download, { ...as, path: "/api/tickets/T1.pdf" }, long).pipe(
      Effect.map((d) => ({
        bytes: Buffer.from(d.base64, "base64").length,
        content_type: d.content_type,
      }))
    )
  );
  yield* show("a path that would resolve elsewhere")(
    call(json, { ...as, method: "DELETE", path: "/api/../account" }, long)
  );
  const order = [
    { do: "go" as const, path: "/cart" },
    {
      as: "order",
      do: "preview" as const,
      each: ".cart-item",
      fields: { name: { css: ".name" }, price: { css: ".price" } },
    },
    // What the person pays in total: a spend's approval needs it.
    {
      as: "pays",
      do: "preview" as const,
      fields: {
        amount: { css: ".total" },
        currency: { attr: "data-currency", css: ".total" },
      },
      total: { amount: "amount", currency: "currency" },
    },
    {
      commits: true as const,
      do: "click" as const,
      target: { text: "Checkout" },
    },
  ];
  const shown = yield* call(
    run,
    { ...as, intent: { write: "Order 2 items for USD 4.80" }, steps: order },
    long
  );
  console.log(
    `── a write stops at its preview\n${JSON.stringify(shown, null, 1)}`
  );
  yield* show("an approval of something the page does not show")(
    call(
      run,
      {
        ...as,
        intent: {
          // Coherent, but for other prices than the page shows.
          approval: {
            account: "personal",
            arguments: { pays: { amount: "0.99", currency: "USD" } },
            contract: {
              id: "stand-in-shop::orders::place",
              on_behalf: "spends" as const,
            },
            nonce: freshNonce(),
            shows: {
              order: [],
              pays: { amount: "0.99", currency: "USD" },
            },
          },
          write: "Order 2 items for USD 4.80",
        },
        steps: order,
      },
      long
    )
  );
  // The spend function's approval: the facts the person approved, here what was shown.
  const shows = {
    order: shown.results.order ?? null,
    pays: shown.results.pays ?? null,
  };
  const approved = yield* approvedIntent(
    "stand-in",
    // What person-approval's proof carries for the shop's spend function.
    {
      arguments: shows,
      contract: { id: "stand-in-shop::orders::place", onBehalf: "spends" },
      decidedAt: undefined,
    },
    {
      account: "personal",
      shows: {
        order: shown.results.order ?? null,
        pays: shown.results.pays ?? null,
      },
      steps: order,
      write: "Order 2 items for USD 4.80",
    }
  );
  yield* mode("fee=1");
  yield* show("the approved prices with a service fee added beside them")(
    call(run, { ...as, intent: approved, steps: order }, long)
  );
  yield* mode("fee=0");
  yield* show("the approved preview, up to the bank's confirmation")(
    call(run, { ...as, intent: approved, steps: order }, long)
  );
  yield* show("a write with no preview before it acts")(
    call(
      run,
      {
        ...as,
        intent: { write: "Order 2 items for USD 4.80" },
        steps: [
          { do: "go", path: "/cart" },
          { commits: true, do: "click", target: { text: "Checkout" } },
        ],
      },
      long
    )
  );
  yield* show("a write that marks no step that commits")(
    call(
      run,
      {
        ...as,
        intent: approved,
        steps: order.map((step) =>
          step.do === "click"
            ? { do: "click" as const, target: step.target }
            : step
        ),
      },
      long
    )
  );
  yield* show("a read run that would click")(
    call(
      run,
      {
        ...as,
        intent: "read",
        steps: [
          { do: "go", path: "/cart" },
          { do: "click", target: { text: "Checkout" } },
        ],
      },
      long
    )
  );
  yield* show(
    "what the site hands out: a session token, a CSRF meta, a page's script, a magic link"
  )(
    Effect.all({
      page: call(
        run,
        {
          ...as,
          intent: "read",
          steps: [
            { do: "go", path: "/account" },
            {
              as: "page",
              do: "read",
              fields: {
                csrf: { attr: "content", css: "meta[name=csrf-token]" },
                link: { attr: "href", css: "a.magic-link" },
                name: { css: "[data-user]" },
                state: { css: "script#__NEXT_DATA__" },
              },
            },
          ],
        },
        long
      ).pipe(Effect.map((r) => r.results.page)),
      session: call(
        json,
        { ...as, method: "GET", path: "/api/auth/session" },
        long
      ).pipe(Effect.map((r) => r.body)),
    })
  );
  yield* show("a page's head and body, read whole: no script comes with them")(
    call(
      run,
      {
        ...as,
        intent: "read",
        steps: [
          { do: "go", path: "/account" },
          {
            as: "page",
            do: "read",
            fields: { body: { css: "body" }, head: { css: "head" } },
          },
        ],
      },
      long
    ).pipe(Effect.map((r) => r.results.page))
  );
  yield* show("a JSON answer asked for as a file")(
    call(download, { ...as, path: "/api/auth/session" }, long)
  );
  yield* show("the account after the payment stop")(
    call(listAccounts, { site: "stand-in" })
  );
  yield* show("a token the pages fetch and keep in memory")(
    call(json, { ...as, method: "GET", path: "/api/v4/me" }, long)
  );
  yield* show("a visitor's token from a response header")(
    call(
      json,
      { guest: true, method: "GET", path: "/api/products", site: "stand-in" },
      long
    )
  );
  yield* show("signed out, as a visitor")(
    call(
      json,
      { guest: true, method: "GET", path: "/api/cart", site: "stand-in" },
      long
    )
  );
});

await Effect.runPromise(
  proof.pipe(
    Effect.provide(
      layer({
        description: "web-sessions proof",
        name: "stand-in",
        version: "0.0.0",
      })
    ),
    Effect.scoped,
    Effect.orDie
  )
);
// Another worker, in a process of its own as a real one is: the site is not its own.
console.log("── another worker's call on the stand-in's account");
process.stdout.write(
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL("other-worker.ts", import.meta.url))],
    { encoding: "utf-8", env: process.env }
  )
    .split("\n")
    .filter((line) => !line.startsWith("["))
    .join("\n")
);
process.exit(0);
