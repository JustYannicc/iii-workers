// connect::keeper::status: where iii's secrets worker keeps new keys, for the first row of the
// Connections page. Its settings entry (`secrets`, or `<namespace>-secrets` under a Compose
// namespace) names the keeper in `backend`: absent or `provider: file` is its own store on the
// server, `provider: worker` another worker, 1Password when that is onepassword. 1Password says
// whether it works through onepassword::status, and secrets::list says, per record, which worker
// keeps it (`backend`), which is only counted here: no secret's name and no value is answered.
import { Config, Effect, Option, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { status as onePasswordStatus } from "onepassword/contracts";
import type { StatusReason } from "onepassword/contracts";

import { configurationGet, configurationList, secretsList } from "./callees.ts";
import { keeperSettingsChanged, keeperStatus } from "./contracts.ts";

type Answer = typeof keeperStatus.output.Type;

/** The worker that keeps keys in 1Password. */
const ONEPASSWORD = "onepassword";

/** The engine's namespace for a worker that names none, whose secrets entry is plain `secrets`. */
const DEFAULT_NAMESPACE = "default";

/** How long a read of the engine's settings or the secrets list may take. */
const READ_WITHIN = "10 seconds";

/** How long 1Password may take to answer: a fresh look is one request to 1Password. */
const ASK_WITHIN = "10 seconds";

/**
 * What each of onepassword::status's reasons means for the row. A reason it adds fails the type
 * check here, and one connect's contract lacks fails it where the reason is answered.
 */
const STATE_OF = {
  auth_failed: "needs_attention",
  ok: "working",
  permission_denied: "needs_attention",
  rate_limited: "cant_check",
  token_file_exposed: "needs_attention",
  token_missing: "needs_attention",
  unreachable: "cant_check",
  vault_ambiguous: "needs_attention",
  vault_not_found: "needs_attention",
  vault_not_set: "needs_attention",
} as const satisfies Readonly<
  Record<typeof StatusReason.Type, Answer["state"]>
>;

/** The part of the secrets worker's settings read here: `backend`, as its src/config.rs takes it. */
const SecretsSettings = Schema.Struct({
  backend: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        provider: Schema.optionalKey(Schema.String),
        worker: Schema.optionalKey(Schema.String),
      })
    )
  ),
});

/** The secrets worker's settings entry in connect's namespace. */
export const secretsEntry = Config.String("III_NAMESPACE").pipe(
  Config.withDefault(""),
  Effect.map((named) => {
    const namespace = named.trim();
    return namespace === "" || namespace === DEFAULT_NAMESPACE
      ? "secrets"
      : `${namespace}-secrets`;
  }),
  Effect.orElseSucceed(() => "secrets")
);

/**
 * The worker the secrets worker hands new values to, or none when it keeps them itself: no entry
 * (its defaults), no `backend`, or `provider: file`. Fails when the settings cannot be read.
 */
const keeperWorker = Effect.gen(function* backendWorker() {
  const id = yield* secretsEntry;
  const { configurations } = yield* call(
    configurationList,
    {},
    { timeout: READ_WITHIN }
  );
  if (!configurations.some((entry) => entry.id === id)) {
    return Option.none<string>();
  }
  const { value } = yield* call(
    configurationGet,
    { id, raw: true },
    { timeout: READ_WITHIN }
  );
  const { backend } = yield* Schema.decodeUnknownEffect(SecretsSettings)(value);
  const worker = backend?.provider === "worker" ? backend.worker?.trim() : "";
  return worker === undefined || worker === ""
    ? Option.none<string>()
    : Option.some(worker);
});

/**
 * How many keys the server's own store keeps (vault records no worker holds; an `env` record is a
 * variable of the server's, which no keeper takes), and how many `worker` keeps when there is one.
 * Nothing when the list cannot be read.
 */
