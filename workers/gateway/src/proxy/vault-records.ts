// secrets 0.2.6. Configuring a backend changes only new records. Inspect
// each existing record independently, without keeping hints or fingerprints.
import { Effect, Redacted, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";
import { payloadsOffTraces } from "iii-effect/private";

export class VaultRefused extends Schema.TaggedError<VaultRefused>()(
  "VaultRefused",
  {}
) {}
export const denied = () => new VaultRefused();

export const isEnvelope = (text: string) =>
  text.length >= 40 && text.length <= 65_536 && /^[A-Za-z0-9_-]+$/u.test(text);

const record = defineFunction({
  id: "secrets::get",
  description: "Check the vault record's storage worker and allowed readers.",
  input: Schema.Struct({ name: Schema.String, store: Schema.Literal("vault") }),
  output: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      ref: Schema.String,
      store: Schema.String,
      backend: Schema.optionalKey(Schema.String),
      consumers: Schema.Array(Schema.String),
    })
  ),
});

const status = defineFunction({
  id: "secrets::status",
  description: "Check that the master key matches the vault.",
  input: Schema.Struct({}),
  output: Schema.Struct({ key: Schema.Struct({ ok: Schema.Boolean }) }),
});

export interface VaultPolicy {
  readonly consumer?: "pools" | "gateway";
  readonly expectedBackend: string;
  readonly accounts: readonly string[];
  readonly serviceAccounts?: readonly string[];
  readonly inactiveAccounts?: readonly string[];
}

const slot = /^[a-z][a-z0-9-]{0,47}$/u;
export const validPolicy = (options: VaultPolicy) => {
  const {
    accounts,
    serviceAccounts = [],
    inactiveAccounts = [],
    expectedBackend,
    consumer = "gateway",
  } = options;
  const services = [...serviceAccounts, ...inactiveAccounts];
  return (
    (consumer === "gateway" || consumer === "pools") &&
    Schema.is(Schema.String)(expectedBackend) &&
    slot.test(expectedBackend) &&
    accounts.length > 0 &&
    accounts.every((name) => slot.test(name)) &&
    new Set(accounts).size === accounts.length &&
    new Set(services).size === services.length &&
    services.every((name) => accounts.includes(name))
  );
};

const matches = (name: string, policy: VaultPolicy) =>
  Effect.gen(function* checkRecord() {
    // validPolicy has already refused any other consumer.
    const consumer = policy.consumer ?? "gateway";
    const meta = yield* call(record, { name, store: "vault" });
    if (
      !meta ||
      meta.name !== name ||
      meta.ref !== `secret://${name}` ||
      meta.store !== "vault" ||
      meta.backend !== policy.expectedBackend ||
      meta.consumers.length !== 1 ||
      meta.consumers[0] !== consumer
    ) {
      return yield* Effect.fail(denied());
    }
  });

export const verifySlot = (policy: VaultPolicy, account: string) =>
  Effect.gen(function* verifyVaultSlot() {
    if (
      !payloadsOffTraces() ||
      !validPolicy(policy) ||
      !policy.accounts.includes(account)
    ) {
      return yield* Effect.fail(denied());
    }
    const { key } = yield* call(status, {});
    if (!key.ok) {
      return yield* Effect.fail(denied());
    }
    yield* matches(`pool.${account}`, policy);
    if (policy.serviceAccounts?.includes(account) === true) {
      yield* matches(`pool-key.${account}`, policy);
    }
  }).pipe(Effect.mapError(denied), Effect.withTracerEnabled(false));

export const readRecord = (
  policy: VaultPolicy,
  account: string,
  service = false
) =>
  Effect.gen(function* readGrantedRecord() {
    if (service && policy.serviceAccounts?.includes(account) !== true) {
      return yield* Effect.fail(denied());
    }
    yield* verifySlot(policy, account);
    const value = yield* resolveSecret(
      `secret://${service ? "pool-key" : "pool"}.${account}`
    );
    yield* verifySlot(policy, account);
    // The adapter labels a redacted value with its reference, which here
    // includes the private slot name. Drop the label before returning it.
    return Redacted.make(Redacted.value(value));
  }).pipe(Effect.mapError(denied), Effect.withTracerEnabled(false));
