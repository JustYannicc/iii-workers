// Which way agents reach a service of an account: its API, as everybody does, or the service's own
// tools with the account's sign-in for agents. What the person chose is kept here, by the account's
// id, and not on its record: a connect from before a field drops it when it writes the record back,
// and a choice that was lost would read as none made.
import { Effect, Option, Struct } from "effect";

import type { AccountRecord } from "./accounts.ts";
import { leftOverFor, ways } from "./agents-way-left.ts";
import type { Account, unclaimedWays } from "./agents-way-left.ts";
import { agentsSuiteOf, OWN } from "./apart.ts";
import { MAX_WENT_BACK, NotInList } from "./contracts.ts";
import type { AgentsWayFields, KeptAgentsWay, WentBack } from "./contracts.ts";
import { unavailable } from "./failures.ts";
import { say, suiteNameOf } from "./said.ts";

export type AgentsWay = typeof AgentsWayFields.Type;

/** A choice, with which turning off of the tools is in the list of changes. */
export type ListedWay = AgentsWay & {
  readonly off_listed?: string | undefined;
};

/** Of an account nobody chose anything for: as it was before there was a choice. */
export const NEVER_CHOSEN: AgentsWay = {
  agents_after_untick: "by_date",
  agents_use: "api",
  without_tool: "undecided",
};

const unread = (suite: string) =>
  unavailable(
    suite,
    say("tools.way-unread", { service: suiteNameOf({ id: suite }) })
  );

/** What is left over for an account; a store that does not answer fails, as an unread choice does. */
const leftFor = (record: Account, unclaimed?: typeof unclaimedWays) =>
  leftOverFor(record, unclaimed).pipe(
    Effect.catchDefect(() => unread(record.service))
  );

/**
 * What was chosen for an account, as it is stored now, and whether anybody chose. A choice that
 * cannot be read, or that may be this account's and nobody can say so, fails, for the caller to try
 * again: it is never taken for none.
 */
