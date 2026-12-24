// The socket the service that runs GitHub's jobs asks on (src/github-runner-socket.ts), in a folder
// of a test's own, with GitHub signed in to and one private repository on the list.
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { IncomingMessage, request } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Schema } from "effect";
import { waitFor } from "iii-effect";
import { onTestFinished } from "vitest";

import { listenForRunners } from "../src/github-runner-socket.ts";
import { world } from "./github-sign-in-world.ts";
import type { InWorld } from "./github-sign-in-world.ts";

export const JOBS = "Ada/jobs";
export const NUMBER = 4711;
export const LIST = JSON.stringify({ [JOBS]: NUMBER });
export const QUESTION = JSON.stringify({ repository: JOBS });
export const LOOK = `GET /repos/${JOBS}`;
export const REGISTER = `POST /repos/${JOBS}/actions/runners/registration-token`;

const readAnswer = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite]))
  )
);

export const ask = (
  at: string,
  body = QUESTION,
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
export const ready = (at: string) =>
  waitFor(
    "the socket",
    Effect.sync(() => existsSync(at) && statSync(at).mode % 0o1000 === 0o660)
  );

export const refusal = (error: string, status: number) => ({
  body: { error },
  status,
});

/** A folder only this user can enter, gone after the test. */
export const ownFolder = () => {
  const folder = mkdtempSync(path.join(tmpdir(), "ghr-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  return folder;
};

export const opened = async (
  connected = true,
  ...around: Parameters<typeof world>
) => {
  const made = await world(...around);
  made.github.repositories.set(NUMBER, { full_name: JOBS, private: true });
  if (connected) {
    await made.connect();
  }
  const at = path.join(ownFolder(), "runner.sock");
  /** Runs `then` while connect listens there. */
  const during = async <A, E>(
    then: Effect.Effect<A, E, InWorld>,
    list = LIST
  ) =>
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
