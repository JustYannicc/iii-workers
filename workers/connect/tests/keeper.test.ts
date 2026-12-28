// Where new keys are kept, as the Connections page reads it (connect::keeper::status):
// the secrets worker's settings name the keeper, 1Password says whether it works, and the secrets
// list is counted by who keeps each record. Every answer and wide event holds counts only.
//
// The stand-ins are shaped from the real answers: the secrets worker's settings entry as its
// README's Configuration section writes it (`backend: {provider, worker, timeout_ms}`), read with
// `raw: true` as `{ id, value }`; its list records as SecretMeta in iii-hq/workers
// secrets/src/api.rs serializes them (`backend` only for a value a worker keeps, `store` vault or
// env, as tests/fixtures/secrets-get-answers.json shows them); and onepassword::status's answer as
// its own contract (workers/onepassword/src/contracts.ts) and tests give it.
import assert from "node:assert/strict";

import { ConfigProvider, Effect, Exit, Layer } from "effect";
import type { WideEvent } from "evlog";
import { call, CallFailed, implement, serve, testLayer } from "iii-effect";
import { status as onePasswordStatus } from "onepassword/contracts";
import type { StatusReason } from "onepassword/contracts";
import { test } from "vitest";

import {
  configurationGet,
  configurationList,
  secretsList,
} from "../src/callees.ts";
import { keeperStatus } from "../src/contracts.ts";
import { keeperStatusLive } from "../src/keeper.ts";
import { engineTokenStore } from "../src/token-store.ts";

type Reason = typeof StatusReason.Type;

/** The `backend` of the secrets worker's settings, as its README writes it. */
interface Backend {
  readonly provider: string;
  readonly worker?: string;
  readonly timeout_ms?: number;
}

/** The secrets worker's settings without a backend, as its README writes them. */
const SETTINGS = {
  data_dir: "data/secrets",
  env_file: ".env",
  key_file: null,
};

/** Those settings with a backend. */
const settingsWith = (backend: Backend | null) => ({ ...SETTINGS, backend });

/** A settings entry's stored value: the secrets worker's settings, or something that is not. */
type Entry = typeof SETTINGS | ReturnType<typeof settingsWith> | string;

const ONEPASSWORD_BACKEND: Backend = {
  provider: "worker",
  timeout_ms: 8000,
  worker: "onepassword",
};

/** A record of secrets::list, every field SecretMeta has; values made up, never a real key. */
const record = (name: string, store: "env" | "vault" = "vault") => ({
  consumers: ["connect"],
  created_at: "2026-12-20T08:09:33.998Z",
  fingerprint: "38a08c9994a4733b",
  hint: "made\u20260001",
  name,
  ref: `${store === "env" ? "env" : "secret"}://${name}`,
  store,
  updated_at: "2026-12-20T08:09:33.998Z",
});

/** A record whose value a worker keeps, which SecretMeta names in `backend`. */
const keptBy = (name: string, backend: string) => ({
  ...record(name),
  backend,
});

const RECORDS = [
  record("CANARY_KEPT_ON_SERVER_ONE"),
  record("CANARY_KEPT_ON_SERVER_TWO"),
  keptBy("CANARY_IN_ONEPASSWORD", "onepassword"),
  record("CANARY_ENV_VARIABLE", "env"),
  keptBy("CANARY_ELSEWHERE", "vault-keeper"),
];

interface Engine {
  /** The settings entries by id, or a failure of configuration::list. */
  readonly entries?: Readonly<Record<string, Entry>> | "fails";
  /** What onepassword::status answers; not running when absent. */
  readonly forms?: readonly string[];
  readonly onePassword?: Reason | "fails";
  readonly records?:
    | readonly (ReturnType<typeof record> & { readonly backend?: string })[]
    | "fails";
  readonly env?: Readonly<Record<string, string>>;
}

const failed = (functionId: string) =>
  new CallFailed({
    code: "invocation_failed",
    functionId,
    message: "made-up failure CANARY_FAILURE_TEXT",
  });

