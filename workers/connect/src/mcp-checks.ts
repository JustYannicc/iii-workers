// The real check of an MCP account: connect asks mcp-client to have the server list its tools for
// this very sign-in, which calls no tool and changes nothing, and keeps what came of it. A server
// that became ready listed its tools then, so mcp-client's own time of that is a proof as well.
// One account at a time and at most one scheduled check a minute, so accounts that connected
// together, as after a restart, are never all asked at once.
import { Clock, Effect, Option, Schema, Semaphore, Struct } from "effect";
import type { Types } from "effect";
import { withLogger } from "evlog/effect";
import { call, EvlogLogger, implement, raise, sayingChanges } from "iii-effect";

import { mcpServersCheck } from "./callees.ts";
import { SECOND_NO_MS, SERVICE_WAITS } from "./check-retry.ts";
import {
  mcpAccountsChanged,
  mcpAccountsCheck,
  mcpLoginChanged,
} from "./contracts.ts";
import type { McpAccountState, McpManualAuth, McpProof } from "./contracts.ts";
import { mcpAccounts, mcpService } from "./mcp-account-records.ts";
import { refused } from "./mcp-client-calls.ts";
import { inventory, seenNow } from "./mcp-inventory.ts";
import type { Seen } from "./mcp-inventory.ts";
import { serverName, stateOf } from "./mcp-names.ts";
import { retire, takenAddresses } from "./mcp-proposals.ts";
import { collection } from "./records.ts";
import { nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";
import { settings } from "./settings.ts";

/** When an account is asked again, and how often it was without an answer that counts. */
const Again = Schema.Struct({ attempts: Schema.Int, next: Schema.Finite });

/** What connect keeps of an account's checks, in milliseconds. */
const KeptCheck = Schema.Struct({
  // Asked before its time, though nothing speaks against it: the clock was set back, so nobody knows
  // how long ago it was asked, or the last answer may have been another session's.
  ask_again: Schema.optionalKey(Again),
  // When connect last tried to have it asked, whether or not mcp-client did.
  asked_at: Schema.optionalKey(Schema.Finite),
  checked_at: Schema.optionalKey(Schema.Finite),
  first_no_at: Schema.optionalKey(Schema.Finite),
  proved_at: Schema.optionalKey(Schema.Finite),
  refusal: Schema.optionalKey(Schema.Literals(["refused", "unpaid"])),
  retry: Schema.optionalKey(Again),
  server: Schema.String,
  // Since when mcp-client has not listed the entry.
  missing_since: Schema.optionalKey(Schema.Finite),
  // Until when a new sign-in can still end. Once the account changes before that, what was known of
  // it may be another person's.
  signing_in_until: Schema.optionalKey(Schema.Finite),
  // mcp-client's time of the account's last change, as this check knows it. Only ever compared for
  // being the same: a later one may carry an earlier time, after the clock was set back.
  since: Schema.optionalKey(Schema.Finite),
  /** Until when the server asked to be left alone; Check now holds to it too. */
  wait_until: Schema.optionalKey(Schema.Finite),
});
type McpCheck = typeof KeptCheck.Type;

/** The states of an account that is signed in, its server away or not. */
const KEPT = new Set<McpAccountState>([
  "connected",
  "connecting",
  "unavailable",
]);

/** The states in which nobody is signed in any more: what was proved of the account is over. */
const OVER = new Set<McpAccountState>(["disabled", "sign_in_again"]);

/** How long an entry has to be gone before its check is: mcp-client lists none as it starts. */
const GONE_AFTER_MS = 24 * 3_600_000;

/** Longer than a sign-in can take: mcp-client takes one up to ten minutes after it began. */
const SIGN_IN_ENDS_MS = 3_600_000;

export const mcpChecks = collection("connect.mcp-checks", KeptCheck);

/** A check's times, but for its retry's: what moves back with the clock. */
const TIMES = [
  "asked_at",
  "checked_at",
  "first_no_at",
  "proved_at",
  "signing_in_until",
  "wait_until",
] as const;

/** A time this little ahead may have been written while the accounts were being read. */
const JUST_WRITTEN_MS = 60_000;

/**
 * The check by the clock as it is now. A time that has passed and yet lies ahead says that the clock
 * was set back since: all of them move back together, so that every wait lasts as long as it was given.
 */
const byClock = (check: McpCheck, at: number): McpCheck => {
  const { retry, signing_in_until: until } = check;
  const ahead =
    Math.max(
      check.asked_at ?? 0,
      check.checked_at ?? 0,
      check.first_no_at ?? 0,
      check.proved_at ?? 0,
      until === undefined ? 0 : until - SIGN_IN_ENDS_MS
    ) - at;
  if (ahead <= JUST_WRITTEN_MS) {
    return check;
  }
  const moved: Types.Mutable<McpCheck> = {
    ...check,
    ask_again: { attempts: 0, next: at },
  };
  for (const name of TIMES) {
    const time = check[name];
    if (time !== undefined) {
      moved[name] = time - ahead;
    }
  }
  if (retry !== undefined) {
    moved.retry = { ...retry, next: retry.next - ahead };
  }
  // Not within a wait the server named.
  if (moved.wait_until !== undefined && moved.wait_until > at) {
    moved.ask_again = {
      attempts: check.ask_again?.attempts ?? 0,
      next: moved.wait_until,
    };
  }
  return moved;
};

/** What connecting shows: mcp-client counts an account as ready once its server listed its tools. */
const connected = (server: string, since: number, at: number): McpCheck => ({
  proved_at: Math.min(since, at),
  server,
  since,
  // It connected before the clock was set back, nobody knows how long.
  ...(since > at && { ask_again: { attempts: 0, next: at } }),
});

/**
 * The check as it counts now, the same object when nothing changed. An account that changed while a
 * new sign-in could end keeps nothing of the one before, and one that connected again has worked since.
 */
const counting = (
  kept: McpCheck | undefined,
  { at, server, since, state }: Seen
): McpCheck | undefined => {
  const changed = since !== undefined && since !== kept?.since;
  if (kept === undefined) {
    return changed && state === "connected"
      ? connected(server, since, at)
      : undefined;
  }
  let check = byClock(kept, at);
  const { signing_in_until: until } = check;
  // It may be the session before that connected again, while the person is still signing in: the next
  // change ends what is known too, until no sign-in can end any more.
  const signingIn = Struct.pick(check, ["signing_in_until"]);
  if (changed && state === "connected") {
    check = { ...signingIn, ...connected(server, since, at) };
  } else if (changed) {
    check = { ...(until === undefined ? check : signingIn), server, since };
  }
  return check;
};

// By a clock nobody can set, since when a new sign-in was marked and since when a first no stands:
// the machine's own may jump ahead. A restart forgets them, and the kept times decide alone.
const marked = new Map<string, bigint>();
const doubted = new Map<string, bigint>();

/** Whether this long has really passed, as far as anyone knows. */
const passed = (from: bigint | undefined, now: bigint, ms: number) => {
  const nanos = from === undefined || now < from ? undefined : now - from;
  return nanos === undefined || nanos >= BigInt(ms) * 1_000_000n;
};

/** Whether a sign-in that was noted can still end. */
const mayStillEnd = (check: McpCheck, seen: Seen, now: bigint) => {
  const until = byClock(check, seen.at).signing_in_until;
  return (
    until !== undefined &&
    (seen.at < until || !passed(marked.get(seen.server), now, SIGN_IN_ENDS_MS))
  );
};

/** The check to keep of an account as it is seen now: `counting`, without a sign-in that can end no more. */
const taken = (kept: McpCheck | undefined, seen: Seen, now: bigint) => {
  const check = counting(kept, seen);
  return check?.signing_in_until === undefined || mayStillEnd(check, seen, now)
    ? check
    : Struct.omit(check, ["signing_in_until"]);
};

// A round, Check now, a sign-in and a sign-out may meet at one account: one reads and writes at a time.
const writing = Semaphore.makeUnsafe(1);

/** Makes what is kept of an account into what `change` says; nothing stays when it says nothing. */
const update = Effect.fnUntraced(
  function* update(
    server: string,
    change: (stored: McpCheck | undefined) => McpCheck | undefined
  ) {
    const stored = Option.getOrUndefined(yield* mcpChecks.get(server));
    const check = change(stored);
    if (check === undefined) {
      if (stored !== undefined) {
        yield* mcpChecks.remove(server);
      }
    } else if (check !== stored) {
      yield* mcpChecks.set(server, check);
    }
    return check;
  },
  Semaphore.withPermits(writing, 1)
);

/** Forgets what is known of an account: it is signed out, or gone. */
export const mcpForget = (server: string) =>
  mcpChecks.remove(server).pipe(Semaphore.withPermits(writing, 1));

/** The last read of the list each account's check was kept by. */
const looked = new Map<string, number>();

/** Keeps what the list says of an account, unless a later read of it did, and answers its check. */
const look = Effect.fn("connect.mcpLook")(function* look(seen: Seen) {
  const now = yield* Clock.monotonicTimeNanos;
  return yield* update(seen.server, (stored) => {
    if (seen.read < (looked.get(seen.server) ?? 0)) {
      return stored;
    }
    looked.set(seen.server, seen.read);
    return taken(stored, seen, now);
  });
});

/** What an account's row says of its proof; nothing while it needs a person or is not known. */
export const proofFields = (
  kept: McpCheck | undefined,
  seen: Seen,
  /** Why the server refuses the account, in connect's words. */
  why: (refusal: "refused" | "unpaid") => Said
): typeof McpProof.Type => {
  const check = counting(kept, seen);
  const worked = check?.proved_at;
  const at =
    worked === undefined ? {} : { proved_at: new Date(worked).toISOString() };
  if (!KEPT.has(seen.state)) {
    return {};
  }
  // A refusal stands until something works, a server that is away included.
  if (check?.refusal !== undefined) {
    return {
      ...at,
      last_error: why(check.refusal).text,
      proof: check.refusal,
    };
  }
  if (seen.state === "connecting") {
    return { ...at, proof: "checking" };
  }
  if (seen.state === "unavailable" || check?.retry !== undefined) {
    return { ...at, proof: "unreachable" };
  }
  return worked === undefined ? {} : { ...at, proof: "proved" };
};

type Outcome = typeof mcpServersCheck.output.Type;

/** The longest a server is left alone because it asked for it. */
const LONGEST_WAIT_MS = 24 * 3_600_000;

/** When an account whose check came to nothing is asked again. */
const again = (check: McpCheck | undefined, at: number) => {
  const attempts = Math.min(
    (check?.retry?.attempts ?? 0) + 1,
    SERVICE_WAITS.length
  );
  const minutes = SERVICE_WAITS[attempts - 1] ?? SERVICE_WAITS[0];
  return { attempts, next: at + minutes * 60_000 };
};

/** What is kept after an answer that did not refuse the sign-in itself. */
const afterwards = (
  check: McpCheck,
  {
    outcome,
    retry_after_secs: wait,
  }: Pick<Outcome, "outcome" | "retry_after_secs">,
  at: number,
  /** Whether a no now is minutes after the first, by a clock nobody can set. */
  minutesLater: boolean
): McpCheck => {
  if (outcome === "answered") {
    return {
      // The session asked may still be the one before a sign-in under way.
      ...Struct.pick(check, ["server", "signing_in_until", "since"]),
      checked_at: at,
      proved_at: at,
    };
  }
  const missed = {
    ...Struct.omit(check, ["ask_again", "retry", "wait_until"]),
    checked_at: at,
  };
  if (outcome === "unpaid") {
    return { ...missed, refusal: "unpaid" };
  }
  // One no can pass, so only a second counts, minutes after the first with nothing working between.
  if (outcome === "account_refused") {
    const first = check.first_no_at ?? at;
    const second = first + SECOND_NO_MS;
    if (at >= second && minutesLater) {
      return { ...missed, first_no_at: first, refusal: "refused" };
    }
    const next = at >= second ? at + SECOND_NO_MS : second;
    return { ...missed, first_no_at: first, retry: { attempts: 1, next } };
  }
  // Anything else says nothing of the account. A bare 403 is among it: mcp-client cannot see whether
  // it only limits its callers.
  const retry = again(check, at);
  if (wait === undefined || wait === null || wait <= 0) {
    return { ...missed, retry };
  }
  const until = at + Math.min(wait * 1000, LONGEST_WAIT_MS);
  return {
    ...missed,
    retry: { ...retry, next: Math.max(retry.next, until) },
    wait_until: until,
  };
};

/** One account whose checks are kept. */
interface Target {
  /** Whether mcp-client lets connect ask: only one that keeps accounts for it does. */
  readonly askable: boolean;
  readonly input: typeof mcpServersCheck.input.Type;
  readonly seen: Seen;
  readonly server: string;
}

/** Longer than mcp-client takes at most: two minutes to renew a token, and two for the list. */
const CHECK_TIMEOUT = "250 seconds";

// Accounts being asked now. Check now and a round that meet at one account make one request.
const asking = new Set<string>();

/**
 * Asks an account's server and keeps the answer. `unasked`: mcp-client did not say that it asked,
 * so only when to try again is kept. `unsupported`: this mcp-client has no such check.
 */
const ask = Effect.fn("connect.mcpAsk")(function* ask({
  input,
  seen,
  server,
}: Target) {
  const answer = yield* call(mcpServersCheck, input, {
    timeout: CHECK_TIMEOUT,
  }).pipe(Effect.result);
  if (
    answer._tag === "Failure" &&
    answer.failure.code === "function_not_found"
  ) {
    return "unsupported" as const;
  }
  const listed = yield* seenNow(server);
  const at = yield* Clock.currentTimeMillis;
  const now = yield* Clock.monotonicTimeNanos;
  const after = listed?.seen ?? { ...seen, at };
  yield* update(server, (stored) => {
    looked.set(server, Math.max(looked.get(server) ?? 0, after.read));
    const known = seen.since !== undefined;
    const check =
      after.since === seen.since ? stored : taken(stored, after, now);
    // Signed out meanwhile, by whomever.
    if ((known && check === undefined) || OVER.has(after.state)) {
      return;
    }
    // The answer may be of the session before or of the one there is now, so it says nothing of the
    // account: it is asked again, as soon as after any such answer.
    if (known && check !== undefined && check.since !== seen.since) {
      if (answer._tag === "Failure") {
        return check;
      }
      const { retry, wait_until: until } = afterwards(
        { server, ...(stored?.ask_again && { retry: stored.ask_again }) },
        { ...answer.success, outcome: "unanswered" },
        at,
        false
      );
      return {
        ...check,
        ...(retry && { ask_again: retry }),
        ...(until !== undefined && { wait_until: until }),
      };
    }
    const kept = taken(check, { ...seen, at }, now) ?? { server };
    if (answer._tag === "Failure") {
      return { ...kept, asked_at: at, retry: again(kept, at) };
    }
    const { outcome } = answer.success;
    // mcp-client says so in the entry's state from now on.
    if (outcome === "sign_in_refused") {
      return;
    }
    if (outcome === "account_refused" && kept.first_no_at === undefined) {
      doubted.set(server, now);
    }
    return afterwards(
      kept,
      answer.success,
      at,
      passed(doubted.get(server), now, SECOND_NO_MS)
    );
  });
  yield* raise(mcpAccountsChanged, {}).pipe(Effect.ignore);
  return answer._tag === "Success" ? ("asked" as const) : ("unasked" as const);
});

const askOnce = (target: Target) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const mine = !asking.has(target.server);
      asking.add(target.server);
      return mine;
    }),
    (mine) => (mine ? ask(target) : Effect.succeed("busy" as const)),
    (mine) =>
      Effect.sync(() => {
        if (mine) {
          asking.delete(target.server);
        }
      })
  );