const counted = (worker: string | undefined) =>
  call(secretsList, {}, { timeout: READ_WITHIN }).pipe(
    Effect.map(({ secrets }) => {
      const onServer = secrets.filter(
        (secret) => secret.backend === undefined && secret.store !== "env"
      ).length;
      return worker === undefined
        ? { kept_on_server: onServer }
        : {
            kept_on_server: onServer,
            kept_there: secrets.filter((secret) => secret.backend === worker)
              .length,
          };
    }),
    Effect.tapError((failure) =>
      Effect.logWarning(`the secrets list was not read: ${failure.code}`)
    ),
    Effect.orElseSucceed(() => ({}))
  );

/** What 1Password says now, or none when it does not answer (not running, too slow). */
const askOnePassword = (fresh: boolean) =>
  call(onePasswordStatus, fresh ? { fresh: true } : {}, {
    timeout: ASK_WITHIN,
  }).pipe(
    Effect.tapError((failure) =>
      Effect.logInfo(`1Password did not answer: ${failure.code}`)
    ),
    Effect.option
  );

/** The answer for a keeper that is 1Password, from what it said. */
const onePasswordAnswer = (
  said: Option.Option<typeof onePasswordStatus.output.Type>
): Pick<Answer, "reason"> & {
  readonly state: (typeof STATE_OF)[keyof typeof STATE_OF];
} => {
  if (Option.isNone(said)) {
    return { state: "cant_check" };
  }
  const { reason, reachable, token, vault } = said.value;
  if (reason === "ok" && !(reachable && token && vault)) {
    return { state: "cant_check" };
  }
  return reason === "ok"
    ? { state: STATE_OF[reason] }
    : { reason, state: STATE_OF[reason] };
};

/** Availability alone, without reading settings, accounts or secret records. */
export const onePasswordAvailability = (fresh: boolean) =>
  askOnePassword(fresh).pipe(Effect.map(onePasswordAnswer));

/** Where new keys are kept and whether that works. */
const keeperAnswer = (fresh: boolean) =>
  Effect.gen(function* whereKept() {
    const read = yield* keeperWorker.pipe(
      Effect.tapError(() =>
        Effect.logWarning("the secrets settings were not read")
      ),
      Effect.option
    );
    if (Option.isNone(read)) {
      const counts = yield* counted(undefined);
      return { ...counts, keeper: "unknown", state: "cant_check" } as const;
    }
    const worker = Option.getOrUndefined(read.value);
    if (worker === undefined) {
      // The server keeps new keys; 1Password answering means it is set up but not used.
      const [counts, said] = yield* Effect.all(
        [counted(undefined), onePasswordAvailability(fresh)],
        { concurrency: 2 }
      );
      if (!("kept_on_server" in counts)) {
        return { keeper: "server", state: "cant_check" } as const;
      }
      const answers = said.state === "working";
      return {
        ...counts,
        keeper: "server",
        state: answers ? "not_in_use" : "working",
      } as const;
    }
    if (worker !== ONEPASSWORD) {
      const counts = yield* counted(worker);
      return { ...counts, keeper: "other", state: "cant_check" } as const;
    }
    const [counts, said] = yield* Effect.all(
      [counted(worker), onePasswordAvailability(fresh)],
      { concurrency: 2 }
    );
    return {
      ...counts,
      ...said,
      keeper: "onepassword",
    } as const;
  });

export const keeperStatusLive = implement(keeperStatus, (input) =>
  Effect.gen(function* keeperStatusHandler() {
    const log = yield* EvlogLogger;
    const answer: Answer = yield* keeperAnswer(input.fresh === true);
    log.set({ connect: { keeper: answer.keeper, keeper_state: answer.state } });
    if (answer.reason !== undefined) {
      log.set({ connect: { keeper_reason: answer.reason } });
    }
    return answer;
  })
);

export const keeperSettingsChangedLive = implement(keeperSettingsChanged, () =>
  Effect.succeed({})
);
