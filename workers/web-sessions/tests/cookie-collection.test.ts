import assert from "node:assert/strict";

import { Effect, Fiber, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { check, CONTRACT, register, run, signIn } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { noteAccount } from "../src/registry.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, until } from "./harness.ts";

const app = "https://shop.example.com";
const provider = "https://login.example.com";
const who = { account: "personal", site: "stand-in" };
const key = "stand-in/personal";
const site = {
  contract: CONTRACT,
  id: who.site,
  name: "Shop",
  origins: [app, provider],
  apis: [{ origin: provider, cookie_path: "/api/config" }],
  endpoints: [],
  pages: ["/", "/orders"],
  signed_in: { css: "main", path: "/" },
};

test("a counted account allows a cookie page on an existing origin but no change of hosts", async () => {
  const result = await harness().run(
    Effect.gen(function* sameHosts() {
      yield* call(register, { ...site, apis: [] });
      yield* noteAccount(site.id, who.account, true);
      yield* call(register, site);
      yield* call(register, { ...site, apis: [] });
      const added = yield* Effect.result(
        call(register, {
          ...site,
          apis: [{ origin: "https://new.example.com", cookie_path: "/config" }],
        })
      );
      const removed = yield* Effect.result(
        call(register, { ...site, origins: [app], apis: [] })
      );
      return [added, removed];
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  for (const answer of result.success) {
    assert.ok(
      answer._tag === "Failure" && answer.failure._tag === "NotAllowed"
    );
    assert.equal(answer.failure.code, "hosts_move_while_signed_in");
  }
});

const collect = async (
  scenario: "frame" | "redirect" | "once" | "twice",
  separate = false,
  cookies = ["login=remembered; Path=/api"]
) => {
  let visits = 0;
  let attempt = 0;
  let phase = "sign-in";
  const browser = fakeBrowser({
    frameCookies:
      scenario === "frame"
        ? [
            {
              name: "embedded",
              domain: "frame.example.org",
              path: "/",
              value: "frame-only",
            },
          ]
        : [],
    send: async (url) => {
      await Promise.resolve();
      if (url.origin === provider) {
        if (url.pathname === "/") {
          return Response.redirect(`${app}/`);
        }
        visits += 1;
        if (
          (scenario === "once" && visits === 1) ||
          (scenario === "twice" && attempt === 2)
        ) {
          throw new Error("the cookie page did not load");
        }
        return new Response("{}", {
          headers: cookies.map((cookie): [string, string] => [
            "set-cookie",
            cookie,
          ]),
        });
      }
      return new Response("<main>Member</main>", {
        headers: { "set-cookie": `page=${phase}; Path=/` },
      });
    },
  });
  let handoff = "";
  browser.person = async (_tab, instructions) => {
    handoff = instructions;
    attempt += 1;
    return await Promise.resolve(true);
  };
  const h = harness({ browser, testClock: true });
  const result = await h.run(
    Effect.gen(function* steps() {
      yield* call(
        register,
        separate ? { ...site, sign_in_at: { [app]: provider } } : site
      );
      const finish = Effect.gen(function* finishSignIn() {
        const count = attempt + 1;
        const task = yield* Effect.forkChild(
          call(signIn, { ...who, again: true })
        );
        yield* until(
          "the completed sign-in",
          TestClock.adjust(250).pipe(
            Effect.map(
              () =>
                h.events.filter((e) => e.action === `${signIn.id}#person`)
                  .length
            )
          ),
          (n) => n === count
        );
        const started = yield* Fiber.join(task);
        assert.match(
          started.how,
          /closes by itself once they are in.*beside the account in Connections/u
        );
        assert.match(started.how, /up to 1 minute/u);
        assert.equal(
          handoff,
          `Sign in to Shop here, as the account "personal". iii notices when you're in. If nothing happens, press the button. Leave this tab open until Connections says Connected.`
        );
      });
      yield* finish;
      const first = h.kept.get(key);
      if (scenario === "twice") {
        yield* finish;
      }
      if (scenario !== "frame") {
        return [first, h.kept.get(key)];
      }
      phase = "check";
      const checking = yield* Effect.forkChild(call(check, who));
      yield* until(
        "the check",
        TestClock.adjust(250).pipe(Effect.map(() => checking.pollUnsafe())),
        (exit) => exit !== undefined
      );
      yield* Fiber.join(checking);
      const after = h.kept.get(key);
      phase = "run";
      const reading = yield* Effect.forkChild(
        call(run, {
          ...who,
          intent: "read",
          steps: [{ do: "go", path: "/orders" }],
        })
      );
      yield* until(
        "the run",
        TestClock.adjust(250).pipe(Effect.map(() => reading.pollUnsafe())),
        (exit) => exit !== undefined
      );
      yield* Fiber.join(reading);
      return [first, after, h.kept.get(key)];
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return {
    visits,
    snapshots: result.success,
    events: h.events.filter((e) => e.action === `${signIn.id}#person`),
  };
};

test("a foreign frame's cookie is ignored on sign-in, check and run", async () => {
  const { snapshots, events } = await collect("frame");
  assert.deepEqual(
    snapshots.map((s) => s?.cookies.find((c) => c.name === "page")?.value),
    ["sign-in", "check", "run"]
  );
  for (const saved of snapshots) {
    assert.equal(
      saved?.cookies.every((c) => c.name !== "embedded"),
      true
    );
  }
  assert.partialDeepStrictEqual(events[0], {
    web: { cookie_counts: [{ host: "login.example.com", count: 1 }] },
  });
});

for (const scenario of ["redirect", "once", "twice"] as const) {
  test(`sign-in reads a shared origin's cookie page even if its root redirects (${scenario})`, async () => {
    const { snapshots, visits, events } = await collect(scenario);
    assert.equal(visits, { redirect: 1, once: 2, twice: 3 }[scenario]);
    assert.deepEqual(
      snapshots.map((s) => s?.cookies.find((c) => c.name === "login")?.value),
      ["remembered", scenario === "twice" ? undefined : "remembered"]
    );
    if (scenario === "twice") {
      assert.partialDeepStrictEqual(events[1], {
        web: {
          saved: { state: "connected" },
          unread_origins: [provider],
          cookie_counts: [{ host: "login.example.com", count: 0 }],
        },
      });
    } else {
      assert.doesNotMatch(JSON.stringify(events), /unread_origins/u);
    }
  });
}

test("a sign-in on one store drops the old provider cookie if its page stays unread", async () => {
  const { snapshots, events } = await collect("twice", true);
  assert.equal(
    snapshots[0]?.cookies.find((c) => c.name === "login")?.value,
    "remembered"
  );
  assert.equal(
    snapshots[1]?.cookies.some((c) => c.name === "login"),
    false
  );
  assert.partialDeepStrictEqual(events[1], {
    web: { unread_origins: [provider] },
  });
});

test("the event names a login cookie without its value or anything that could name a person", async () => {
  const { events, snapshots } = await collect("redirect", false, [
    "member-4711982_sso.anna%40example.org=private; Path=/api",
    "user-anna-muster=private; Path=/api",
    "tel_41-79-12-34=private; Path=/api",
    "sid_XkqLmPzRtYwBnVcD=private; Path=/api",
    `${"aspnet".repeat(200)}x=private; Path=/api`,
    "JSESSIONID=private; Path=/api",
    "login=remembered; Path=/api; Max-Age=3600",
  ]);
  assert.equal(snapshots[0]?.cookies.length, 8);
  assert.partialDeepStrictEqual(events[0], {
    web: {
      login_cookies: [
        {
          ends: "session",
          host: "login.example.com",
          name: "member-…_sso.….…",
          path: "/api",
        },
        { name: "user-…-…" },
        { name: "…_…-…-…-…" },
        { name: "sid_…" },
        { name: "…" },
        { name: "JSESSIONID" },
        { host: "login.example.com", name: "login", path: "/api" },
      ],
    },
  });
  assert.doesNotMatch(JSON.stringify(events), /4711982|anna|private/u);
  // Of the cookies alone, without their end: a trace id or a time can hold any two digits.
  const web = events[0]?.web;
  assert.ok(Predicate.hasProperty(web, "login_cookies"));
  const named = JSON.stringify(web.login_cookies).replaceAll(
    /"ends":"[^"]*"/gu,
    ""
  );
  assert.match(named, /"name":"user-…-…"/u);
  assert.doesNotMatch(named, /muster|79|Xkq/u);
});

test("a failed API check does not even read the tab's changed cookies or storage", async () => {
  let storageReads = 0;
  let cookieReads = 0;
  const browser = fakeBrowser({
    beforeStorage: (): undefined => {
      storageReads += 1;
    },
    beforeCookies: () => {
      cookieReads += 1;
    },
    send: async (url) =>
      await Promise.resolve(
        url.pathname === "/check"
          ? Response.json({}, { status: 401 })
          : new Response("App", {
              headers: { "set-cookie": "page=changed; Path=/" },
            })
      ),
  });
  const initial = { storage: {}, saved_at: "", cookies: [] };
  const h = harness({ browser, settings: { pace_ms: 0 }, testClock: true });
  const result = await h.run(
    Effect.gen(function* refused() {
      yield* call(register, { ...site, signed_in: { endpoint: "/check" } });
      yield* saveAccount({ ...who, state: "connected" });
      h.kept.set(key, initial);
      const checking = yield* Effect.forkChild(call(check, who));
      yield* until(
        "the refusal",
        TestClock.adjust(250).pipe(Effect.map(() => checking.pollUnsafe())),
        (exit) => exit !== undefined
      );
      return yield* Fiber.join(checking);
    })
  );
  assert.ok(result._tag === "Success");
  assert.equal(result.success.why, "signed_out");
  assert.equal(storageReads, 0);
  assert.equal(cookieReads, 0);
  assert.equal(h.kept.get(key), initial);
});