/** The accounts mcp-client can be asked about: those connect added, and those set up by hand. */
const targetsOf = ({
  conflicts,
  listed,
  manual,
  reach,
  records,
  seen,
}: Effect.Success<typeof inventory>): readonly Target[] =>
  Option.match(listed, {
    onNone: () => [],
    onSome: (states) => [
      ...records
        .filter(
          ({ removing, server }) =>
            removing === undefined &&
            states.has(server) &&
            !conflicts.has(server)
        )
        .map(({ server }) => ({
          askable: reach === "ready",
          input: { server },
          seen: seen(server, stateOf(states.get(server))),
          server,
        })),
      ...[...manual.values()].flatMap(({ fingerprint, row }) =>
        // mcp-client lets no other worker than its owner ask about an entry.
        fingerprint === undefined || !row.approved || row.owner !== undefined
          ? []
          : [
              {
                askable: reach === "ready",
                input: {
                  manual_fingerprint: fingerprint,
                  manual_server: row.server,
                },
                seen: seen(row.server, row.state),
                server: row.server,
              },
            ]
      ),
    ],
  });

/** Notes that a new sign-in can end from now on, and until when. */
const mark = Effect.fnUntraced(function* mark(server: string) {
  const at = yield* Clock.currentTimeMillis;
  marked.set(server, yield* Clock.monotonicTimeNanos);
  yield* update(server, (stored) => ({
    ...(stored === undefined ? { server } : byClock(stored, at)),
    signing_in_until: at + SIGN_IN_ENDS_MS,
  }));
});

