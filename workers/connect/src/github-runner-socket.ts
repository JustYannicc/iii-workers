// Where the service that runs GitHub's jobs on the engine's own machine asks for what registers a
// runner at a repository: a guarded socket of its own (guarded-socket.ts, CONNECT_GITHUB_RUNNER_SOCKET).
// Connect asks GitHub itself, so the login is never handed out here.
//
//   POST /runner-registration {"repository": "owner/name"}
//     -> 200 {"token", "expires_at"}
//   refused -> {"error"}: bad-request 400, not-switched-on 403, not-private 403, repository-changed
//   409 (renamed, moved, or another one under the name: the list has to be corrected), sign-in-again
//   409, not-connected 503, github 502 (GitHub did not give it, and connect's log says why),
//   too-many 429 with "retry_after_s", the seconds until it may be asked again
//
// Whoever holds such a token can register a machine of their own and get the repository's jobs,
// secrets included, for as long as GitHub takes it (an hour). So only for the repositories whoever
// runs the engine names (CONNECT_GITHUB_RUNNER_REPOSITORIES), each with GitHub's number, so that
// another one under its name gets nothing, and only while GitHub says that it is private: anybody
// can send a public one a pull request, whose code would then run here. One token does for the whole
// hour, however often it is used, so each repository has a limit.
import { Clock, Effect, Option, Schema } from "effect";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";
import { EvlogLogger, sayOnChange } from "iii-effect";

import { checkAccount } from "./check.ts";
import { login } from "./github-login.ts";
import type { Login } from "./github-login.ts";
import { openDoor } from "./guarded-socket.ts";
import type { Answer } from "./guarded-socket.ts";

const STATUS = {
  "bad-request": 400,
  github: 502,
  "not-connected": 503,
  "not-private": 403,
  "not-switched-on": 403,
  "repository-changed": 409,
  "sign-in-again": 409,
  "too-many": 429,
} as const;

/** How often one repository may be asked about in any hour, whatever the answers were. */
const MOST_ASKED = 10;
const HOUR = 3_600_000_000_000n;
const SECOND = 1_000_000_000n;

const refused = (error: keyof typeof STATUS): Answer => ({
  body: { error },
  status: STATUS[error],
});

const FullName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]+\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/u)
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

/** Why there is no token, beside what whose login it is may say. */
class Unregistered extends Schema.TaggedError<Unregistered>()("Unregistered", {
  error: Schema.Literals([
    "github",
    "not-private",
    "repository-changed",
    "sign-in-again",
  ]),
  /** For connect's log. */
  why: Schema.String,
}) {}

/** GitHub did not give it, for a reason that may pass. */
const failed = (why: string) => new Unregistered({ error: "github", why });

const changed = () =>
  new Unregistered({
    error: "repository-changed",
    why: "it was renamed or moved, or another one has its name now; the list has to say so",
  });

/** What connect's log says works or fails, once for each change, of one repository. */
const handingOut = (repository: string) =>
  `handing out what registers a GitHub runner at ${repository}`;

/**
 * One call to GitHub's API with the login. A failure says GitHub's status and no more: what GitHub
 * answered may hold a token, and what was asked holds the login.
 */
const askGitHub = Effect.fnUntraced(function* askGitHub<A>(
  { record, service, token }: Login,
  request: (url: string) => HttpClientRequest.HttpClientRequest,
  path: string,
  answer: Schema.Codec<A, unknown>,
  /** What is asked, for connect's log. */
  what: string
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
    Effect.mapError(() => failed(`GitHub did not answer, asked for ${what}`))
  );
  if (response.status === 401) {
    // Connect's own check: it asks who the login is, and marks the account when GitHub ended it.
    const status = yield* checkAccount(service, record);
    return yield* status === "needs_sign_in"
      ? new Unregistered({
          error: "sign-in-again",
          why: "GitHub no longer takes the login",
        })
      : failed(`GitHub answered 401, asked for ${what}`);
  }
  if (response.status >= 300 && response.status < 400) {
    return yield* changed();
  }
  if (response.status < 200 || response.status > 299) {
    return yield* failed(
      `GitHub answered ${response.status}, asked for ${what}`
    );
  }
  return yield* HttpClientResponse.schemaBodyJson(answer)(response).pipe(
    Effect.timeout("20 seconds"),
    Effect.mapError(() =>
      failed(`GitHub's answer does not read, asked for ${what}`)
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
    Repository,
    "the repository"
  );
  if (
    repository.id !== number ||
    repository.full_name.toLowerCase() !== name.toLowerCase()
  ) {
    return yield* changed();
  }
  if (!repository.private) {
    return yield* new Unregistered({
      error: "not-private",
      why: "it is not private",
    });
  }
  const body = yield* askGitHub(
    found.value,
    HttpClientRequest.post,
    `/repos/${name}/actions/runners/registration-token`,
    Registration,
    "the token"
  );
  return { body, status: 200 } satisfies Answer;
});

/**
 * Counts a question about a repository and answers 0, or in how many seconds there is room for one.
 * By a clock nobody can set; in memory, so a connect that starts again counts from nothing.
 */
const limiter = () => {
  const asked = new Map<string, readonly bigint[]>();
  return Effect.fnUntraced(function* roomIn(repository: string) {
    const now = yield* Clock.monotonicTimeNanos;
    const known = asked.get(repository) ?? [];
    const lately = known.filter((at) => now - at < HOUR);
    const [first] = lately;
    if (first !== undefined && lately.length >= MOST_ASKED) {
      // Rounded up: asked again then, there is room.
      return Number((first + HOUR - now + SECOND - 1n) / SECOND);
    }
    asked.set(repository, [...lately, now]);
    return 0;
  });
};

/** One question and its answer. The wide event says the repository, never a token or the login. */
const answerRunner = (switchedOn: ReadonlyMap<string, number>) => {
  const roomIn = limiter();
  return Effect.fn("github.runnerSocket")(function* answerOne(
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
      const say = (why: string | undefined) =>
        sayOnChange(handingOut(repository.toLowerCase()), why);
      const wait = yield* roomIn(repository.toLowerCase());
      if (wait > 0) {
        yield* say(`it was asked for more than ${MOST_ASKED} times in an hour`);
        const { body: said, status } = refused("too-many");
        return { body: { ...said, retry_after_s: wait }, status };
      }
      return yield* registration(repository, number).pipe(
        Effect.tap(({ status }) =>
          status === 200 ? say(undefined) : Effect.void
        ),
        Effect.catchTags({
          NotKnown: ({ why }) => say(why).pipe(Effect.as(refused("github"))),
          SignInRequired: () =>
            say("the account needs a sign-in").pipe(
              Effect.as(refused("sign-in-again"))
            ),
          Unregistered: ({ error, why }) =>
            say(why).pipe(Effect.as(refused(error))),
        })
      );
    });
    const answer = yield* answered.pipe(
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
};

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
  // Two numbers for one name: whichever was meant, it is not known.
  if (switchedOn.size < Object.keys(named.value).length) {
    yield* Effect.logWarning(
      "no GitHub runner can register: CONNECT_GITHUB_RUNNER_REPOSITORIES names a repository twice"
    );
    return;
  }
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
