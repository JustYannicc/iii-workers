import { Effect, Logger, References } from "effect";
import type { QuotaSignal } from "gateway/managed";

const messages = {
  current: "",
  waiting: "",
  sampling: "",
  snapshot_not_ready: "Quota snapshot is not ready yet.",
  snapshot_disabled_or_unavailable:
    "Check POOL_PROXY_SNAPSHOT=1, completion of the first round and the 8 MiB snapshot limit.",
  lease_short: "Quota sampling needs at least five seconds left on the lease.",
  recorded: "",
  expires_soon:
    "Expected inventory expires soon. Review and replace the declaration.",
  expired: "Expected inventory expired. Review and replace the declaration.",
  not_yet_valid: "Expected inventory is not yet valid. Check its start time.",
  invalid: "Check the expected inventory file, format and permissions.",
  inventory_unavailable:
    "Quota unavailable. Check the declaration, policy and proxy inventory.",
  schema_invalid:
    "Quota sampling requires the pool tables in the public schema alone.",
  history_unavailable:
    "Check Watch history, its alias file and grants before restarting.",
  capture_unconfirmed:
    "Quota capture unconfirmed. Check the database and lease. Do not retry.",
  database_unavailable:
    "Check POOLS_SAMPLER_DATABASE_URL_FILE and the pool_sampler login.",
  database_mismatch:
    "Cannot verify that pool_sampler and pool_writer reach the same database.",
  quota_policy_permission_denied:
    "Check that pool_sampler can take the policy lock (MAINTAIN).",
  quota_policy_authorized: "",
  renewal_too_short: "Quota sampling requires POOL_RENEW_MS of at least 5000.",
  thread_stopped: "Quota sampler stopped. Restarting after a delay.",
  sampler_spawn_failed: "Quota sampler could not be started.",
  sampler_startup_timeout:
    "Quota sampler did not reach its first scheduled wait.",
  sampler_tick_timeout: "Quota sampler missed its next scheduled wait.",
  sampler_capture_timeout: "Quota sampler did not finish its active capture.",
} satisfies Record<
  | QuotaSignal
  | "thread_stopped"
  | "renewal_too_short"
  | "sampler_spawn_failed"
  | "sampler_startup_timeout"
  | "sampler_tick_timeout"
  | "sampler_capture_timeout",
  string
>;

export const warn = (state: keyof typeof messages) => {
  if (!Object.hasOwn(messages, state) || !messages[state]) {
    return;
  }
  Effect.runSync(
    Effect.logWarning(messages[state]).pipe(
      Effect.provideService(References.CurrentLogAnnotations, {
        quotaSampling: state,
      }),
      Effect.provideService(References.CurrentLogSpans, []),
      Effect.provideService(
        References.CurrentLoggers,
        new Set([Logger.defaultLogger])
      )
    )
  );
};