/** A new sign-in began: once it changes the account, nothing known before it counts any more. */
export const mcpSigningIn = Effect.fn("connect.mcpSigningIn")(
  function* mcpSigningIn(server: string) {
    // What changed before it began is not its doing.
    const listed = yield* seenNow(server);
    if (listed !== undefined) {
      yield* look(listed.seen);
    }
    yield* mark(server);
  }
);

/** The same for one on mcp-client's own page, which may begin and end between two rounds. */
export const mcpLoginChangedLive = implement(mcpLoginChanged, ({ input }) =>
  Effect.gen(function* loginChanged() {
    const { server } = input;
    const listed = yield* seenNow(server);
    if (listed === undefined) {
      yield* mark(server);
      return {};
    }
    const { kept: byWorker, pending, seen } = listed;
    // Another worker's is never asked about, so nothing is kept of it.
    if (byWorker && (yield* mcpAccounts.read(server))._tag === "absent") {
      return {};
    }
    if (pending) {
      yield* look(seen);
      yield* mark(server);
      return {};
    }
    if (seen.state === "not_listed") {
      return {};
    }
    // It ended. One nobody noted may have changed the account by now; one that was noted, and then
    // declined, can end no later for that.
    const now = yield* Clock.monotonicTimeNanos;
    const kept = Option.getOrUndefined(yield* mcpChecks.get(server));
    if (kept === undefined || !mayStillEnd(kept, seen, now)) {
      yield* mark(server);
    }
    yield* look(seen);
    return {};
  })
);