export const keptWayOf = Effect.fnUntraced(function* keptWayOf(
  record: Account,
  unclaimed?: typeof unclaimedWays
) {
  const { account_id: id, service: suite } = record;
  if (agentsSuiteOf(suite) === undefined) {
    return;
  }
  if (id === undefined) {
    const keys = yield* ways.keys.pipe(Effect.catchDefect(() => unread(suite)));
    return keys.length === 0 ? undefined : yield* unread(suite);
  }
  const read = yield* ways.read(id);
  if (read._tag === "absent") {
    const { isUnsure, own } = yield* leftFor(record, unclaimed);
    return isUnsure
      ? yield* unavailable(
          suite,
          say("tools.way-unsure", { service: suiteNameOf({ id: suite }) })
        )
      : own;
  }
  if (
    read._tag !== "present" ||
    read.value.account_id !== id ||
    read.value.suite !== suite
  ) {
    return yield* unread(suite);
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

export const listedWayOf = (record: Account) =>
  keptWayOf(record).pipe(Effect.map((kept): ListedWay => kept ?? NEVER_CHOSEN));

/**
 * When the person turned the tools off for an account, as the mark of that choice; nothing while
 * they are on. Turned off again later, it is another one.
 */
export const toolsOffOf = (
  record: Pick<AccountRecord, "left_out" | "left_out_marks" | "service">
): string | undefined => {
  const own = OWN.find(
    ({ id, with: app }) =>
      app === record.service && record.left_out?.includes(id) === true
  );
  return own && (record.left_out_marks?.[own.id] ?? "unmarked");
};

// How far each answer opens the API. Undecided is as api.
const AFTER_UNTICK = { api: 2, by_date: 1, refuse: 0 };
const WITHOUT_TOOL = { api: 1, refuse: 0, undecided: 1 };

/** All of a choice that lets agents use the API more than before. On the API nothing can. */
const widened = (
  before: AgentsWay | undefined,
  after: AgentsWay
): (typeof WentBack.Type)["what"] =>
  before === undefined || before.agents_use === "api"
    ? []
    : [
        ...(after.agents_use === "api" ? (["agents_use"] as const) : []),
        ...(AFTER_UNTICK[after.agents_after_untick] >
        AFTER_UNTICK[before.agents_after_untick]
          ? (["agents_after_untick"] as const)
          : []),
        ...(WITHOUT_TOOL[after.without_tool] > WITHOUT_TOOL[before.without_tool]
          ? (["without_tool"] as const)
          : []),
      ];

/** The list with one more change, and how many older ones no longer fit in it. */
const listed = (
  before: KeptAgentsWay,
  change: Pick<typeof WentBack.Type, "at" | "by" | "what">
) => {
  const { agents_after_untick, without_tool } = before;
  const all = [
    ...(before.went_back ?? []),
    { ...change, agents_after_untick, without_tool },
  ];
  const older = (before.older ?? 0) + Math.max(0, all.length - MAX_WENT_BACK);
  return {
    went_back: all.slice(-MAX_WENT_BACK),
    ...(older > 0 && { older }),
  };
};

/**
 * `at`, or just after the last choice and the last change, where the clock stepped back: a stale
 * acknowledgement must never match a later change.
 */
const timeAfter = (prior: KeptAgentsWay | undefined, at: string): string => {
  const last = Math.max(
    ...[prior?.chosen_at, prior?.went_back?.at(-1)?.at].map(
      (time) => Date.parse(time ?? "") || 0
    )
  );
  return last >= Date.parse(at) ? new Date(last + 1).toISOString() : at;
};

/**
 * Whether an account's agents use the service's own tools, so its ordinary sign-in is handed to
 * nobody. Reads nothing for a service without such tools, and fails while the choice cannot be read.
 */
export const usesTools = Effect.fnUntraced(function* usesTools(
  record: Account
) {
  return (
    agentsSuiteOf(record.service) !== undefined &&
    (yield* agentsWayOf(record)).way.agents_use === "tools"
  );
});

/** What an account is held to while nobody can say what was chosen for it: the tools, and nothing else. */
const heldTo = (
  account: Account & { readonly account_id: string }
): KeptAgentsWay => ({
  ...account,
  agents_after_untick: "refuse",
  agents_use: "tools",
  chosen_at: "",
  suite: account.service,
  without_tool: "refuse",
});

/**
 * What held for an account until now, for a new choice to be compared with. Where nobody could say
 * it, the account was held to the tools. Only a store that does not answer stops a choice.
 */
const priorOf = Effect.fnUntraced(function* priorOf(
  account: Account & { readonly account_id: string }
) {
  const read = yield* ways.read(account.account_id);
  if (read._tag === "unreadable" && !read.damaged) {
    return yield* unread(account.service);
  }
  if (read._tag !== "absent") {
    // The person settles here what nobody could say: one that is damaged, or is another account's.
    return read._tag === "present" &&
      read.value.account_id === account.account_id &&
      read.value.suite === account.service
      ? read.value
      : heldTo(account);
  }
  const { isUnsure, left } = yield* leftFor(account);
  const [first] = left;
  return first ?? (isUnsure ? heldTo(account) : undefined);
});

/**
 * Keeps what the person chose for an account. Choosing the API again is written down too, so an
 * account without an entry is one nobody ever chose for. Answers the time of the change it put in
 * the list, where the choice opens more of the API than the one before.
 */
export const chooseAgentsWay = Effect.fnUntraced(function* chooseAgentsWay(
  {
    account_id,
    connected_at,
    identity,
    service,
    ...choices
  }: Pick<
    AccountRecord,
    "connected_at" | "identity" | "left_out" | "left_out_marks" | "service"
  > & {
    readonly account_id: string;
  },
  way: AgentsWay,
  at: string,
  by?: string
) {
  const account = { account_id, connected_at, identity, service };
  const prior = yield* priorOf(account);
  const chosen_at = timeAfter(prior, at);
  const what = widened(prior, way);
  const isFreer = what.length > 0;
  // With the tools turned off already, this is the change that lets agents go on without them.
  const off = what.includes("agents_after_untick")
    ? toolsOffOf({ service, ...choices })
    : undefined;
  yield* ways.set(account_id, {
    ...(prior && Struct.pick(prior, ["off_listed", "older", "went_back"])),
    ...way,
    account_id,
    chosen_at,
    connected_at,
    identity: Struct.pick(identity, ["id", "name"]),
    suite: service,
    ...(prior &&
      isFreer &&
      listed(prior, { at: chosen_at, by: by ?? "connect", what })),
    ...(off !== undefined && { off_listed: off }),
  });
  return isFreer ? chosen_at : undefined;
});

/**
 * Puts it in the list that the tools were turned off for an account on them, where that opens the
 * API as chosen: the time it got there, or nothing where there was nothing to add.
 */
export const listToolsOff = Effect.fnUntraced(function* listToolsOff(
  record: AccountRecord,
  opens: (way: AgentsWay) => boolean,
  at: string,
  by: string
) {
  const { account_id: id, service } = record;
  const off = toolsOffOf(record);
  if (id === undefined || off === undefined) {
    return;
  }
  const changed = yield* ways.modify(id, (current) =>
    current.account_id !== id ||
    current.suite !== service ||
    current.agents_use !== "tools" ||
    current.off_listed === off ||
    !opens(current)
      ? Option.none()
      : Option.some({
          ...current,
          ...listed(current, {
            at: timeAfter(current, at),
            by,
            what: ["tools_off"],
          }),
          off_listed: off,
        })
  );
  return Option.getOrUndefined(changed)?.after.went_back?.at(-1)?.at;
});

/** Acknowledgements are inclusive. Keep any changes that happened since the page was read. */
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
