// The socket the service that runs GitHub's jobs asks for a runner's registration on
// (src/github-runner-socket.ts): only for a private repository that is switched on, and never the
// login. The socket itself is tested in guarded-socket.test.ts, whose login it is in
// github-login.test.ts.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { accountsOf } from "../src/accounts.ts";
import { Declared } from "../src/declared-entries.ts";
import { removeAccountLive } from "../src/functions.ts";
import { listenForRunners } from "../src/github-runner-socket.ts";
import { registrationOf } from "./github-cli-stand-in.ts";
import { FIRST } from "./github-sign-in-world.ts";
import { recordingTracer } from "./listed-world.ts";
import {
  ask,
  JOBS,
  LIST,
  LOOK,
  NUMBER,
  opened,
  ready,
  refusal,
  REGISTER,
} from "./runner-socket-world.ts";

test("it gives what registers a runner at a private repository that is switched on, and logs neither that nor the login", async () => {
  const { at, during, github, lines } = await opened();
  assert.deepEqual(await during(ask(at)), {
    body: registrationOf(JOBS),
    status: 200,
  });
  assert.deepEqual(github.calls, [LOOK, REGISTER]);
  assert.ok(lines.some((line) => line.includes(JOBS)));
  for (const secret of [FIRST, registrationOf(JOBS).token]) {
    assert.ok(!lines.some((line) => line.includes(secret)));
  }
});

test("no request to GitHub leaves a span, and no span holds a token or the login", async () => {
  const { at, run } = await opened();
  const { traced, tracer } = recordingTracer();
  await run(
    Effect.scoped(
      Effect.gen(function* traceable() {
        yield* listenForRunners(at, LIST).pipe(Effect.forkScoped);
        yield* ready(at);
        yield* ask(at);
      })
    ).pipe(Effect.withTracer(tracer))
  );
  assert.ok(traced.some((line) => line.includes("github.runnerSocket")));
  for (const kept of [FIRST, registrationOf(JOBS).token, "/repos/"]) {
    assert.ok(!traced.some((line) => line.includes(kept)), kept);
  }
});

test("whether it is private is asked before every token, and a public one gets none", async () => {
  const { at, during, github, lines } = await opened();
  const answers = await during(
    Effect.gen(function* twice() {
      const before = yield* ask(at);
      github.repositories.set(NUMBER, { full_name: JOBS, private: false });
      return [before.status, yield* ask(at)] as const;
    })
  );
  assert.deepEqual(answers, [200, refusal("not-private", 403)]);
  assert.deepEqual(github.calls, [LOOK, REGISTER, LOOK]);
  assert.ok(lines.some((line) => line.includes("it is not private")));
});

test("a repository nobody switched on is refused without a word to GitHub", async () => {
  const { at, during, github } = await opened();
  github.repositories.set(1, { full_name: "Ada/other", private: true });
  assert.deepEqual(
    await during(ask(at, JSON.stringify({ repository: "Ada/other" }))),
    refusal("not-switched-on", 403)
  );
  assert.deepEqual(github.calls, []);
});

test("another repository under the name gets nothing, nor does one that was renamed", async () => {
  const { at, during, github } = await opened();
  github.repositories.set(NUMBER, { full_name: "Ada/ci", private: true });
  // As GitHub answers for a name that was given up: with where it is now.
  github.instead.set(LOOK, { body: "{}", status: 301 });
  assert.deepEqual(await during(ask(at)), refusal("repository-changed", 409));
  github.instead.clear();
  github.repositories.set(1, { full_name: JOBS, private: true });
  assert.deepEqual(await during(ask(at)), refusal("repository-changed", 409));
  // The number is right, and GitHub calls it something else.
  github.instead.set(LOOK, {
    body: JSON.stringify({ full_name: "Ada/ci", id: NUMBER, private: true }),
    status: 200,
  });
  assert.deepEqual(await during(ask(at)), refusal("repository-changed", 409));
  assert.deepEqual(github.calls, [LOOK, LOOK, LOOK]);
});

