import { Schema } from "effect";
import { UnmeasuredProvider } from "health-contract/view";

import type { State } from "../routing/store.ts";
import type { TeamConfig } from "./config.ts";
import type { ExpectedQuotaSlot } from "./quota-sampling.ts";

const positive = Schema.Int.check(Schema.isGreaterThan(0));
const slug = Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,47}$/u));
const Provider = Schema.Literals(["codex", "claude", "gemini-api"]);
const PinnedProvider = Schema.Union([Provider, UnmeasuredProvider]);
const Model = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u)
);
const slot = {
  account: slug,
  provider: Provider,
  service: Schema.Boolean,
  inactive: Schema.Boolean,
};
const scope = {
  pool: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]{1,128}$/u)),
  generation: positive,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
};
const Host = Schema.Struct({
  ...scope,
  exclusions: Schema.Array(
    Schema.Struct({ provider: PinnedProvider, model: Model })
  ),
  now: positive,
  maxAgeMs: positive,
  slots: Schema.NonEmptyArray(
    Schema.Struct({ ...slot, provider: PinnedProvider })
  ),
});
const ClaudeWindow = Schema.Literals([
  "five_hour",
  "seven_day",
  "seven_day_opus",
  "seven_day_sonnet",
  "seven_day_oauth_apps",
  "seven_day_cowork",
  "seven_day_fable",
]);
const Account = Schema.Struct({
  ...slot,
  bucket: slug,
  shared: Schema.Boolean,
  models: Schema.NonEmptyArray(
    Schema.Struct({ model: Model, restricted: Schema.Boolean })
  ),
  // Exact independent set, including optional windows. Never guess the
  // set from a balance, even if the all-model week is present.
  claudeWindows: Schema.optionalKey(
    Schema.NonEmptyArray(ClaudeWindow).check(Schema.isUnique())
  ),
  // Absent means exactly the usual pair.
  codexWindows: Schema.optionalKey(
    Schema.NonEmptyArray(Schema.Literals(["primary", "secondary"])).check(
      Schema.isUnique()
    )
  ),
});
const OperatorAccount = Schema.Union([
  Account,
  Schema.Struct({
    account: slug,
    provider: UnmeasuredProvider,
    service: Schema.Literal(false),
    inactive: Schema.Literal(false),
    unsupported: Schema.Literal(true),
    models: Account.fields.models,
  }),
]);
const Evidence = Schema.Struct({
  ...scope,
  observedAt: positive,
  validUntil: positive,
  accounts: Schema.NonEmptyArray(Account),
});
const decode = Schema.decodeUnknownOption(
  Schema.Struct({ host: Host, evidence: Evidence }),
  {
    onExcessProperty: "error",
  }
);

export const windows = (entry: typeof Account.Type) => {
  const { bucket, account, service, inactive, claudeWindows, codexWindows } =
    entry;
  if (service !== (entry.provider === "gemini-api") || (inactive && !service)) {
    return;
  }
  if (codexWindows !== undefined && entry.provider !== "codex") {
    return;
  }
  if (entry.provider === "claude") {
    if (claudeWindows === undefined || !claudeWindows.includes("seven_day")) {
      return;
    }
    return claudeWindows.toSorted().map((name) => `${bucket}-${name}`);
  }
  if (claudeWindows !== undefined) {
    return;
  }
  if (!service) {
    const names = codexWindows ?? ["primary", "secondary"];
    return names.includes("secondary")
      ? names.toSorted().map((name) => `${bucket}-${name}`)
      : undefined;
  }
  if (
    !entry.shared ||
    entry.models.length !== 1 ||
    entry.models[0].model !== "gemini-3.6-flash"
  ) {
    return;
  }
  return ["project", `account:${account}`].flatMap((prefix) =>
    ["rpm", "tpm", "rpd", "usd"].map((name) => `${prefix}:${name}`)
  );
};

const target = (entry: { provider: string; model: string }) =>
  `${entry.provider}:${entry.model}`;

// Each policy transition adds or removes exactly one provider/model pair.
const validExclusions = (
  excluded: ReadonlySet<string>,
  host: Pick<typeof Host.Type, "revision" | "exclusions">
) =>
  excluded.size === host.exclusions.length &&
  excluded.size <= host.revision &&
  (host.revision - excluded.size) % 2 === 0;

const method = (entry: typeof Account.Type) => {
  if (entry.inactive) {
    return "inactive";
  }
  return entry.service ? "service" : "loopback";
};

const matchesPin = (
  entry: typeof OperatorAccount.Type,
  expected: (typeof Host.Type.slots)[number] | undefined
) =>
  expected?.provider === entry.provider &&
  expected.inactive === entry.inactive &&
  expected.service === entry.service &&
  new Set(entry.models.map((m) => m.model)).size === entry.models.length;

