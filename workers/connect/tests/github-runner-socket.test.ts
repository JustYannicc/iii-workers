// The socket the service that runs GitHub's jobs asks for a runner's registration on
// (src/github-runner-socket.ts): only for a private repository that is switched on, and never the
// login. The socket itself is tested in github-socket.test.ts.
import assert from "node:assert/strict";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { IncomingMessage, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Fiber, Schema } from "effect";
import { waitFor } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { accountsOf } from "../src/accounts.ts";
import { removeAccountLive } from "../src/functions.ts";
import { listenForRunners } from "../src/github-runner-socket.ts";
import { listenForLogin } from "../src/github-socket.ts";
import { registrationOf } from "./github-cli-stand-in.ts";
import { FIRST, world } from "./github-sign-in-world.ts";
import { recordingTracer } from "./listed-world.ts";

const JOBS = "Ada/jobs";
const NUMBER = 4711;
const LIST = JSON.stringify({ [JOBS]: NUMBER });
const LOOK = `GET /repos/${JOBS}`;
const REGISTER = `POST /repos/${JOBS}/actions/runners/registration-token`;

const readAnswer = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.String))
);

const ask = (
  at: string,
  body = JSON.stringify({ repository: JOBS }),
  url = "/runner-registration",
  method = "POST"
) =>
  Effect.promise(async () => {
    const asked = request({ method, path: url, socketPath: at });
    asked.end(body);
    const [answer] = Schema.decodeUnknownSync(
      Schema.Tuple([Schema.instanceOf(IncomingMessage)])
    )(await once(asked, "response"));
    let text = "";
    for await (const chunk of answer.setEncoding("utf-8")) {
      text += String(chunk);
    }
    return { body: readAnswer(text), status: answer.statusCode };
  });

/** Waits until the socket is there with its mode. */
const ready = (at: string) =>
  waitFor(
    "the socket",
    Effect.sync(() => existsSync(at) && statSync(at).mode % 0o1000 === 0o660)
  );

const refusal = (error: string, status: number) => ({
  body: { error },
  status,
});

const opened = async (connected = true) => {
  const made = await world();
  made.github.repositories.set(NUMBER, { full_name: JOBS, private: true });
  if (connected) {
    await made.connect();
  }
  const folder = mkdtempSync(path.join(tmpdir(), "ghr-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const at = path.join(folder, "runner.sock");
  /** Runs `then` while connect listens there. */
  const during = async <A>(then: Effect.Effect<A>, list = LIST) =>
    await made.run(
      Effect.scoped(
        Effect.gen(function* listening() {
          yield* listenForRunners(at, list).pipe(Effect.forkScoped);
          yield* ready(at);
          return yield* then;
        })
      )
    );
  return { ...made, at, during };
};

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

test("it opens no socket in the folder where the login is handed out, and leaves that one alone", async () => {
  const { at, lines, run } = await opened();
  const loginAt = path.join(path.dirname(at), "github.sock");
  const answered = await run(
    Effect.scoped(
      Effect.gen(function* both() {
        yield* Effect.all([
          listenForLogin(loginAt).pipe(Effect.forkScoped),
          listenForRunners(at, LIST, loginAt).pipe(Effect.forkScoped),
        ]);
        yield* waitFor(
          "the refusal",
          Effect.sync(() =>
            lines.some((line) => line.includes("another socket's"))
          )
        );
        yield* ready(loginAt);
        return yield* ask(loginAt, JSON.stringify({ right: "read" }), "/token");
      })
    )
  );
  assert.deepEqual(answered, { body: { token: FIRST }, status: 200 });
  assert.equal(existsSync(at), false);
});

test("in folders of their own both sockets answer, each only its own question", async () => {
  const one = await opened();
  const folder = mkdtempSync(path.join(tmpdir(), "ghl-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const loginAt = path.join(folder, "github.sock");
  const right = JSON.stringify({ right: "read" });
  const answers = await one.run(
    Effect.scoped(
      Effect.gen(function* both() {
        yield* Effect.all([
          listenForLogin(loginAt).pipe(Effect.forkScoped),
          listenForRunners(one.at, LIST, loginAt).pipe(Effect.forkScoped),
        ]);
        yield* ready(loginAt);
        yield* ready(one.at);
        return yield* Effect.all([
          ask(one.at),
          ask(loginAt, right, "/token"),
          ask(one.at, right, "/token"),
          ask(loginAt),
        ]);
      })
    )
  );
  assert.deepEqual(answers, [
    { body: registrationOf(JOBS), status: 200 },
    { body: { token: FIRST }, status: 200 },
    refusal("bad-request", 400),
    refusal("bad-request", 400),
  ]);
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