/** The stand-in answers' failures, as the engine reports a call that failed. */
const failing = (engine: Engine, functionId: string) =>
  (functionId === "configuration::list" && engine.entries === "fails") ||
  (functionId === "secrets::list" && engine.records === "fails") ||
  (functionId === "onepassword::status" && engine.onePassword === "fails");

/** onepassword::status's answer for a reason, as its contract gives it. */
const onePasswordSays = (reason: Reason) => ({
  reachable: reason === "ok",
  reason,
  token: reason !== "token_missing" && reason !== "token_file_exposed",
  vault: reason !== "vault_not_set",
});

/** connect::keeper::status on a test engine, with what it asked 1Password and its wide events. */
const keeperOn = async (engine: Engine, input: { fresh?: boolean } = {}) => {
  const asked: unknown[] = [];
  const events: WideEvent[] = [];
  const entries = engine.entries === "fails" ? {} : (engine.entries ?? {});
  const records = engine.records === "fails" ? [] : (engine.records ?? RECORDS);
  const { onePassword } = engine;
  const said = onePasswordSays(
    onePassword === undefined || onePassword === "fails" ? "ok" : onePassword
  );
  const standIns = Layer.mergeAll(
    serve(
      implement(configurationList, () =>
        Effect.succeed({
          configurations: [
            ...Object.keys(entries).map((id) => ({ id })),
            ...(engine.forms ?? []).map((id) => ({
              id,
              metadata: { ui_form: "onepassword" },
            })),
          ],
        })
      )
    ),
    serve(
      implement(configurationGet, ({ id }) =>
        Effect.succeed({ id, value: entries[id] })
      )
    ),
    serve(implement(secretsList, () => Effect.succeed({ secrets: records })))
  );
  // 1Password not running: its function is not registered, as on an engine without it.
  const onePasswordLayer =
    onePassword === undefined
      ? Layer.empty
      : serve(
          implement(onePasswordStatus, (given) => {
            asked.push(given);
            return Effect.succeed(said);
          })
        );
  const worker = Layer.mergeAll(
    serve(keeperStatusLive).pipe(Layer.provide(engineTokenStore)),
    standIns,
    onePasswordLayer
  ).pipe(
    Layer.provide(
      ConfigProvider.layer(ConfigProvider.fromEnv({ env: engine.env ?? {} }))
    ),
    Layer.provideMerge(
      testLayer({
        caller: { worker: "connect" },
        intercept: ({ functionId }, proceed) =>
          failing(engine, functionId)
            ? Effect.fail(failed(functionId))
            : proceed,
        name: "connect",
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const exit = await Effect.runPromiseExit(
    call(keeperStatus, input).pipe(Effect.provide(worker))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  return { answer: exit.value, asked, events };
};

const ONEPASSWORD_ENTRY = { secrets: settingsWith(ONEPASSWORD_BACKEND) };

test("1Password keeping keys and answering ok is working, with the keys kept there and those left on the server counted", async () => {
  const { answer, asked } = await keeperOn({
    entries: ONEPASSWORD_ENTRY,
    onePassword: "ok",
  });
  assert.deepEqual(answer, {
    keeper: "onepassword",
    // The two vault records no worker keeps; the env variable is the server's, not a key to move.
    kept_on_server: 2,
    kept_there: 1,
    state: "working",
  });
  assert.deepEqual(asked, [{}], "asked once, from what it kept");
});

const NEEDS_ATTENTION: readonly Reason[] = [
  "connect_server_address_invalid",
  "token_missing",
  "token_file_exposed",
  "vault_not_set",
  "auth_failed",
  "vault_not_found",
  "vault_ambiguous",
  "permission_denied",
];

test.each(NEEDS_ATTENTION)(
  "1Password answering %s needs attention, with that reason",
  async (reason) => {
    const { answer } = await keeperOn({
      entries: ONEPASSWORD_ENTRY,
      onePassword: reason,
    });
    assert.deepEqual(answer, {
      keeper: "onepassword",
      kept_on_server: 2,
      kept_there: 1,
      reason,
      state: "needs_attention",
    });
  }
);

test.each([
  "rate_limited",
  "unreachable",
  "not_understood",
  "connect_server_unreachable",
] as const)(
  "1Password answering %s can't be checked, with that reason",
  async (reason) => {
    const { answer } = await keeperOn({
      entries: ONEPASSWORD_ENTRY,
      onePassword: reason,
    });
    assert.equal(answer.state, "cant_check");
    assert.equal(answer.reason, reason);
  }
);

test("1Password named as the keeper but not running, or failing, can't be checked, with no reason", async () => {
  const runs = await Promise.all([
    keeperOn({ entries: ONEPASSWORD_ENTRY }),
    keeperOn({ entries: ONEPASSWORD_ENTRY, onePassword: "fails" }),
  ]);
  for (const { answer } of runs) {
    assert.deepEqual(answer, {
      keeper: "onepassword",
      kept_on_server: 2,
      kept_there: 1,
      state: "cant_check",
    });
  }
});

test("Check now asks 1Password with fresh, and a plain read does not", async () => {
  const fresh = await keeperOn(
    { entries: ONEPASSWORD_ENTRY, onePassword: "ok" },
    { fresh: true }
  );
  assert.deepEqual(fresh.asked, [{ fresh: true }]);
  const plain = await keeperOn(
    { entries: ONEPASSWORD_ENTRY, onePassword: "ok" },
    { fresh: false }
  );
  assert.deepEqual(plain.asked, [{}]);
});

test("the server's own store keeps keys when the secrets worker has no entry, no backend or the file backend", async () => {
  const runs = await Promise.all(
    [
      {},
      { secrets: SETTINGS },
      { secrets: settingsWith({ provider: "file" }) },
      { secrets: settingsWith(null) },
    ].map(async (entries) => await keeperOn({ entries }))
  );
  for (const { answer } of runs) {
    assert.deepEqual(answer, {
      keeper: "server",
      kept_in_onepassword: 1,
      vault: { state: "cant_check" },
      kept_on_server: 2,
      state: "working",
    });
  }
});

test("vault access and existing records are independent of where new keys go", async () => {
  const entries = { secrets: SETTINGS };
  const answering = await keeperOn({ entries, onePassword: "ok" });
  assert.equal(answering.answer.keeper, "server");
  assert.equal(answering.answer.state, "working");
  assert.equal(answering.answer.kept_in_onepassword, 1);
  assert.deepEqual(answering.answer.vault, { state: "working" });
  const others = await Promise.all([
    keeperOn({ entries, onePassword: "auth_failed" }),
    keeperOn({ entries, onePassword: "fails" }),
  ]);
  assert.deepEqual(
    others.map(({ answer }) => answer.vault),
    [
      { state: "needs_attention", reason: "auth_failed" },
      { state: "cant_check" },
    ]
  );
  for (const { answer } of others) {
    assert.equal(answer.state, "working");
    assert.equal(answer.reason, undefined);
  }
});

test("under a Compose namespace the secrets worker's entry is <namespace>-secrets", async () => {
  const entries = {
    secrets: SETTINGS,
    "staging-secrets": settingsWith(ONEPASSWORD_BACKEND),
  };
  const staging = await keeperOn({
    entries,
    env: { III_NAMESPACE: "staging" },
    onePassword: "ok",
  });
  assert.equal(staging.answer.keeper, "onepassword");
  const plain = await Promise.all(
    [{}, { III_NAMESPACE: "default" }, { III_NAMESPACE: " " }].map(
      async (env) => await keeperOn({ entries, env, onePassword: "ok" })
    )
  );
  assert.deepEqual(
    plain.map(({ answer }) => answer.keeper),
    ["server", "server", "server"]
  );
  // A namespace without an entry of its own uses the secrets worker's defaults: its own store.
  const bare = await keeperOn({
    entries: { secrets: settingsWith(ONEPASSWORD_BACKEND) },
    env: { III_NAMESPACE: "staging" },
  });
  assert.equal(bare.answer.keeper, "server");
});

test("another worker keeping keys can't be checked here, and its keys are counted", async () => {
  const { answer, asked } = await keeperOn({
    entries: {
      secrets: settingsWith({ provider: "worker", worker: "vault-keeper" }),
    },
    onePassword: "ok",
  });
  assert.deepEqual(answer, {
    keeper: "other",
    kept_in_onepassword: 1,
    vault: { state: "working" },
    kept_on_server: 2,
    kept_there: 1,
    state: "cant_check",
  });
  assert.deepEqual(asked, [{}]);
});

test("settings that cannot be read say the keeper is unknown; a list that cannot be read leaves the counts out", async () => {
  const unread = await keeperOn({ entries: "fails", onePassword: "ok" });
  assert.deepEqual(unread.answer, {
    keeper: "unknown",
    kept_in_onepassword: 1,
    vault: { state: "working" },
    kept_on_server: 2,
    state: "cant_check",
  });
  const garbled = await keeperOn({ entries: { secrets: "not settings" } });
  assert.equal(garbled.answer.keeper, "unknown");
  const unlisted = await keeperOn({
    entries: ONEPASSWORD_ENTRY,
    onePassword: "ok",
    records: "fails",
  });
  assert.deepEqual(unlisted.answer, {
    keeper: "onepassword",
    state: "working",
  });
});

test("no answer or wide event holds a secret's name, a hint, a fingerprint or a failure's words", async () => {
  const runs = await Promise.all([
    keeperOn({ entries: ONEPASSWORD_ENTRY, onePassword: "ok" }),
    keeperOn({ entries: ONEPASSWORD_ENTRY, onePassword: "auth_failed" }),
    keeperOn({ entries: ONEPASSWORD_ENTRY, onePassword: "fails" }),
    keeperOn({ entries: "fails" }),
    keeperOn({ entries: ONEPASSWORD_ENTRY, records: "fails" }),
  ]);
  const seen = JSON.stringify(
    runs.map(({ answer, events }) => [answer, events])
  );
  assert.doesNotMatch(seen, /CANARY_/u);
  assert.doesNotMatch(seen, /38a08c9994a4733b/u);
  assert.doesNotMatch(seen, /made\u2026/u);
  assert.match(seen, /"keeper_state":"working"/u, "the events were read");
});

test("the server's own store must answer before the page can say it works", async () => {
  const responses = await Promise.all(
    (["fails", "ok", "token_missing"] as const).map(
      async (onePassword) =>
        await keeperOn({ entries: {}, onePassword, records: "fails" })
    )
  );
  for (const { answer } of responses) {
    assert.equal(answer.keeper, "server");
    assert.equal(answer.state, "cant_check");
  }
});

test("Compose names its default entry default-secrets even beside a stale standalone entry", async () => {
  const { answer, asked } = await keeperOn(
    {
      entries: {
        secrets: SETTINGS,
        "default-secrets": settingsWith(ONEPASSWORD_BACKEND),
      },
      env: { III_NAMESPACE: "default" },
      onePassword: "ok",
      records: Array.from({ length: 27 }, (_, i) =>
        keptBy(`CANARY_${i}`, "onepassword")
      ),
    },
    { fresh: true }
  );
  assert.deepEqual(answer, {
    keeper: "onepassword",
    kept_on_server: 0,
    kept_there: 27,
    state: "working",
  });
  assert.deepEqual(asked, [{ fresh: true }]);
});

test.each([
  { forms: [] },
  { forms: ["custom"] },
  { forms: ["first", "second"] },
])(
  "a missing declaration can use a unique vault form, never a guess (%j)",
  async ({ forms }) => {
    const { answer } = await keeperOn({
      forms,
      onePassword: "token_missing",
      records: [],
    });
    assert.equal(
      answer.vault_configuration_id,
      forms.length === 1 ? "custom" : undefined
    );
    assert.deepEqual(answer.vault, {
      state: "needs_attention",
      reason: "token_missing",
    });
  }
);
test("a local store alone is not a vault installation", async () => {
  const absent = await keeperOn({ records: [] });
  assert.equal(absent.answer.vault, undefined);
});
