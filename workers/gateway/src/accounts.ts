// The proxy's account list (`GET /v0/management/auth-files`) read into accounts. The raw schema
// is an allowlist. Email is for display only. Decoding drops file paths, account ids and API keys.
import { Clock, Context, Effect, Layer, Option, Schema } from "effect";

import type { Account } from "./contracts.ts";
import { present, readError, withoutEmails } from "./fields.ts";
import { fromUnix, readLimits, toUtc } from "./limits.ts";
import type { Connection } from "./management.ts";
import { scrubReason } from "./scrub.ts";
import type { Instance } from "./settings.ts";

const RawQuota = Schema.Struct({
  observed_at: Schema.optionalKey(Schema.String),
  signals: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
});

const AuthFile = Schema.Struct({
  auth_index: Schema.String,
  cooldowns: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          http_status: Schema.optionalKey(Schema.Finite),
          model_key: Schema.optionalKey(Schema.String),
          reason: Schema.String,
          remaining_seconds: Schema.Finite,
          retry_at: Schema.String,
          scope: Schema.String,
        })
      )
    )
  ),
  disabled: Schema.optionalKey(Schema.Boolean),
  email: Schema.optionalKey(Schema.NullOr(Schema.String)),
  failed: Schema.optionalKey(Schema.Finite),
  // The file name or id: only ever sent back to the proxy, to ask for this account's models.
  id: Schema.optionalKey(Schema.String),
  // Codex's sign-in claims, of which only the plan and the end of the subscription are read.
  id_token: Schema.optionalKey(
    Schema.Struct({
      chatgpt_subscription_active_until: Schema.optionalKey(Schema.Unknown),
      plan_type: Schema.optionalKey(Schema.String),
    })
  ),
  last_refresh: Schema.optionalKey(Schema.String),
  // The file name, which holds the email: sent back to the proxy to name the account in a write,
  // never returned or logged.
  name: Schema.optionalKey(Schema.String),
  model_quotas: Schema.optionalKey(Schema.Record(Schema.String, RawQuota)),
  next_retry_after: Schema.optionalKey(Schema.String),
  priority: Schema.optionalKey(Schema.Finite),
  provider: Schema.String,
  quota: Schema.optionalKey(RawQuota),
  rate_limit_tier: Schema.optionalKey(Schema.String),
  recent_requests: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        failed: Schema.Finite,
        success: Schema.Finite,
        time: Schema.String,
      })
    )
  ),
  status: Schema.optionalKey(Schema.String),
  status_message: Schema.optionalKey(Schema.String),
  success: Schema.optionalKey(Schema.Finite),
  unavailable: Schema.optionalKey(Schema.Boolean),
  weight: Schema.optionalKey(Schema.Finite),
});
export type RawEntry = typeof AuthFile.Type;
type AccountReading = typeof Account.Type;

const RawList = Schema.Struct({
  files: Schema.Array(AuthFile),
  observed_at: Schema.optionalKey(Schema.String),
});

/** Email addresses from the latest account read, held in this worker for balance display. */
export class AccountEmails extends Context.Service<
  AccountEmails,
  Map<string, ReadonlyMap<string, string>>
>()("gateway/AccountEmails") {
  static readonly layer = Layer.sync(AccountEmails, () => new Map());
}

export const directoryKey = (instance: Instance) =>
  JSON.stringify([instance.name, instance.url]);

/**
 * The instance's accounts, reduced to the allowlisted fields, and when the proxy listed them (in
 * milliseconds; this worker's clock when the proxy gave no time).
 */
export const readAccounts = (connection: Connection, rememberEmails = true) =>
  Effect.gen(function* accounts() {
    const { body, headers } = yield* connection.read("auth-files", RawList);
    const knownEmails = yield* Effect.serviceOption(AccountEmails);
    if (rememberEmails && Option.isSome(knownEmails)) {
      const emails = new Map<string, string>();
      for (const entry of body.files) {
        const email = emailOf(entry);
        if (email !== undefined) {
          emails.set(entry.auth_index, email);
        }
      }
      knownEmails.value.set(directoryKey(connection.instance), emails);
    }
    const listed = toUtc(body.observed_at);
    const observedAt =
      listed === undefined
        ? yield* Clock.currentTimeMillis
        : Date.parse(listed);
    return { entries: body.files, headers, observedAt };
  });

const isAvailable = (entry: RawEntry) =>
  entry.disabled !== true && entry.unavailable !== true;

