/* oxlint-disable max-classes-per-file -- the one failure and the one service it is a failure of. */
// What registers a runner at a repository, from connect's socket: connect asks GitHub with the
// person's login and answers with this alone, so the login never gets here. GitHub takes one for an
// hour, as often as it is used, and connect asks GitHub each time whether the repository is private.
// Connect answers a few times an hour for each repository, whatever the answers were, so a good one
// is kept until GitHub refuses it or connect says that something is wrong.
import { request } from "node:http";

import { Clock, Context, Effect, Layer, Redacted, Schema } from "effect";

/** Longer than connect's own four waits of twenty seconds. */
const PATIENCE_MS = 100_000;
const MOST_ANSWER = 16_384;
/** Asked for anew this long before it ends. */
const AHEAD_MS = 60_000;
/** Not asked again for this long when connect says "too many" and not until when, and never for longer than the most. */
const TOO_MANY_S = 600;
const MOST_TOO_MANY_S = 3600;
const SECOND = 1_000_000_000n;
/** After these the last registration still stands: they say nothing about it. */
const PASSING: ReadonlySet<string> = new Set([
  "github",
  "no-answer",
  "too-many",
]);

export const Refusal = Schema.Literals([
  "bad-request",
  "github",
  "not-connected",
  "not-private",
  "not-switched-on",
  "repository-changed",
  "sign-in-again",
  "too-many",
]);

/** Connect gave no registration: its own word for why, or that it did not answer. */
export class NoRegistration extends Schema.TaggedError<NoRegistration>()(
  "NoRegistration",
  { reason: Schema.Union([Refusal, Schema.Literal("no-answer")]) }
) {
  override get message() {
    return WORDS[this.reason];
  }
}

const WORDS = {
  "bad-request":
    "Connect did not understand the question; the two need the same version.",
  github: "GitHub gave no registration. Connect's log says why.",
  "no-answer": "Connect does not answer. It may be restarting.",
  "not-connected":
    "No GitHub account is connected. Connect one on the Connections page.",
  "not-private": "The repository is public, and only private ones run here.",
  "not-switched-on":
    "Connect's list does not name this repository. Whoever runs the server adds it.",
  "repository-changed":
    "The repository was renamed or moved. Whoever runs the server corrects the list.",
  "sign-in-again":
    "GitHub needs a new sign-in. Sign in again on the Connections page.",
  "too-many":
    "Connect was asked about this repository too often. It is asked again by itself, in about an hour at the latest.",
} as const satisfies Record<typeof Refusal.Type | "no-answer", string>;

const Given = Schema.fromJsonString(
  Schema.Struct({
    expires_at: Schema.NonEmptyString,
    token: Schema.NonEmptyString,
  })
);
const Refused = Schema.fromJsonString(
  Schema.Struct({
    error: Refusal,
    /** With "too-many": the seconds until there is room again. */
    retry_after_s: Schema.optionalKey(Schema.Finite),
  })
);

export class Registrations extends Context.Service<
  Registrations,
  {
    /** The one that is still good, or a new one from connect. */
    readonly ask: (
      repository: string
    ) => Effect.Effect<Redacted.Redacted, NoRegistration>;
    /** A new one in any case: connect gives none unless the repository is private now. */
    readonly askAnew: (
      repository: string
    ) => Effect.Effect<Redacted.Redacted, NoRegistration>;
    /** GitHub no longer takes it. */
    readonly forget: (repository: string) => Effect.Effect<void>;
  }
>()("github-runner/Registrations") {}

const noAnswer = () => new NoRegistration({ reason: "no-answer" });

const post = (socketPath: string, body: string) =>
  Effect.callback<
    { readonly status: number; readonly text: string },
    NoRegistration
  >((resume) => {
    const fail = () => {
      resume(Effect.fail(noAnswer()));
    };
    const asked = request(
      {
        headers: { "content-type": "application/json" },
        method: "POST",
        path: "/runner-registration",
        socketPath,
      },
      (answer) => {
        let text = "";
        answer.setEncoding("utf-8");
        answer.on("data", (chunk: string) => {
          text += chunk;
          if (text.length > MOST_ANSWER) {
            answer.destroy();
            fail();
          }
        });
        answer.on("error", fail);
        answer.on("end", () => {
          resume(Effect.succeed({ status: answer.statusCode ?? 0, text }));
        });
      }
    );
    asked.on("error", fail);
    asked.end(body);
    return Effect.sync(() => {
      asked.destroy();
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: PATIENCE_MS,
      orElse: () => Effect.fail(noAnswer()),
    })
  );

/** Connect's answers, asked on the socket at `socketPath`. */
export const registrationsAt = (socketPath: string) =>
  Layer.sync(Registrations, () => {
    const kept = new Map<
      string,
      { readonly ends: number; readonly token: Redacted.Redacted }
    >();
    /** Until when connect has no room for a question about a repository, by a clock nobody can set. */
    const closedUntil = new Map<string, bigint>();

    const askConnect = Effect.fnUntraced(function* askConnect(
      repository: string
    ) {
      const closed = closedUntil.get(repository);
      if (closed !== undefined && closed > (yield* Clock.monotonicTimeNanos)) {
        return yield* new NoRegistration({ reason: "too-many" });
      }
      const { status, text } = yield* post(
        socketPath,
        JSON.stringify({ repository })
      );
      if (status !== 200) {
        const { error, retry_after_s } = yield* Schema.decodeUnknownEffect(
          Refused
        )(text).pipe(Effect.mapError(noAnswer));
        if (error === "too-many") {
          const wait = Math.min(retry_after_s ?? TOO_MANY_S, MOST_TOO_MANY_S);
          closedUntil.set(
            repository,
            (yield* Clock.monotonicTimeNanos) + BigInt(Math.ceil(wait)) * SECOND
          );
        }
        return yield* new NoRegistration({ reason: error });
      }
      const given = yield* Schema.decodeUnknownEffect(Given)(text).pipe(
        Effect.mapError(noAnswer)
      );
      const token = Redacted.make(given.token);
      kept.set(repository, { ends: Date.parse(given.expires_at), token });
      return token;
    });

    const askAnew = (repository: string) =>
      askConnect(repository).pipe(
        Effect.tapError(({ reason }) =>
          Effect.sync(() => {
            if (!PASSING.has(reason)) {
              kept.delete(repository);
            }
          })
        )
      );
    const ask = Effect.fnUntraced(function* ask(repository: string) {
      const known = kept.get(repository);
      return known !== undefined &&
        known.ends - (yield* Clock.currentTimeMillis) > AHEAD_MS
        ? known.token
        : yield* askAnew(repository);
    });
    return {
      ask,
      askAnew,
      forget: (repository: string) =>
        Effect.sync(() => {
          kept.delete(repository);
        }),
    };
  });