/** How soon a refused account is asked again: as every account of connect's (check.ts). */
const REFUSED_EVERY_MS = 3_600_000;

/** When an account is asked next by itself. */
const nextAt = (check: McpCheck | undefined, everyMs: number) => {
  const sooner = check?.retry ?? check?.ask_again;
  return (
    sooner?.next ??
    Math.max(check?.proved_at ?? 0, check?.checked_at ?? 0) +
      (check?.refusal === undefined
        ? everyMs
        : Math.min(everyMs, REFUSED_EVERY_MS))
  );
};

/** Forgets what is kept of accounts that are signed out, or gone for a day. */
const forgetOver = Effect.fn("connect.mcpForget")(function* forgetOver(
  { records, seen, stateNow }: Effect.Success<typeof inventory>,
  kept: readonly McpCheck[],
  at: number
) {
  const ours = new Set(records.map(({ server }) => server));
  for (const { missing_since: missing, server } of kept) {
    const state = stateNow(server);
    const listedNow = state !== "not_listed" || ours.has(server);
    const over =
      OVER.has(state) ||
      (!listedNow && missing !== undefined && at - missing >= GONE_AFTER_MS);
    if (over || listedNow === (missing !== undefined)) {
      yield* update(server, (stored) => {
        // A later read of the list saw more than this one.
        if (
          stored === undefined ||
          seen(server, state).read < (looked.get(server) ?? 0)
        ) {
          return stored;
        }
        if (over) {
          return;
        }
        return listedNow
          ? Struct.omit(stored, ["missing_since"])
          : { ...stored, missing_since: at };
      });
    }
  }
});

