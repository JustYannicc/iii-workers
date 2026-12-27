// The destination for new keys, existing record counts and vault access are independent.
// A change of backend does not move any records.
import { Config, Effect, Option, Schema } from "effect";
import { call, EvlogLogger, implement } from "iii-effect";
import { status as onePasswordStatus } from "onepassword/contracts";
import type { StatusReason } from "onepassword/contracts";

import { configurationGet, configurationList, secretsList } from "./callees.ts";
import { keeperSettingsChanged, keeperStatus } from "./contracts.ts";
import { TokenStore } from "./token-store.ts";
import { VAULT_APP } from "./vault-app.ts";

type Answer = typeof keeperStatus.output.Type;

/** The worker that keeps keys in 1Password. */
const ONEPASSWORD = VAULT_APP.worker;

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
  connect_server_address_invalid: "needs_attention",
  connect_server_unreachable: "cant_check",
  not_understood: "cant_check",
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

// Compose prefixes even its default namespace. Older installations can name the
// entry explicitly. A standalone worker uses the bare name.
export const secretsEntries = Config.String("III_NAMESPACE").pipe(
  Config.withDefault(""),
  Effect.map((named) => {
    const namespace = named.trim();
    if (namespace === "") {
      return ["secrets"];
    }
    return namespace === "default"
      ? ["default-secrets", "secrets"]
      : [`${namespace}-secrets`];
  }),
  Effect.orElseSucceed(() => ["secrets"])
);

const vaultForm = Schema.is(
  Schema.Struct({ ui_form: Schema.Literal(ONEPASSWORD) })
);

const configurationsRead = call(
  configurationList,
  {},
  { timeout: READ_WITHIN }
);

const vaultFormId = ({
  configurations,
}: typeof configurationList.output.Type) => {
  const forms = configurations.filter((entry) => vaultForm(entry.metadata));
  const form = forms.length === 1 ? forms[0]?.id : undefined;
  return form === undefined || form.trim() === "" ? undefined : form;
};

// An older declaration may omit the Settings link.
export const vaultSettings = configurationsRead.pipe(
  Effect.map(vaultFormId),
  Effect.map((id) =>
    id === undefined
      ? {}
      : { settings: { configuration_id: id, field: "vault" } }
  ),
  Effect.orElseSucceed(() => ({}))
);

const entries = Effect.gen(function* findEntries() {
  const ids = yield* secretsEntries;
  const listed = yield* configurationsRead;
  const id = ids.find((candidate) =>
    listed.configurations.some((entry) => entry.id === candidate)
  );
  return { id, form: vaultFormId(listed) };
});

const keeperWorker = (id: string | undefined) =>
  Effect.gen(function* backendWorker() {
    if (id === undefined) {
      return Option.none<string>();
    }
    const { value } = yield* call(
      configurationGet,
      { id, raw: true },
      { timeout: READ_WITHIN }
    );
    const { backend } =
      yield* Schema.decodeUnknownEffect(SecretsSettings)(value);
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
      const inVault = secrets.filter(
        (secret) => secret.backend === ONEPASSWORD
      ).length;
      const local =
        worker !== ONEPASSWORD && inVault > 0
          ? { kept_on_server: onServer, kept_in_onepassword: inVault }
          : { kept_on_server: onServer };
      return worker === undefined
        ? local
        : {
            ...local,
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
    const found = yield* entries.pipe(Effect.option);
    const form = Option.getOrUndefined(found)?.form;
    const destination =
      form === undefined ? {} : { vault_configuration_id: form };
    const read = yield* Option.match(found, {
      onNone: () => Effect.succeed(Option.none<Option.Option<string>>()),
      onSome: ({ id }) => keeperWorker(id).pipe(Effect.option),
    });
    if (Option.isNone(read)) {
      yield* Effect.logWarning("the secrets settings were not read");
    }
    const worker = Option.getOrUndefined(Option.flatten(read));
    const [counts, said] = yield* Effect.all(
      [counted(worker), onePasswordAvailability(fresh)],
      { concurrency: 2 }
    );
    if (worker === ONEPASSWORD) {
      return {
        ...destination,
        ...counts,
        ...said,
        keeper: "onepassword",
      } as const;
    }
    // 1Password can work even when another backend takes new keys.
    // No answer alone is not evidence that 1Password is installed.
    const vault =
      said.state === "working" ||
      said.reason !== undefined ||
      "kept_in_onepassword" in counts ||
      form !== undefined ||
      fresh
        ? { vault: said }
        : {};
    const configured = worker === undefined ? "server" : "other";
    const keeper = Option.isNone(read) ? "unknown" : configured;
    return {
      ...destination,
      ...counts,
      ...vault,
      keeper,
      state:
        keeper === "server" && "kept_on_server" in counts
          ? "working"
          : "cant_check",
    } as const;
  });

/** What the secrets worker keeps new values in, or unknown when its settings could not be read. */
export const keeperOfNew = Effect.gen(function* keeperName() {
  const { id } = yield* entries;
  const worker = Option.getOrUndefined(yield* keeperWorker(id));
  if (worker === ONEPASSWORD) {
    return "onepassword" as const;
  }
  return worker === undefined ? ("server" as const) : ("other" as const);
}).pipe(Effect.orElseSucceed(() => "unknown" as const));

export const keeperStatusLive = implement(keeperStatus, (input) =>
  Effect.gen(function* keeperStatusHandler() {
    const log = yield* EvlogLogger;
    const answer: Answer = yield* keeperAnswer(input.fresh === true);
    if (
      input.fresh === true &&
      answer.keeper === "onepassword" &&
      answer.state === "working"
    ) {
      yield* (yield* TokenStore).answered;
    }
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
