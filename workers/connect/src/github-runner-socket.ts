// Where the service that runs GitHub's jobs on the engine's own machine asks for what registers a
// runner at a repository: a guarded socket of its own (guarded-socket.ts, CONNECT_GITHUB_RUNNER_SOCKET).
// Connect asks GitHub itself, so the login is never handed out here.
//
//   POST /runner-registration {"repository": "owner/name"}
//     -> 200 {"token", "expires_at"}
//   refused -> {"error"}: bad-request 400, not-switched-on 403, not-private 403, sign-in-again 409,
//   not-connected 503, github 502 (GitHub did not give it, and connect's log says why)
//
// Whoever holds such a token can register a machine of their own and get the repository's jobs,
// secrets included, for as long as GitHub takes it (an hour). So only for the repositories whoever
// runs the engine names (CONNECT_GITHUB_RUNNER_REPOSITORIES), each with GitHub's number, so that
// another one under its name gets nothing, and only while GitHub says that it is private: anybody
// can send a public one a pull request, whose code would then run here.
import type { Redacted } from "effect";
import { Effect, Option, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { EvlogLogger, sayOnChange } from "iii-effect";

import type { Service } from "./contracts.ts";
import { login, NotKnown } from "./github-login.ts";
import { openDoor } from "./guarded-socket.ts";
import type { Answer } from "./guarded-socket.ts";

const STATUS = {
  "bad-request": 400,
  github: 502,
  "not-connected": 503,
  "not-private": 403,
  "not-switched-on": 403,
  "sign-in-again": 409,
} as const;

const refused = (error: keyof typeof STATUS): Answer => ({
  body: { error },
  status: STATUS[error],
});

const FullName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/u)
);

const readAsked = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ repository: FullName })),
  { onExcessProperty: "error" }
);

/** The repositories switched on: GitHub's number of each, by its full name. */
const readSwitchedOn = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Record(FullName, Schema.Int.check(Schema.isGreaterThan(0)))
  ),
  // A name that is none is said, never left out.
  { onExcessProperty: "error" }
);

const Repository = Schema.Struct({
  full_name: FullName,
  id: Schema.Int,
  private: Schema.Boolean,
});

const Registration = Schema.Struct({
  expires_at: Schema.NonEmptyString,
  token: Schema.NonEmptyString,
});

/** GitHub no longer takes the login. */
class LoginEnded extends Schema.TaggedError<LoginEnded>()("LoginEnded", {}) {}

/** What connect's log says works or fails, once for each change. */
const HANDING_OUT = "handing out what registers a GitHub runner";

/**
 * One call to GitHub's API with the login. A failure says GitHub's status and no more: what GitHub
 * answered may hold a token, and what was asked holds the login.
 */
const askGitHub = Effect.fnUntraced(function* askGitHub<A>(
  {
    service,
    token,
  }: { readonly service: Service; readonly token: Redacted.Redacted },
  request: (url: string) => HttpClientRequest.HttpClientRequest,
  path: string,
  answer: Schema.Codec<A, unknown>
) {
  const client = yield* HttpClient.HttpClient;
  const response = yield* request(
    `${service.api.base_url.replace(/\/+$/u, "")}${path}`
  ).pipe(
    HttpClientRequest.bearerToken(token),
    HttpClientRequest.setHeaders({
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
    }),
    client.execute,
    Effect.timeout("20 seconds"),
    Effect.mapError(() => new NotKnown({ why: "GitHub did not answer" }))
  );
  if (response.status === 401) {
    return yield* new LoginEnded();
  }
  if (response.status < 200 || response.status > 299) {
    return yield* new NotKnown({ why: `GitHub answered ${response.status}` });
  }
  return yield* HttpClientResponse.schemaBodyJson(answer)(response).pipe(
    Effect.timeout("20 seconds"),
    Effect.mapError(
      () => new NotKnown({ why: "GitHub's answer does not read" })
    )
  );
});