const project = (
  host: Pick<typeof Host.Type, "revision" | "exclusions" | "slots">,
  evidence: { readonly accounts: readonly (typeof OperatorAccount.Type)[] }
): readonly ExpectedQuotaSlot[] | undefined => {
  const pending = new Map(host.slots.map((s) => [s.account, s]));
  const excluded = new Set(host.exclusions.map(target));
  if (pending.size !== host.slots.length || !validExclusions(excluded, host)) {
    return;
  }
  const known = new Set<string>();
  const groups = new Map<string, string>();
  const projects = new Set<string>();
  const result: ExpectedQuotaSlot[] = [];
  for (const entry of evidence.accounts) {
    const { provider, account, inactive, service } = entry;
    const expected = pending.get(account);
    const buckets = "unsupported" in entry ? [] : windows(entry);
    if (!buckets || !matchesPin(entry, expected)) {
      return;
    }
    pending.delete(account);
    const models: ExpectedQuotaSlot["models"] = entry.models.map(
      ({ model, restricted }) => {
        const id = target({ provider, model });
        known.add(id);
        return {
          model,
          billing: service ? "metered" : "quota",
          eligible: !inactive && !restricted && !excluded.has(id),
          buckets,
        };
      }
    );
    if ("unsupported" in entry) {
      result.push({ provider, account, method: "unsupported", models });
      continue;
    }
    const { bucket, shared } = entry;
    if (service) {
      projects.add(bucket);
    } else {
      const key = `${provider}:${bucket}`;
      const previous = groups.get(key);
      const membership = shared ? JSON.stringify(buckets) : "";
      if (previous !== undefined && (!shared || previous !== membership)) {
        return;
      }
      groups.set(key, membership);
    }
    result.push({
      provider,
      account,
      method: method(entry),
      binding: service
        ? { billing: "metered", quotaScope: bucket }
        : { billing: "quota", shared },
      models,
    });
  }
  if (
    pending.size ||
    projects.size > 1 ||
    [...excluded].some((id) => !known.has(id)) ||
    !result.some(
      (s) => s.method !== "unsupported" && s.models.some((m) => m.eligible)
    )
  ) {
    return;
  }
  return result;
};

type Current = Pick<TeamConfig, "pool" | "maxAgeMs" | "slots"> &
  Pick<State, "generation" | "revision" | "exclusions"> & {
    readonly now: number;
  };

// Accept only a complete projection of the pinned account declaration,
// independently verified window membership and the full exclusion policy.
// Supply the generation, revision and exclusions together from the checked
// store. Recheck the same evidence with current state and time inside the
// sampling transaction. This function performs no I/O.
export const expectedQuota = (
  current: Current,
  input: Schema.Json | undefined
): readonly ExpectedQuotaSlot[] | undefined => {
  const parsed = decode({ host: current, evidence: input });
  if (parsed._tag === "None") {
    return;
  }
  const { host, evidence } = parsed.value;
  if (
    host.pool !== evidence.pool ||
    host.generation !== evidence.generation ||
    host.revision !== evidence.revision ||
    evidence.observedAt > host.now ||
    host.now - evidence.observedAt > host.maxAgeMs ||
    host.now >= evidence.validUntil
  ) {
    return;
  }
  return project(host, evidence);
};

// The operator attests topology for a bounded period. The live store still
// supplies the generation and policy at both ends of each capture.
export const inventoryLifetime = 30 * 86_400_000;
export const operatorInventory = Schema.Struct({
  schema: Schema.Literal("pool-expected-inventory-v1"),
  pool: scope.pool,
  validFrom: positive,
  validUntil: positive,
  accounts: Schema.NonEmptyArray(OperatorAccount),
}).check(
  Schema.makeFilter(
    (v) =>
      v.validUntil > v.validFrom &&
      v.validUntil - v.validFrom <= inventoryLifetime
  )
);
export type OperatorInventory = typeof operatorInventory.Type;

const decodeOperator = Schema.decodeUnknownOption(
  Schema.Struct({ host: Host, evidence: operatorInventory }),
  { onExcessProperty: "error" }
);

export const expectedOperatorQuota = (
  current: Current,
  input: Schema.Json | undefined
): readonly ExpectedQuotaSlot[] | undefined => {
  const parsed = decodeOperator({ host: current, evidence: input });
  if (parsed._tag === "None") {
    return;
  }
  const { host, evidence } = parsed.value;
  if (
    host.pool !== evidence.pool ||
    host.now < evidence.validFrom ||
    host.now >= evidence.validUntil
  ) {
    return;
  }
  return project(host, evidence);
};

// A draft has no lease or routing policy. Check only the slot topology.
export const validDraft = (value: OperatorInventory) =>
  project({ slots: value.accounts, revision: 0, exclusions: [] }, value) !==
  undefined;
