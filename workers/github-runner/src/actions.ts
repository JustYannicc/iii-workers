// GitHub's queue of waiting jobs for one repository. A "runner scale set" is a label jobs name in
// runs-on, a session is the one listener it has, and a poll is held open for up to fifty seconds
// until something changes. Only requests out, so nothing here listens to the internet.
import { Effect, Option, Redacted, Ref, Schema } from "effect";
import { HttpClientRequest } from "effect/http";
import type { HttpClientResponse } from "effect/http";

import type { NoRegistration } from "./registration.ts";
import { actionsService, addressOf, API_VERSION, read } from "./service.ts";
import type { ActionsFailed } from "./service.ts";

const SETS = "_apis/runtime/runnerscalesets";
const AGENTS = "_apis/distributedtask/pools/0/agents";
/** GitHub answers a poll within fifty. */
const POLL_SECONDS = 75;
/** GitHub's group for a repository's own runners. */
const DEFAULT_GROUP = 1;

const ScaleSet = Schema.Struct({ id: Schema.Int });
const ScaleSets = Schema.Struct({ value: Schema.Array(ScaleSet) });
const Statistics = Schema.Struct({
  totalAssignedJobs: Schema.Int,
  totalRunningJobs: Schema.Int,
});
const Session = Schema.Struct({
  messageQueueAccessToken: Schema.NonEmptyString,
  messageQueueUrl: Schema.NonEmptyString,
  sessionId: Schema.NonEmptyString,
  statistics: Schema.optionalKey(Schema.NullOr(Statistics)),
});
const Jit = Schema.Struct({
  encodedJITConfig: Schema.NonEmptyString,
  runner: Schema.Struct({ id: Schema.Int }),
});
const Message = Schema.Struct({
  body: Schema.optionalKey(Schema.NullOr(Schema.String)),
  messageId: Schema.Int,
  statistics: Schema.optionalKey(Schema.NullOr(Statistics)),
});
const Said = Schema.optionalKey(Schema.NullOr(Schema.String));
const Event = Schema.Struct({
  jobDisplayName: Said,
  jobId: Said,
  messageType: Schema.String,
  result: Said,
  runnerName: Said,
  workflowRunId: Schema.optionalKey(Schema.NullOr(Schema.Int)),
});
const readEvents = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(Schema.Unknown))
);
const readEvent = Schema.decodeUnknownOption(Event);

export type JobEvent = typeof Event.Type;

export interface News {
  /** None when GitHub did not say. */
  readonly counts: Counts | undefined;
  /** The jobs a runner took that are over. */
  readonly finished: readonly JobEvent[];
  /** Takes the news off GitHub's queue. Until then GitHub tells it again. */
  readonly taken: Effect.Effect<void, ActionsFailed | NoRegistration>;
}

/** The jobs GitHub has given to the scale set. */
export interface Counts {
  /** A runner has them. */
  readonly running: number;
  /** No runner has taken them yet. */
  readonly waiting: number;
}

const countsIn = ({
  totalAssignedJobs,
  totalRunningJobs,
}: typeof Statistics.Type): Counts => ({
  running: totalRunningJobs,
  waiting: totalAssignedJobs - totalRunningJobs,
});

/** One given back before any runner took it is "completed" too, with no runner's name. */
const isFinished = ({ messageType, runnerName }: JobEvent) =>
  messageType === "JobCompleted" && (runnerName ?? "") !== "";

/** The scale set named `label`, made when the repository has none yet. */
const scaleSet = Effect.fnUntraced(function* scaleSet(
  { ask }: Effect.Success<ReturnType<typeof actionsService>>,
  label: string
) {
  const what = `the label ${label}`;
  const { value } = yield* ask({
    method: "GET",
    path: SETS,
    query: { name: label, runnerGroupId: String(DEFAULT_GROUP) },
    what,
  }).pipe(Effect.flatMap(read(what, ScaleSets)));
  const [found] = value;
  if (found !== undefined) {
    return found;
  }
  return yield* ask({
    body: {
      // The image's runner is moved with the image, never by itself in the middle of a job.
      RunnerSetting: { disableUpdate: true },
      labels: [{ name: label, type: "System" }],
      name: label,
      runnerGroupId: DEFAULT_GROUP,
    },
    method: "POST",
    path: SETS,
    what,
  }).pipe(Effect.flatMap(read(what, ScaleSet)));
});

/**
 * The queue of `repository` for jobs that name `label`, listening for as long as the scope lives.
 * `api` is GitHub's API, a stand-in's in tests.
 */