/** What registers a runner at the repository, while it is the one of that number and private. */
const registration = Effect.fnUntraced(function* registration(
  name: string,
  number: number
) {
  const found = yield* login();
  if (Option.isNone(found)) {
    return refused("not-connected");
  }
  // One that was renamed or handed to somebody answers with a redirect, which is not followed.
  const repository = yield* askGitHub(
    found.value,
    HttpClientRequest.get,
    `/repos/${name}`,
    Repository
  );
  if (
    repository.id !== number ||
    repository.full_name.toLowerCase() !== name.toLowerCase()
  ) {
    return yield* new NotKnown({
      why: "another repository has that name now",
    });
  }
  if (!repository.private) {
    return refused("not-private");
  }
  const body = yield* askGitHub(
    found.value,
    HttpClientRequest.post,
    `/repos/${name}/actions/runners/registration-token`,
    Registration
  );
  return { body, status: 200 } satisfies Answer;
});

/** One question and its answer. The wide event says the repository, never a token or the login. */
const answerRunner = (switchedOn: ReadonlyMap<string, number>) =>
  Effect.fn("github.runnerSocket")(function* answerOne(
    method: string,
    url: string,
    body: string | undefined
  ) {
    const log = yield* EvlogLogger;
    const asked =
      method === "POST" && url === "/runner-registration" && body !== undefined
        ? readAsked(body)
        : Option.none();
    const answered = Effect.gen(function* answered() {
      if (Option.isNone(asked)) {
        return refused("bad-request");
      }
      const { repository } = asked.value;
      const number = switchedOn.get(repository.toLowerCase());
      if (number === undefined) {
        return refused("not-switched-on");
      }
      log.set({ connect: { github: { repository } } });
      const given = yield* registration(repository, number);
      yield* sayOnChange(
        HANDING_OUT,
        given.status === STATUS["not-private"]
          ? `${repository} is not private`
          : undefined
      );
      return given;
    });
    const answer = yield* answered.pipe(
      // Swallowed on purpose: whoever asked is told, and the account's row says why.
      Effect.catchTags({
        LoginEnded: () => Effect.succeed(refused("sign-in-again")),
        NotKnown: ({ why }) =>
          sayOnChange(HANDING_OUT, why).pipe(Effect.as(refused("github"))),
        SignInRequired: () => Effect.succeed(refused("sign-in-again")),
      }),
      // Whatever else goes wrong is connect's own: logged, and said as no more than that.
      Effect.catchCause((cause) =>
        Effect.logError("a runner's registration could not be had", cause).pipe(
          Effect.as(refused("github"))
        )
      ),
      // No request to GitHub leaves a span, and none follows a redirect with the login.
      Effect.provideService(HttpClient.TracerDisabledWhen, () => true),
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" })
    );
    log.set({ connect: { status: answer.status } });
    return answer;
  });

/** Serves the socket at `given` for the repositories in `list`. None named: no socket. */
export const listenForRunners = Effect.fnUntraced(function* listenForRunners(
  given: string | undefined,
  list: string | undefined
) {
  if ((given ?? "").trim() === "") {
    return;
  }
  const named = readSwitchedOn((list ?? "").trim() || "{}");
  if (Option.isNone(named)) {
    yield* Effect.logWarning(
      "no GitHub runner can register: CONNECT_GITHUB_RUNNER_REPOSITORIES does not read"
    );
    return;
  }
  const switchedOn = new Map(
    Object.entries(named.value).map(([name, number]) => [
      name.toLowerCase(),
      number,
    ])
  );
  if (switchedOn.size === 0) {
    yield* Effect.logInfo(
      "no GitHub runner can register: no repository is switched on"
    );
    return;
  }
  yield* openDoor({
    answer: answerRunner(switchedOn),
    event: "connect.github-runner-socket",
    given,
    setting: "CONNECT_GITHUB_RUNNER_SOCKET",
    what: "what registers a GitHub runner",
  });
});
