// The way back after a sign-in started on Connections: the tab closes while the page that started
// it is still open, and goes to that console otherwise. Only an address whoever runs the engine
// listed is ever gone to, and nothing the provider sent travels there.
import assert from "node:assert/strict";

import { Clock, Effect, Exit, Fiber, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { CurrentInvocation, implement, serve } from "iii-effect";
import { test } from "vitest";

import { services } from "../src/accounts.ts";
import { accountAttemptLive, Attempts } from "../src/attempts.ts";
import { consolesFrom, listedConsole } from "../src/consoles.ts";
import { attemptEnded } from "../src/contracts.ts";
import type { signIn } from "../src/contracts.ts";
import { signInLive } from "../src/functions.ts";
import { operatorFromEnv } from "../src/operator.ts";
import type { PageResponse } from "../src/pages.ts";
import { callbackPageLive, startPageLive } from "../src/routes.ts";
import { say } from "../src/said.ts";
import { signInTabLive } from "../src/sign-in-tab.ts";
import { expectWaiting, landed, posted } from "./attempt-checks.ts";
import { makeWorld, open, POSTED, PUBLIC_URL } from "./harness.ts";
import type { World } from "./harness.ts";
import { startProvider } from "./provider.ts";

const provider = await startProvider();
const service = provider.service.id;

const MAIN = "https://console.example.com";
const PORT = "https://other.example.com:8443";
const PLAIN = "http://plain.example.com";
const { consoles } = consolesFrom(`${MAIN} ${PORT} ${PLAIN}`);

const locationOf = (page: PageResponse) => {
  assert.equal(page.status_code, 302, page.body);
  return page.headers.location ?? "";
};

/** A console page that is open: it hears that a sign-in ended and asks how, as state.ts does. */
const openPage = serve(
  implement(attemptEnded, (event) =>
    accountAttemptLive.handler(event).pipe(Effect.as(event))
  )
);
/** No page is left to ask. */
const noPage = serve(implement(attemptEnded, Effect.succeed));

/** What the person's browser gets when it follows connect's redirect. */
const followBack = (page: PageResponse) => {
  const url = new URL(locationOf(page));
  assert.equal(
    `${url.origin}${url.pathname}`,
    `${PUBLIC_URL}/connect/callback`
  );
  assert.deepEqual([...url.searchParams.keys()], ["attempt"]);
  // Without its own fragment the browser would carry the provider's over.
  assert.ok(url.href.endsWith("#"), url.href);
  return callbackPageLive.handler({
    headers: {},
    query_params: Object.fromEntries(url.searchParams),
  });
};

/** Starts a sign-in from `console`, ends it as `change` says, and answers the callback's page. */
const signedIn = (
  input: Omit<typeof signIn.input.Type, "service">,
  change: (back: Record<string, string>) => Record<string, string> = (back) =>
    back
) =>
  Effect.gen(function* signs() {
    yield* services.set(service, provider.service);
    const { attempt, page } = yield* posted({ ...input, service });
    const sent = change(provider.consent(page.headers?.location ?? ""));
    const ended = yield* callbackPageLive.handler({
      headers: {},
      query_params: sent,
    });
    return { attempt, ended, sent };
  });

const inWorld = async <A, E>(
  effect: Effect.Effect<A, E, Layer.Success<World["layer"]>>,
  listed: readonly string[] = consoles
) => {
  provider.person = { email: "ada@example.com", id: "u-1" };
  const { close, run } = open(makeWorld({ consoles: listed }));
  const exit = await run(effect);
  await close();
  assert.ok(Exit.isSuccess(exit), String(exit));
  return exit.value;
};

for (const console of [MAIN, PORT, PLAIN]) {
  test(`a tab whose console page is gone goes back to ${console}, at the service, with nothing of the provider's`, async () => {
    const { back, sent } = await inWorld(
      Effect.gen(function* returns() {
        const {
          attempt,
          ended,
          sent: answer,
        } = yield* signedIn({
          account: "work",
          console: `${console}/`,
        });
        const following = yield* followBack(ended).pipe(Effect.forkChild);
        yield* TestClock.adjust("3 seconds");
        const page = yield* Fiber.join(following);
        const at = `${console}/#/connect-accounts/${service}/`;
        assert.ok(locationOf(page).startsWith(at), locationOf(page));
        const id = locationOf(page).slice(at.length);
        assert.match(id, /^[\w-]+$/u);
        // The hash names the attempt, and reading it says the account.
        assert.deepEqual(yield* accountAttemptLive.handler({ attempt: id }), {
          account: "work",
          service,
          state: "done",
        });
        assert.notEqual(attempt, "");
        return { back: locationOf(ended) + locationOf(page), sent: answer };
      }).pipe(Effect.provide(Layer.provideMerge(noPage, TestClock.layer())))
    );
    for (const secret of [sent.code, sent.state]) {
      assert.ok(secret !== undefined && secret !== "");
      assert.ok(!back.includes(secret));
    }
  });
}

test("a tab whose console page still follows the sign-in closes itself, and has the way back if it cannot", async () => {
  const page = await inWorld(
    Effect.gen(function* closes() {
      const { ended } = yield* signedIn({ account: "work", console: MAIN });
      return yield* followBack(ended);
    }).pipe(Effect.provide(openPage))
  );
  assert.equal(page.status_code, 200);
  assert.match(page.body, /<script>window\.close\(\)<\/script>/u);
  // Only that script may run.
  assert.match(
    page.headers["content-security-policy"] ?? "",
    /default-src 'none';.*script-src 'sha256-[\w+/=]+'$/u
  );
  assert.ok(
    (page.headers.refresh ?? "").startsWith(
      `1; url=${MAIN}/#/connect-accounts/`
    )
  );
});

test("a page that read the result before the tab came back counts as open, though it asks no more", async () => {
  const page = await inWorld(
    Effect.gen(function* early() {
      const { attempt, ended } = yield* signedIn({
        account: "work",
        console: MAIN,
      });
      yield* accountAttemptLive.handler({ attempt });
      return yield* followBack(ended);
    }).pipe(Effect.provide(noPage))
  );
  assert.match(page.body, /window\.close/u);
});

test("a page that asked only while the sign-in was waiting, and is gone since, does not count as open", async () => {
  const page = await inWorld(
    Effect.gen(function* goneSince() {
      yield* services.set(service, provider.service);
      const { attempt, page: start } = yield* posted({
        account: "work",
        console: MAIN,
        service,
      });
      yield* accountAttemptLive.handler({ attempt });
      const ended = yield* callbackPageLive.handler({
        headers: {},
        query_params: provider.consent(start.headers?.location ?? ""),
      });
      const following = yield* followBack(ended).pipe(Effect.forkChild);
      yield* TestClock.adjust("3 seconds");
      return yield* Fiber.join(following);
    }).pipe(Effect.provide(Layer.provideMerge(noPage, TestClock.layer())))
  );
  assert.ok(locationOf(page).startsWith(`${MAIN}/#/connect-accounts/`));
});

test("an engine that does not pass the news on holds the tab for two seconds, not longer", async () => {
  const { held, page } = await inWorld(
    Effect.gen(function* slowEngine() {
      const { ended } = yield* signedIn({ account: "work", console: MAIN });
      const from = yield* Clock.currentTimeMillis;
      const back = yield* followBack(ended);
      return { held: (yield* Clock.currentTimeMillis) - from, page: back };
    }).pipe(Effect.provide(serve(implement(attemptEnded, () => Effect.never))))
  );
  assert.ok(locationOf(page).startsWith(`${MAIN}/#/`));
  assert.ok(held < 5000, `${held} ms`);
});

test("a page that asked while the engine is slow to say so still counts as open", async () => {
  const page = await inWorld(
    Effect.gen(function* slowAnswer() {
      const { ended } = yield* signedIn({ account: "work", console: MAIN });
      return yield* followBack(ended);
    }).pipe(
      Effect.provide(
        serve(
          implement(attemptEnded, (event) =>
            accountAttemptLive.handler(event).pipe(Effect.andThen(Effect.never))
          )
        )
      )
    )
  );
  assert.match(page.body, /window\.close/u);
});

test("Cancel at the provider goes back too, and the attempt says why", async () => {
  await inWorld(
    Effect.gen(function* declines() {
      const { attempt, ended } = yield* signedIn(
        { account: "work", console: MAIN },
        ({ state }) => ({
          error: "access_denied",
          error_description: "vendor-words",
          state: state ?? "",
        })
      );
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.ok(status.state === "failed");
      assert.equal(status.reason.key, "sign-in.declined");
      const page = yield* followBack(ended);
      assert.ok(!JSON.stringify([ended, page]).includes("vendor-words"));
      assert.match(page.headers.refresh ?? "", /#\/connect-accounts\//u);
    })
  );
});

for (const console of [
  "http://127.0.0.1:3113/",
  "https://evil.example.com",
  `${MAIN}.evil.example.com`,
  `${MAIN}/elsewhere`,
  "data:text/html,x",
  "",
]) {
  test(`a console that is not listed (${console === "" ? "none said" : console}) ends on connect's own page with a button to the main one`, async () => {
    const page = await inWorld(
      signedIn({ account: "work", console }).pipe(
        Effect.flatMap(({ ended }) => landed(ended))
      )
    );
    assert.equal(page.status_code, 200);
    assert.match(page.body, /is connected/u);
    const links = [...page.body.matchAll(/href="(?<to>[^"]*)"/gu)];
    assert.deepEqual(
      links.map((link) => link.groups?.to),
      [`${MAIN}/#/connect-accounts`]
    );
  });
}

test("with no console listed the page says in words where to go, and links nowhere", async () => {
  const page = await inWorld(
    signedIn({ account: "work", console: MAIN }).pipe(
      Effect.flatMap(({ ended }) => landed(ended))
    ),
    []
  );
  assert.equal(page.status_code, 200);
  assert.match(page.body, /go back to the Connections page/u);
  assert.doesNotMatch(page.body, /href=/u);
});

test("connect's own page is never shown at the callback's address, which holds the code, and says the same when reloaded", async () => {
  await inWorld(
    Effect.gen(function* leaves() {
      const { ended, sent } = yield* signedIn({ account: "work" });
      const at = locationOf(ended);
      for (const secret of [sent.code, sent.state]) {
        assert.ok(secret !== undefined && !at.includes(secret));
      }
      // The browser tells the next address nothing of the one it came from.
      assert.equal(ended.headers["referrer-policy"], "no-referrer");
      const first = yield* landed(ended);
      assert.deepEqual(yield* landed(ended), first);
      // The callback again (Back, then a reload) finishes nothing twice and lands there too.
      const again = yield* callbackPageLive.handler({
        headers: {},
        query_params: sent,
      });
      assert.deepEqual(yield* landed(again), first);
    }),
    []
  );
});

test("a sign-in opened straight at the provider goes back the same way", async () => {
  await inWorld(
    Effect.gen(function* direct() {
      yield* services.set(service, provider.service);
      const input = { account: "work", console: PORT, service };
      const review = yield* signInTabLive.handler(input);
      assert.ok("confirm" in review);
      const started = yield* signInTabLive.handler({
        ...input,
        confirm: review.confirm,
      });
      assert.ok("url" in started);
      const ended = yield* callbackPageLive.handler({
        headers: {},
        query_params: provider.consent(started.url),
      });
      const page = yield* followBack(ended);
      assert.ok(
        (page.headers.refresh ?? "").endsWith(
          `url=${PORT}/#/connect-accounts/${service}/${started.attempt}`
        )
      );
    }).pipe(Effect.provide(openPage))
  );
});

for (const { name, change } of [
  {
    name: "a code for a sign-in connect forgot",
    change: { code: "abc", state: "gone" },
  },
  {
    name: "a refusal for one",
    change: { error: "access_denied", state: "gone" },
  },
  { name: "a code alone", change: { code: "abc" } },
]) {
  test(`${name} leaves the address too, for a page that says it ran out`, async () => {
    const { first, shown } = await inWorld(
      Effect.gen(function* forgotten() {
        const answer = yield* callbackPageLive.handler({
          headers: {},
          query_params: change,
        });
        return { first: answer, shown: yield* landed(answer) };
      })
    );
    assert.equal(
      locationOf(first),
      `${PUBLIC_URL}/connect/callback?outcome=expired#`
    );
    assert.equal(shown.status_code, 400);
    assert.match(shown.body, /Not connected/u);
    assert.ok(shown.body.includes(`href="${MAIN}/#/connect-accounts"`));
  });
}

test("the page kept for an attempt does not say who signed in", async () => {
  const page = await inWorld(
    signedIn({ account: "work" }).pipe(
      Effect.flatMap(({ ended }) => landed(ended))
    )
  );
  assert.match(page.body, /is connected/u);
  assert.ok(!page.body.includes("ada@example.com"));
});

test("two consoles asking for one sign-in: it goes back to the first", async () => {
  const { backTo } = await inWorld(
    Effect.gen(function* ended() {
      const attempts = yield* Attempts;
      const { failed, id } = yield* attempts.start("tasks", Infinity);
      yield* attempts.cameFrom(id, `${PORT}/`);
      yield* attempts.cameFrom(id, `${MAIN}/`);
      yield* failed(say("sign-in.expired"));
      return { backTo: yield* attempts.backTo(id) };
    })
  );
  assert.equal(Option.getOrThrow(backTo).console, `${PORT}/`);
});

test("nothing in a request chooses where a finished sign-in goes", async () => {
  await inWorld(
    Effect.gen(function* forged() {
      const { ended } = yield* signedIn({ account: "work" }, (back) => ({
        ...back,
        attempt: "another",
        console: "https://evil.example.com",
      }));
      const shown = yield* landed(ended);
      assert.ok(!JSON.stringify([ended, shown]).includes("evil"));
      // An attempt connect does not know, and an outcome alone, go to the main console.
      for (const query of [
        { attempt: "" },
        { attempt: "unknown" },
        { attempt: "https://evil.example.com" },
        { outcome: "failed" },
        { outcome: "https://evil.example.com" },
      ]) {
        const page = yield* callbackPageLive.handler({
          headers: {},
          query_params: { ...query, console: "https://evil.example.com" },
        });
        assert.equal(locationOf(page), `${MAIN}/#/connect-accounts`);
      }
    })
  );
});

for (const listed of [consoles, []]) {
  test(`the bare callback stays a refusal, never a redirect (${listed.length} consoles listed)`, async () => {
    const page = await inWorld(
      callbackPageLive.handler({ headers: {}, query_params: {} }),
      listed
    );
    assert.equal(page.status_code, 400);
    assert.equal(page.headers.location, undefined);
    assert.match(page.body, /<title>Not connected<\/title>/u);
  });
}

test("with no console listed, a sign-in connect does not know says that it is over", async () => {
  const page = await inWorld(
    callbackPageLive.handler({
      headers: {},
      query_params: { attempt: "unknown" },
    }),
    []
  );
  assert.equal(page.status_code, 200);
  assert.match(page.body, /You can close this tab/u);
});

test("an attempt still waiting is not shown as ended: its tab goes to Connections", async () => {
  await inWorld(
    Effect.gen(function* early() {
      yield* services.set(service, provider.service);
      const { attempt } = yield* posted({
        account: "work",
        console: MAIN,
        service,
      });
      const page = yield* callbackPageLive.handler({
        headers: {},
        query_params: { attempt },
      });
      assert.equal(locationOf(page), `${MAIN}/#/connect-accounts`);
      yield* expectWaiting(attempt, service);
    })
  );
});

test("a start connect refuses goes back to the row that says why", async () => {
  await inWorld(
    Effect.gen(function* refusedStart() {
      yield* services.set(service, provider.service);
      // Signing in again an account that is not there.
      const start = (from: { readonly console?: string }) =>
        Effect.gen(function* opens() {
          const { attempt, url } = yield* signInLive.handler({
            account: "gone",
            again: true,
            service,
            ...from,
          });
          const page = yield* startPageLive.handler({
            headers: {},
            query_params: Object.fromEntries(new URL(url).searchParams),
          });
          return { attempt, page };
        });
      const { attempt, page } = yield* start({ console: MAIN });
      const back = yield* followBack(page);
      assert.ok(!back.body.includes("Not connected"));
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.ok(status.state === "failed");
      assert.equal(status.reason.key, "sign-in.renew-widens");
      // The same start from a link with no console keeps connect's page and its reason.
      const own = yield* start({});
      assert.equal(own.page.status_code, 400);
      assert.match(own.page.body, /Not connected/u);
    }).pipe(Effect.provide(openPage))
  );
});

test("a posted start connect refuses goes back too, its form read once as a request's body is", async () => {
  await inWorld(
    Effect.gen(function* refusedPost() {
      yield* services.set(service, provider.service);
      const { attempt, url } = yield* signInLive.handler({
        account: "gone",
        again: true,
        console: MAIN,
        service,
      });
      const body = new URL(url).search.slice(1);
      let left = body;
      const page = yield* startPageLive.handler({
        ...POSTED,
        headers: { ...POSTED.headers, "content-length": String(body.length) },
        query_params: {},
        request_body: {
          text: async () => {
            const text = left;
            left = "";
            return await Promise.resolve(text);
          },
        },
      });
      yield* followBack(page);
      const status = yield* accountAttemptLive.handler({ attempt });
      assert.equal(status.state, "failed");
    }).pipe(Effect.provide(openPage))
  );
});

test("the page answers only through the http worker", async () => {
  await inWorld(
    Effect.gen(function* asAgent() {
      const page = yield* callbackPageLive
        .handler({ headers: {}, query_params: {} })
        .pipe(
          Effect.provideService(CurrentInvocation, {
            caller: {
              function: undefined,
              invocation: undefined,
              worker: "harness",
            },
            functionId: "connect::pages::callback",
            invocationId: "test",
            recognised: Effect.succeed("recognised" as const),
            within: undefined,
          })
        );
      assert.equal(page.status_code, 403);
    })
  );
});

/** An address with a user name in it, as one may carry. */
const withUser = (address: string) => {
  const url = new URL(address);
  url.username = "name";
  return url.href;
};

test("CONNECT_CONSOLE_URLS: a slash at the end and a default port make no difference, and what is no address is left out", () => {
  for (const [listed, shown] of [
    ["https://console.example.com", "https://console.example.com/"],
    ["https://console.example.com:443/", "https://console.example.com"],
    ["http://plain.example.com:80", "http://plain.example.com/"],
    ["https://CONSOLE.example.com", "https://console.example.com:443/"],
    ["https://host.example.com/iii", "https://host.example.com/iii/"],
  ] as const) {
    assert.notEqual(
      listedConsole(consolesFrom(listed).consoles, shown),
      undefined,
      `${listed} ${shown}`
    );
  }
  assert.deepEqual(
    consolesFrom(
      `https://a.example.com , http://b.example.com  ftp://c.example.com ${withUser("https://d.example.com")} https://e.example.com?x=1 https://f.example.com/#g nonsense https://a.example.com/`
    ),
    {
      consoles: ["https://a.example.com/", "http://b.example.com/"],
      skipped: 5,
    }
  );
  assert.deepEqual(operatorFromEnv({}).consoles, []);
  assert.deepEqual(
    operatorFromEnv({ CONNECT_CONSOLE_URLS: "https://a.example.com" }).consoles,
    ["https://a.example.com/"]
  );
});

test("a start page shown from a link offers no way back it does not know", async () => {
  await inWorld(
    Effect.gen(function* fromLink() {
      yield* services.set(service, provider.service);
      const page = yield* startPageLive.handler({
        headers: {},
        query_params: { console: "https://evil.example.com", service },
      });
      assert.equal(page.status_code, 200);
      assert.doesNotMatch(page.body, /href="[^"]*evil/u);
    })
  );
});