export const openQueue = Effect.fnUntraced(function* openQueue(options: {
  readonly api: string;
  readonly label: string;
  readonly owner: string;
  readonly repository: string;
  readonly retryMs?: number | undefined;
}) {
  const { api, label, owner, repository, retryMs } = options;
  const service = yield* actionsService(api, repository, retryMs);
  const { id } = yield* scaleSet(service, label);
  const sessions = `${SETS}/${id}/sessions`;

  // One listener at a time. One that a killed worker left goes by itself after about a minute.
  const opened = yield* Effect.acquireRelease(
    service
      .ask({
        body: { ownerName: owner },
        method: "POST",
        path: sessions,
        what: "listening for jobs",
      })
      .pipe(Effect.flatMap(read("listening for jobs", Session))),
    ({ sessionId }) =>
      service
        .ask({
          method: "DELETE",
          path: `${sessions}/${sessionId}`,
          what: "no longer listening",
        })
        .pipe(
          Effect.interruptible,
          Effect.timeoutOption("5 seconds"),
          // Swallowed on purpose: GitHub drops it by itself, and nothing waits for this one.
          Effect.ignore
        )
  );
  const session = yield* Ref.make(opened);
  const last = yield* Ref.make(0);

  /** One request to the session's own queue, with a new key when the old one has ended. */
  const onQueue = (
    what: string,
    asked: {
      readonly after?: string;
      readonly capacity: number;
      readonly method: "DELETE" | "GET";
      readonly seconds: number;
    }
  ) => {
    const once = Effect.gen(function* once() {
      const { messageQueueAccessToken, messageQueueUrl } =
        yield* Ref.get(session);
      const address = new URL(messageQueueUrl);
      address.pathname += asked.after ?? "";
      const seen = yield* Ref.get(last);
      if (asked.method === "GET" && seen > 0) {
        address.searchParams.set("lastMessageId", String(seen));
      }
      return yield* service.send(
        what,
        HttpClientRequest.make(asked.method)(address).pipe(
          HttpClientRequest.bearerToken(messageQueueAccessToken),
          HttpClientRequest.setHeaders({
            accept: `application/json; api-version=${API_VERSION}`,
            "x-scalesetmaxcapacity": String(asked.capacity),
          })
        ),
        asked.seconds
      );
    });
    const renewed = service
      .ask({
        method: "PATCH",
        path: `${sessions}/${opened.sessionId}`,
        what: "listening on",
      })
      .pipe(
        Effect.flatMap(read("listening on", Session)),
        Effect.flatMap((given) => Ref.set(session, given))
      );
    return once.pipe(
      Effect.catchIf(
        ({ status }) => status === 401,
        () => renewed.pipe(Effect.andThen(once))
      )
    );
  };

  const { statistics: atFirst = null } = opened;
  return {
    /** The jobs it had when it began to listen. */
    counts: atFirst === null ? { running: 0, waiting: 0 } : countsIn(atFirst),
    /** Whether anybody can see the repository, asked once without any login. */
    seenByAnybody: service
      .sendOnce(
        "whether it is public",
        HttpClientRequest.get(addressOf(api, `repos/${repository}`))
      )
      .pipe(
        Effect.as("yes" as const),
        // Swallowed on purpose: every failure is an answer here, a 404 the usual one.
        Effect.catch(({ status }) =>
          Effect.succeed(
            status === 404 ? ("no" as const) : ("unknown" as const)
          )
        )
      ),
    /**
     * The next news, or none after about fifty seconds. `capacity`: how many jobs may be given now.
     * `outdated` ends the wait early, once that is no longer true.
     */
    news: Effect.fnUntraced(function* news<R>(
      capacity: number,
      outdated: Effect.Effect<unknown, never, R>
    ) {
      const what = "waiting for jobs";
      // Only the wait is cut short: news that came is read and taken off to the end.
      const response = yield* Effect.raceFirst(
        onQueue(what, { capacity, method: "GET", seconds: POLL_SECONDS }).pipe(
          Effect.map((given) => Option.some(given))
        ),
        outdated.pipe(
          Effect.as(Option.none<HttpClientResponse.HttpClientResponse>())
        )
      );
      if (Option.isNone(response) || response.value.status === 202) {
        return Option.none<News>();
      }
      const message = yield* read(what, Message)(response.value);
      // One that does not read is left out: held on to, it would come again for ever.
      const events = Option.getOrElse(
        readEvents(message.body ?? ""),
        (): readonly unknown[] => []
      ).flatMap((event) => Option.toArray(readEvent(event)));
      const { statistics = null } = message;
      return Option.some<News>({
        counts: statistics === null ? undefined : countsIn(statistics),
        finished: events.filter(isFinished),
        taken: onQueue("taking note", {
          after: `/${message.messageId}`,
          capacity,
          method: "DELETE",
          seconds: 30,
        }).pipe(Effect.andThen(Ref.set(last, message.messageId))),
      });
    }),
    /** A registration for exactly one job, under a name of its own. */
    oneJob: (name: string) =>
      service
        .ask({
          body: { name, workFolder: "_work" },
          method: "POST",
          path: `${SETS}/${id}/generatejitconfig`,
          what: "a registration for one job",
        })
        .pipe(
          Effect.flatMap(read("a registration for one job", Jit)),
          Effect.map(({ encodedJITConfig, runner }) => ({
            jit: Redacted.make(encodedJITConfig),
            runner: runner.id,
          }))
        ),
    /** Takes a registration nothing used off GitHub's list. One that is gone already is fine. */
    remove: (runner: number) =>
      service
        .ask({
          method: "DELETE",
          path: `${AGENTS}/${runner}`,
          what: "removing a runner",
        })
        .pipe(
          Effect.asVoid,
          Effect.catchIf(
            (error) => error._tag === "ActionsFailed" && error.status === 404,
            () => Effect.void
          )
        ),
  };
});

export type Queue = Effect.Success<ReturnType<typeof openQueue>>;
