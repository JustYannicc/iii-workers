// Check the account's choice when taking out its sign-in and again before using it.
import { Clock, Context, Effect, Option } from "effect";

import { sameAccount, storedAccount } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { listedWayOf, toolsOffOf } from "./agents-way.ts";
import type { AgentsWay, ListedWay } from "./agents-way.ts";
import { agentsSuiteOf } from "./apart.ts";
import type { InsteadOfTools } from "./contracts.ts";
import { notSent, requestRefused } from "./failures.ts";
import { say, suiteNameOf } from "./said.ts";

export type TokenUse =
  /** Nothing was said. */
  | { readonly for: "unsaid" }
  /** Connect's own requests about the account: its checks, and asking who it is. */
  | { readonly for: "connect" }
  /** A `watch` is said only of a request that is one of a watch's (watch-requests.ts). */
  | { readonly for: "request"; readonly why: InsteadOfTools };

/** What the sign-in read next is for. Said by whoever sends with it, around the read. */
export const TokenUseNow = Context.Reference<TokenUse>("connect/TokenUse", {
  defaultValue: () => ({ for: "unsaid" }),
});

/** From when agents reach the service through its tools or not at all, where the date decides. */
export const FROM = Date.parse("2027-02-01T00:00:00+01:00");

/** Whether agents may go on with the API at `at` once the tools are turned off, as was chosen. */
export const opensWhenOff = (way: AgentsWay, at: number): boolean =>
  way.agents_after_untick === "api" ||
  (way.agents_after_untick === "by_date" && at < FROM);

/** Whether a request may go to the API for this reason, as the account stands at `at`. */
export const allowsApi = (
  why: InsteadOfTools,
  way: ListedWay,
  record: Pick<AccountRecord, "left_out" | "left_out_marks" | "service">,
  at: number
): boolean => {
  if (why.reason === "watch") {
    return true;
  }
  // Turned off for the account: what was chosen for that holds for every function, whether the
  // service has a tool for it or not. However they were turned off, it opens nothing before the
  // person can see it in the list of changes (tools-off.ts).
  const off = toolsOffOf(record);
  if (off !== undefined) {
    return way.off_listed === off && opensWhenOff(way, at);
  }
  return why.reason === "no_tool" && way.without_tool !== "refuse";
};

/** How agents reach an account's services now, where not by the API as everybody does. */
const agentsUse = Effect.fnUntraced(function* agentsUse(
  row: Pick<
    AccountRecord,
    "account" | "account_id" | "connected_at" | "identity" | "service"
  >
) {
  const way = yield* listedWayOf(row);
  if (way.agents_use === "api") {
    return;
  }
  const record = yield* storedAccount(row);
  // Turned off for the account, and agents may go on without: then they use the API.
  return Option.isSome(record) &&
    allowsApi(
      { reason: "tools_off" },
      way,
      record.value,
      yield* Clock.currentTimeMillis
    )
    ? undefined
    : ("tools" as const);
});

/** An account's row with how agents reach its services, for the service's worker to go the same way. */
export const withAgentsWay = Effect.fnUntraced(function* withAgentsWay<
  A extends Pick<
    AccountRecord,
    "account" | "account_id" | "connected_at" | "identity" | "service"
  >,
>(row: A) {
  if (agentsSuiteOf(row.service) === undefined) {
    return row;
  }
  const use = yield* agentsUse(row).pipe(
    // Swallowed on purpose: that it could not be read is what the answer says then.
    Effect.orElseSucceed(() => "unknown" as const)
  );
  return use === undefined ? row : { ...row, agents_use: use };
});

/**
 * Refuses the ordinary sign-in of an account whose agents use the service's own tools, unless what
 * it is for is said and is allowed as the account stands now. Reads nothing for a service without
 * such tools.
 */
export const mayTakeOut = Effect.fnUntraced(function* mayTakeOut(
  record: AccountRecord
) {
  if (agentsSuiteOf(record.service) === undefined) {
    return;
  }
  const use = yield* TokenUseNow;
  if (use.for === "connect") {
    return;
  }
  const way = yield* listedWayOf(record);
  if (
    way.agents_use === "api" ||
    (use.for === "request" &&
      allowsApi(use.why, way, record, yield* Clock.currentTimeMillis))
  ) {
    return;
  }
  return yield* requestRefused(
    say("tools.only-tools", {
      service: suiteNameOf({ id: record.service }),
    })
  );
});

/** A wait may span a new choice, a change of services or another account taking the name. */
export const beforeUse = Effect.fnUntraced(function* beforeUse(
  record: AccountRecord
) {
  if (
    agentsSuiteOf(record.service) === undefined ||
    (yield* TokenUseNow).for === "connect"
  ) {
    return;
  }
  const current = yield* storedAccount(record);
  if (Option.isNone(current) || !sameAccount(current.value, record)) {
    return yield* notSent(record.service, say("credentials.removed"));
  }
  yield* mayTakeOut(current.value);
});