test("nothing but the one question is answered", async () => {
  const { at, during, github } = await opened();
  const answers = await during(
    Effect.all([
      ask(at, "{}"),
      ask(at, JSON.stringify({ repository: "../user" })),
      ask(at, JSON.stringify({ repository: `${JOBS}/../../user` })),
      ask(at, JSON.stringify({ path: "/user", repository: JOBS })),
      ask(at, JSON.stringify({ right: "read" }), "/token"),
      ask(at, JSON.stringify({ repository: JOBS, x: "y".repeat(2000) })),
      ask(at, undefined, "/runner-registration", "PUT"),
    ])
  );
  for (const answer of answers) {
    assert.deepEqual(answer, refusal("bad-request", 400));
  }
  assert.deepEqual(github.calls, []);
});

test("nobody connected and a removed account are each said as what they are", async () => {
  const nobody = await opened(false);
  assert.deepEqual(
    await nobody.during(ask(nobody.at)),
    refusal("not-connected", 503)
  );
  const { at, during, run } = await opened();
  await run(removeAccountLive.handler({ account: "main", service: "github" }));
  assert.deepEqual(await during(ask(at)), refusal("not-connected", 503));
});

test("a login GitHub ended is said, and marks its account so the page asks for a sign-in", async () => {
  const { at, during, github, lines, run } = await opened();
  // One 401 while GitHub still knows the person ends nothing.
  github.instead.set(LOOK, { body: "{}", status: 401 });
  assert.deepEqual(await during(ask(at)), refusal("github", 502));
  const [before] = await run(accountsOf("github"));
  assert.equal(before?.status, "connected");
  github.instead.clear();
  github.people.delete(FIRST);
  assert.deepEqual(await during(Effect.all([ask(at), ask(at)])), [
    refusal("sign-in-again", 409),
    refusal("sign-in-again", 409),
  ]);
  const [after] = await run(accountsOf("github"));
  assert.equal(after?.status, "needs_sign_in");
  assert.ok(lines.some((line) => line.includes("no longer takes the login")));
});

test("whatever else GitHub answers is said as GitHub's, once in the log, without what it answered", async () => {
  const { at, during, github, lines } = await opened();
  const secret = registrationOf(JOBS).token;
  const said: [string, string][] = [
    [JSON.stringify({ token: secret }), "does not read"],
    [`${secret} is no JSON`, "does not read"],
  ];
  for (const [body, why] of said) {
    github.instead.set(REGISTER, { body, status: 201 });
    // eslint-disable-next-line no-await-in-loop -- one answer after the other
    const twice = await during(Effect.all([ask(at), ask(at)]));
    assert.deepEqual(twice, [refusal("github", 502), refusal("github", 502)]);
    assert.equal(lines.filter((line) => line.includes(why)).length, 1);
  }
  for (const status of [403, 404, 500]) {
    github.instead.set(REGISTER, { body: secret, status });
    // eslint-disable-next-line no-await-in-loop -- one answer after the other
    assert.deepEqual(await during(ask(at)), refusal("github", 502));
    assert.ok(lines.some((line) => line.includes(`GitHub answered ${status}`)));
  }
  assert.ok(!lines.some((line) => line.includes(secret)));
  assert.ok(!lines.some((line) => line.includes(FIRST)));
});

test("why connect cannot say whose login it is is logged once, however often it is asked, and that it works again", async () => {
  const { at, during, lines } = await opened();
  await during(
    Effect.gen(function* often() {
      const { outcomes } = yield* Declared;
      const kept = [...outcomes];
      outcomes.clear();
      for (let asked = 0; asked < 5; asked += 1) {
        assert.deepEqual(yield* ask(at), refusal("github", 502));
      }
      for (const [index, outcome] of kept) {
        outcomes.set(index, outcome);
      }
      assert.equal((yield* ask(at)).status, 200);
    })
  );
  const said = (words: string) =>
    lines.filter((line) => line.includes(words)).length;
  assert.equal(said("not taken yet"), 1);
  assert.equal(said("at ada/jobs works again"), 1);
});

test("with the state worker away it says that there is no registration now", async () => {
  let away = false;
  const { at, during } = await opened(
    true,
    {},
    {
      intercept: (asked, proceed) =>
        away && asked.functionId.startsWith("state::")
          ? Effect.die(new Error("state away"))
          : proceed,
    }
  );
  away = true;
  assert.deepEqual(await during(ask(at)), refusal("github", 502));
});