/**
 * One scheduled look: forgets accounts that are over, keeps when each connected, and asks the one
 * account whose check is longest due, if any is.
 */
export const mcpRound = Effect.fn("connect.mcpRound")(function* mcpRound(
  /** Whether to ask at all: not while mcp-client has no such check. */
  mayAsk?: boolean
) {
  const found = yield* inventory;
  if (Option.isNone(found.listed)) {
    return "nothing" as const;
  }
  if (found.view !== undefined && (found.book?.open.length ?? 0) > 0) {
    yield* retire(takenAddresses(found.view)).pipe(
      sayingChanges("taking listed MCP servers off the suggestions", {
        say: "kind",
      }),
      Effect.ignore
    );
  }
  const checks = yield* mcpChecks.list;
  const { at } = found;
  yield* forgetOver(found, checks, at);
  const kept = new Map(checks.map((check) => [check.server, check] as const));
  const everyMs = (yield* settings.get).check_every_hours * 3_600_000;
  const due: { readonly next: number; readonly target: Target }[] = [];
  const now = yield* Clock.monotonicTimeNanos;
  for (const target of targetsOf(found)) {
    const { askable, seen, server } = target;
    const before = kept.get(server);
    const check =
      taken(before, seen, now) === before ? before : yield* look(seen);
    if (check !== undefined) {
      kept.set(server, check);
    }
    const next = nextAt(check, everyMs);
    if (askable && seen.state === "connected" && next <= at) {
      due.push({ next, target });
    }
  }
  for (const { row } of found.manual.values()) {
    // Begun on mcp-client's own page.
    if (
      row.pending &&
      row.owner === undefined &&
      kept.get(row.server)?.signing_in_until === undefined
    ) {
      yield* mark(row.server);
    }
  }
  const [first] = due.toSorted((a, b) => a.next - b.next);
  return first === undefined || mayAsk === false
    ? ("nothing" as const)
    : yield* askOnce(first.target);
});

