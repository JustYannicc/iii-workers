// Which way agents reach a service of an account: its API, as everybody does, or the service's own
// tools with the account's sign-in for agents. What the person chose is kept here, by the account's
// id, and not on its record: a connect from before a field drops it when it writes the record back,
// and a choice that was lost would read as none made.
import { Effect, Option, Struct } from "effect";

import { everyAccountOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { agentsSuiteOf } from "./apart.ts";
import { KeptAgentsWay, MAX_WENT_BACK, NotInList } from "./contracts.ts";
import type { AgentsWayFields } from "./contracts.ts";
import { unavailable } from "./failures.ts";
import { collection } from "./records.ts";
import { say, suiteNameOf } from "./said.ts";

export type AgentsWay = typeof AgentsWayFields.Type;

const ways = collection("connect.agents-way", KeptAgentsWay);
type Account = Pick<AccountRecord, "account_id" | "service">;

/** Of an account nobody chose anything for: as it was before there was a choice. */
export const NEVER_CHOSEN: AgentsWay = {
  agents_after_untick: "by_date",
  agents_use: "api",
  without_tool: "undecided",
};

/**
 * What was chosen for an account, as it is stored now, and whether anybody chose. A choice that
 * cannot be read fails, for the caller to try again: it is never taken for none.
 */
export const keptWayOf = Effect.fnUntraced(function* keptWayOf({
  account_id: id,
  service: suite,
}: Account) {
  if (id === undefined) {
    return;
  }
  const read = yield* ways.read(id);
  if (read._tag === "absent") {
    return;
  }
  if (
    read._tag !== "present" ||
    read.value.account_id !== id ||
    read.value.suite !== suite
  ) {
    return yield* unavailable(
      suite,
      say("tools.way-unread", { service: suiteNameOf({ id: suite }) })
    );
  }
  return read.value;
});

export const agentsWayOf = Effect.fnUntraced(function* agentsWayOf(
  record: Account
) {
  const kept = yield* keptWayOf(record);
  if (kept === undefined) {
    return { chosen: false, way: NEVER_CHOSEN };
  }
  const { agents_after_untick, agents_use, without_tool } = kept;
  return {
    chosen: true,
    way: { agents_after_untick, agents_use, without_tool },
  };
});

/**
 * Whether an account's agents use the service's own tools, so its ordinary sign-in is handed to
 * nobody. Reads nothing for a service without such tools, and fails while the choice cannot be read.
 */
export const usesTools = Effect.fnUntraced(function* usesTools(
  record: Pick<AccountRecord, "account_id" | "service">
) {
  return (
    agentsSuiteOf(record.service) !== undefined &&
    (yield* agentsWayOf(record)).way.agents_use === "tools"
  );
});

/**
 * Keeps what the person chose for an account. Choosing the API again is written down too, so an
 * account without an entry is one nobody ever chose for.
 */
export const chooseAgentsWay = Effect.fnUntraced(function* chooseAgentsWay(
  {
    account_id,
    service,
  }: { readonly account_id: string; readonly service: string },
  way: AgentsWay,
  at: string,
  by?: string
) {
  const prior = yield* keptWayOf({ account_id, service });
  // A stale acknowledgement must never match a later change, even after the clock steps back.
  const previous = Date.parse(prior?.chosen_at ?? "");
  const chosen_at =
    previous >= Date.parse(at) ? new Date(previous + 1).toISOString() : at;
  const went_back = [...(prior?.went_back ?? [])];
  const back = prior?.agents_use === "tools" && way.agents_use === "api";
  if (back) {
    went_back.push({
      at: chosen_at,
      by: by ?? "connect",
      without_tool: prior.without_tool,
    });
  }
  const older =
    (prior?.older ?? 0) + Math.max(0, went_back.length - MAX_WENT_BACK);
  yield* ways.set(account_id, {
    ...way,
    account_id,
    chosen_at,
    suite: service,
    ...(went_back.length > 0 && { went_back: went_back.slice(-MAX_WENT_BACK) }),
    ...(older > 0 && { older }),
  });
  return back ? chosen_at : undefined;
});

/** Acknowledgements are inclusive. Keep any switches that happened since the page was read. */
export const markWaySeen = Effect.fnUntraced(function* markWaySeen(
  account_id: string,
  suite: string,
  at: string
) {
  const changed = yield* ways.modify(account_id, (current) => {
    if (current.account_id !== account_id || current.suite !== suite) {
      return Option.none();
    }
    const entries = current.went_back ?? [];
    const through = entries.findIndex((entry) => entry.at === at);
    if (through === -1) {
      return Option.none();
    }
    const kept = Struct.omit(current, ["went_back", "older"]);
    const went_back = entries.slice(through + 1);
    return Option.some(went_back.length === 0 ? kept : { ...kept, went_back });
  });
  if (Option.isNone(changed)) {
    return yield* new NotInList({});
  }
});

/** Keep the way back to the API available when a choice may still need changing. */
export const mayNeedApi = Effect.gen(function* mayNeedApi() {
  for (const id of yield* ways.keys) {
    const read = yield* ways.read(id);
    if (
      read._tag === "unreadable" ||
      (read._tag === "present" &&
        (read.value.account_id !== id ||
          agentsSuiteOf(read.value.suite) === undefined ||
          read.value.agents_use === "tools" ||
          read.value.went_back !== undefined))
    ) {
      return true;
    }
  }
  return false;
}).pipe(Effect.catchCause(() => Effect.succeed(true)));

/** Forgets what was chosen for an account that was just removed. */
export const forgetAgentsWay = ({ account_id: id }: AccountRecord) =>
  id === undefined ? Effect.void : ways.remove(id);

/**
 * Forgets, each round of checks, what a removal could not. While an account of the suite does not
 * read, or has no id yet, nobody can say that one is gone.
 */
export const sweepAgentsWays = Effect.gen(function* sweepAgentsWays() {
  const kept = yield* ways.list;
  for (const suite of new Set(kept.map((chosen) => chosen.suite))) {
    if (agentsSuiteOf(suite) === undefined) {
      continue;
    }
    const ids = yield* everyAccountOf(suite).pipe(
      Effect.map(Option.map((all) => all.map((each) => each.account_id)))
    );
    if (Option.isNone(ids) || ids.value.includes(undefined)) {
      continue;
    }
    for (const chosen of kept) {
      if (chosen.suite === suite && !ids.value.includes(chosen.account_id)) {
        yield* ways.takeIf(
          chosen.account_id,
          (current) =>
            current.account_id === chosen.account_id && current.suite === suite
        );
      }
    }
  }
});