test("the log says of each repository by itself what changed, and nothing while nobody is connected", async () => {
  const { at, during, github, lines, run } = await opened();
  const list = JSON.stringify({ [JOBS]: NUMBER, "Ada/site": 2 });
  const both = Effect.all([
    ask(at),
    ask(at, JSON.stringify({ repository: "Ada/site" })),
  ]);
  const said = (words: string) =>
    lines.filter((line) => line.includes(words)).length;
  // Only the first of the two is there.
  await during(both.pipe(Effect.andThen(both)), list);
  assert.equal(said("at ada/site failed: GitHub answered 404"), 1);
  assert.equal(said("works again"), 0);
  await run(removeAccountLive.handler({ account: "main", service: "github" }));
  const [, gone] = await during(both, list);
  assert.deepEqual(gone, refusal("not-connected", 503));
  assert.equal(said("works again"), 0);
  assert.equal(github.calls.length, 6);
});

/** Asks `times` times, one after the other. */
const often = (times: number, asking: ReturnType<typeof ask>) =>
  Effect.all(Array.from({ length: times }, () => asking));
const tooMany = (seconds: number) => ({
  body: { error: "too-many", retry_after_s: seconds },
  status: 429,
});

test("a repository is asked about ten times in any hour, whatever a clock is set to, and the refusal says when again", async () => {
  const { at, github, lines, run } = await opened();
  await run(
    Effect.scoped(
      Effect.gen(function* hours() {
        yield* listenForRunners(at, LIST).pipe(Effect.forkScoped);
        yield* ready(at).pipe(TestClock.withLive);
        yield* often(4, ask(at));
        yield* TestClock.adjust("30 minutes");
        // Another way to write the name is the same repository.
        const shout = JSON.stringify({ repository: JOBS.toUpperCase() });
        yield* often(6, ask(at, shout));
        const asked = github.calls.length;
        yield* TestClock.adjust("500 millis");
        assert.deepEqual(yield* ask(at), tooMany(1800));
        // The clock on the wall goes back; the hour does not.
        yield* TestClock.setTime(0);
        yield* TestClock.adjust("1799 seconds");
        assert.deepEqual(yield* ask(at), tooMany(1));
        assert.equal(github.calls.length, asked);
        yield* TestClock.adjust("1 second");
        // Room for the first four, and what was refused has used up none of it.
        const later = yield* often(5, ask(at));
        assert.deepEqual(
          later.map(({ status }) => status),
          [200, 200, 200, 200, 429]
        );
      })
    ).pipe(Effect.provide(TestClock.layer()))
  );
  const said = (words: string) =>
    lines.filter((line) => line.includes(words)).length;
  assert.equal(said("more than 10 times in an hour"), 2);
  for (const secret of [FIRST, registrationOf(JOBS).token]) {
    assert.ok(!lines.some((line) => line.includes(secret)));
  }
});

test("questions at once count one by one, failed ones too, and each repository by itself", async () => {
  const { at, during, github } = await opened();
  const list = JSON.stringify({ [JOBS]: NUMBER, "Ada/site": 2 });
  const site = ask(at, JSON.stringify({ repository: "Ada/site" }));
  const [answers, other] = await during(
    Effect.gen(function* atOnce() {
      // This one is not at GitHub.
      const all = yield* Effect.all(
        Array.from({ length: 12 }, () => site),
        { concurrency: "unbounded" }
      );
      return [all.map(({ status }) => status), yield* ask(at)] as const;
    }),
    list
  );
  assert.equal(answers.filter((status) => status === 502).length, 10);
  assert.equal(answers.filter((status) => status === 429).length, 2);
  assert.equal(other.status, 200);
  assert.equal(github.calls.length, 12);
});

test("without a repository, or with a list that does not read, there is no socket", async () => {
  const { at, lines, run } = await opened();
  const lists = [
    undefined,
    "",
    "{}",
    "[",
    '{"Ada/jobs":"4711"}',
    '{"jobs":1}',
    '{"Ada/..":1}',
    '{"Ada/jobs":1,"ada/Jobs":2}',
  ];
  for (const list of lists) {
    // It ends by itself: there is nothing to serve.
    // eslint-disable-next-line no-await-in-loop -- one after the other
    await run(
      Effect.scoped(
        listenForRunners(at, list).pipe(
          Effect.forkScoped,
          Effect.flatMap(Fiber.join)
        )
      )
    );
    assert.equal(existsSync(at), false);
  }
  assert.equal(
    lines.filter((line) => line.includes("does not read")).length,
    4
  );
  assert.ok(lines.some((line) => line.includes("names a repository twice")));
});
