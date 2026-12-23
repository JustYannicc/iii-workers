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

import { removeAccountLive } from "../src/functions.ts";
import { listenForRunners } from "../src/github-runner-socket.ts";
import { registrationOf } from "./github-cli-stand-in.ts";
import { FIRST, world } from "./github-sign-in-world.ts";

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
          yield* waitFor(
            "the socket",
            Effect.sync(
              () => existsSync(at) && statSync(at).mode % 0o1000 === 0o660
            )
          );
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

test("whether it is private is asked before every token, and a public one gets none", async () => {
  const { at, during, github } = await opened();
  const answers = await during(
    Effect.gen(function* twice() {
      const before = yield* ask(at);
      github.repositories.set(NUMBER, { full_name: JOBS, private: false });
      return [before.status, yield* ask(at)] as const;
    })
  );
  assert.deepEqual(answers, [200, refusal("not-private", 403)]);
  assert.deepEqual(github.calls, [LOOK, REGISTER, LOOK]);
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
  assert.deepEqual(await during(ask(at)), refusal("github", 502));
  github.instead.clear();
  github.repositories.set(1, { full_name: JOBS, private: true });
  assert.deepEqual(await during(ask(at)), refusal("github", 502));
  assert.deepEqual(github.calls, [LOOK, LOOK]);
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

test("nobody connected, a login GitHub ended and a removed account are each said as what they are", async () => {
  const nobody = await opened(false);
  assert.deepEqual(
    await nobody.during(ask(nobody.at)),
    refusal("not-connected", 503)
  );
  const { at, during, github, run } = await opened();
  github.instead.set(LOOK, { body: "{}", status: 401 });
  assert.deepEqual(await during(ask(at)), refusal("sign-in-again", 409));
  await run(removeAccountLive.handler({ account: "main", service: "github" }));
  assert.deepEqual(await during(ask(at)), refusal("not-connected", 503));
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
  for (const status of [302, 403, 404, 500]) {
    github.instead.set(REGISTER, { body: secret, status });
    // eslint-disable-next-line no-await-in-loop -- one answer after the other
    assert.deepEqual(await during(ask(at)), refusal("github", 502));
    assert.ok(lines.some((line) => line.includes(`GitHub answered ${status}`)));
  }
  assert.ok(!lines.some((line) => line.includes(secret)));
  assert.ok(!lines.some((line) => line.includes(FIRST)));
});

test("without a repository, or with a list that does not read, there is no socket", async () => {
  const { at, lines, run } = await opened();
  const lists = [undefined, "", "{}", "[", '{"Ada/jobs":"4711"}', '{"jobs":1}'];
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
    3
  );
});