/** How long an mcp-client that has no such check is not asked for one again. */
const UNSUPPORTED_FOR_MS = 10 * 60_000;

/** Looks every minute. */
export const checkMcpAccounts = Effect.gen(function* checkMcpAccounts() {
  let quietUntil = 0;
  while (true) {
    const at = yield* Clock.currentTimeMillis;
    const came = yield* mcpRound(at >= quietUntil).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not check the MCP accounts", cause).pipe(
          Effect.as("nothing" as const)
        )
      ),
      withLogger("connect.check-mcp-accounts")
    );
    if (came === "unsupported") {
      quietUntil = at + UNSUPPORTED_FOR_MS;
    }
    yield* Effect.sleep("1 minute");
  }
});

/** The sentence for a declared service's account, which has a name to say. */
export const whyAt =
  (service: Parameters<typeof nameOf>[0]) => (refusal: "refused" | "unpaid") =>
    say(refusal === "unpaid" ? "check.mcp-unpaid" : "check.mcp-refused", {
      service: nameOf(service),
    });

/** The same for an entry set up by hand, which has none registered and may have a key in its settings. */
export const whyByHand =
  (auth: typeof McpManualAuth.Type) => (refusal: "refused" | "unpaid") => {
    if (refusal === "unpaid") {
      return say("check.server-unpaid");
    }
    if (auth === "none") {
      return say("check.server-refuses");
    }
    return say(
      auth === "oauth" ? "check.server-refused" : "check.server-key-refused"
    );
  };

export const mcpAccountsCheckLive = implement(mcpAccountsCheck, (input) =>
  Effect.gen(function* checkNow() {
    const byHand = "revision" in input;
    const server = byHand
      ? input.server
      : serverName((yield* mcpService(input.service)).id, input.label);
    (yield* EvlogLogger).set({ connect: { mcp_account: server } });
    const found = yield* inventory;
    if (Option.isNone(found.listed)) {
      return { checked: false };
    }
    const current = found.manual.get(server);
    if (byHand && current?.row.revision !== input.revision) {
      return yield* refused("changed");
    }
    const target = targetsOf(found).find(
      (each) =>
        each.server === server && "manual_server" in each.input === byHand
    );
    if (target?.askable !== true || target.seen.state !== "connected") {
      return { checked: false };
    }
    const kept = yield* look(target.seen);
    if ((kept?.wait_until ?? 0) > target.seen.at) {
      return { checked: false };
    }
    return { checked: (yield* askOnce(target)) === "asked" };
  })
);