/** Accounts counted by vendor: how many, how many usable now, requests since the proxy started. */
export const countByKind = (entries: readonly RawEntry[]) => {
  const byKind: Record<
    string,
    { available: number; failed: number; succeeded: number; total: number }
  > = {};
  for (const entry of entries) {
    const counts = byKind[entry.provider] ?? {
      available: 0,
      failed: 0,
      succeeded: 0,
      total: 0,
    };
    byKind[entry.provider] = counts;
    counts.total += 1;
    counts.available += isAvailable(entry) ? 1 : 0;
    counts.succeeded += Math.round(entry.success ?? 0);
    counts.failed += Math.round(entry.failed ?? 0);
  }
  return byKind;
};

/** The account's name: the instance's label for it, else its kind and the start of its index. */
export const labelOf = (
  instance: Instance,
  entry: Pick<RawEntry, "auth_index" | "provider">
) => {
  const label =
    instance.labels[entry.auth_index] ??
    `${entry.provider}-${entry.auth_index.slice(0, 6)}`;
  return withoutEmails(label);
};

export const emailOf = (entry: Pick<RawEntry, "email">) => {
  const email = entry.email?.trim();
  return email === "" ? undefined : email;
};

const int = (value: number | undefined) =>
  value === undefined ? undefined : Math.round(value);

const subscriptionEnd = (value: unknown) =>
  typeof value === "number" ? fromUnix(value) : toUtc(value);

/** The vendor's last refusal, its emails, the host's paths, the file name and codes removed. */
const lastErrorOf = (instance: Instance, entry: RawEntry) => {
  const text =
    entry.status === "active" ? undefined : readError(entry.status_message);
  return text === undefined
    ? undefined
    : scrubReason(text, {
        file: entry.name ?? "",
        label: labelOf(instance, entry),
      });
};

export const toAccount = (
  instance: Instance,
  entry: RawEntry
): AccountReading => {
  const kind = entry.provider;
  const modelLimits: Record<string, AccountReading["limits"]> = {};
  for (const [model, quota] of Object.entries(entry.model_quotas ?? {})) {
    modelLimits[model] = readLimits(
      kind,
      quota.signals ?? {},
      quota.observed_at
    );
  }
  return {
    available: isAvailable(entry),
    // A cooldown without a time it ends is no cooldown anyone can act on: left out.
    cooldowns: (entry.cooldowns ?? []).flatMap((cooldown) => {
      const retryAt = toUtc(cooldown.retry_at);
      return retryAt === undefined
        ? []
        : [
            {
              ...present({
                httpStatus: int(cooldown.http_status),
                model: cooldown.model_key,
              }),
              reason: cooldown.reason,
              remainingSeconds: Math.max(
                0,
                Math.round(cooldown.remaining_seconds)
              ),
              retryAt,
              scope: cooldown.scope,
            },
          ];
    }),
    enabled: entry.disabled !== true,
    index: entry.auth_index,
    kind,
    label: labelOf(instance, entry),
    limits: readLimits(
      kind,
      entry.quota?.signals ?? {},
      entry.quota?.observed_at
    ),
    modelLimits,
    status: entry.status ?? "unknown",
    ...present({
      lastError: lastErrorOf(instance, entry),
      lastRefreshAt: toUtc(entry.last_refresh),
      nextRetryAt: toUtc(entry.next_retry_after),
      plan: entry.id_token?.plan_type ?? entry.rate_limit_tier,
      priority: int(entry.priority),
      subscriptionUntil: subscriptionEnd(
        entry.id_token?.chatgpt_subscription_active_until
      ),
      weight: int(entry.weight),
    }),
  };
};

const BUCKET_MS = 10 * 60 * 1000;

/**
 * An account's request counts. The proxy labels its 10-minute buckets in its own time zone
 * ("19:40-19:50"); they are the last ones up to the current, aligned to the Unix epoch, so each
 * start is worked out from the time of the list instead.
 */
export const toUsage = (
  instance: Instance,
  entry: RawEntry,
  observedAt: number
) => {
  const buckets = entry.recent_requests ?? [];
  const current = Math.floor(observedAt / BUCKET_MS) * BUCKET_MS;
  return {
    failed: Math.round(entry.failed ?? 0),
    kind: entry.provider,
    label: labelOf(instance, entry),
    recent: buckets.map((bucket, position) => ({
      failed: Math.round(bucket.failed),
      start: new Date(
        current - (buckets.length - 1 - position) * BUCKET_MS
      ).toISOString(),
      succeeded: Math.round(bucket.success),
    })),
    succeeded: Math.round(entry.success ?? 0),
  };
};
