// Where a service on the engine's own machine asks for the GitHub login a person made with gh
// (github-sign-in.ts): a Unix socket in a folder only that service and connect can enter
// (CONNECT_GITHUB_SOCKET). It is no engine function, since whoever reaches the engine's worker port
// could call one: here the folder's owner, group and mode decide. The folder is whoever runs the
// engine's to make, and to make again; connect looks every minute and opens its socket in it anew.
//
//   POST /token {"right": "read|push|pulls|gh-read"} -> 200 {"token"}
//   refused -> {"error"}: bad-request 400, sign-in-again 409, not-connected 503, github 502
//   (connect cannot give it, and its log says why)
//
// The login may do everything the person can, whatever right is named: the right is for the log, and
// the service that asks is the one that keeps to it. It is handed out on the terms of the declared
// copy, for the account that copy is for.
import { Effect, Option, Redacted, Schema } from "effect";
import { EvlogLogger, sayOnChange } from "iii-effect";

import { login } from "./github-login.ts";
import { openDoor } from "./guarded-socket.ts";
import type { Answer } from "./guarded-socket.ts";

const STATUS = {
  "bad-request": 400,
  github: 502,
  "not-connected": 503,
  "sign-in-again": 409,
} as const;

const Asked = Schema.fromJsonString(
  Schema.Struct({
    right: Schema.Literals(["read", "push", "pulls", "gh-read"]),
  })
);
const readAsked = Schema.decodeUnknownOption(Asked, {
  onExcessProperty: "error",
});

const refused = (error: keyof typeof STATUS): Answer => ({
  body: { error },
  status: STATUS[error],
});

/** What connect's log says works or fails, once for each change: agents ask again and again. */
const HANDING_OUT = "handing out the GitHub login";

/** One question and its answer. The wide event says the right that was named, never the login. */
export const answerSocket = Effect.fn("github.socket")(function* answerSocket(
  method: string,
  url: string,
  body: string | undefined
) {
  const log = yield* EvlogLogger;
  const asked =
    method === "POST" && url === "/token" && body !== undefined
      ? readAsked(body)
      : Option.none();
  const answered = Effect.gen(function* answered() {
    if (Option.isNone(asked)) {
      return refused("bad-request");
    }
    log.set({ connect: { github: { right: asked.value.right } } });
    const found = yield* login();
    yield* sayOnChange(HANDING_OUT, undefined);
    return Option.isNone(found)
      ? refused("not-connected")
      : ({
          body: { token: Redacted.value(found.value.token) },
          status: 200,
        } satisfies Answer);
  });
  const answer = yield* answered.pipe(
    // Swallowed on purpose: whoever asked is told, and the account's row says why.
    Effect.catchTag("SignInRequired", () =>
      Effect.succeed(refused("sign-in-again"))
    ),
    Effect.catchTag("NotKnown", ({ why }) =>
      sayOnChange(HANDING_OUT, why).pipe(Effect.as(refused("github")))
    ),
    // Whatever else goes wrong is connect's own: logged, and said as no more than that.
    Effect.catchCause((cause) =>
      Effect.logError("the GitHub login could not be read", cause).pipe(
        Effect.as(refused("github"))
      )
    )
  );
  log.set({ connect: { status: answer.status } });
  return answer;
});

/** Serves the socket at `given` for as long as connect runs. */
export const listenForLogin = (given: string | undefined) =>
  openDoor({
    answer: answerSocket,
    event: "connect.github-socket",
    given,
    setting: "CONNECT_GITHUB_SOCKET",
    what: "the GitHub login",
  });
