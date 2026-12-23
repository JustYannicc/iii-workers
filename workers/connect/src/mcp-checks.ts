// The real check of an MCP account: connect asks mcp-client to have the server list its tools for
// this very sign-in, which calls no tool and changes nothing, and keeps what came of it. A server
// that became ready listed its tools then, so mcp-client's own time of that is a proof as well.
// One account at a time and at most one scheduled check a minute, so accounts that connected
// together, as after a restart, are never all asked at once.
import { Clock, Effect, Option, Schema, Struct } from "effect";
import { withLogger } from "evlog/effect";
import { call, EvlogLogger, implement, raise } from "iii-effect";

import { mcpServersCheck } from "./callees.ts";
import { SECOND_NO_MS, SERVICE_WAITS } from "./check-retry.ts";
import { mcpAccountsChanged, mcpAccountsCheck } from "./contracts.ts";
import type { McpAccountState, McpProof } from "./contracts.ts";
import { mcpService } from "./mcp-account-records.ts";
import { refused } from "./mcp-client-calls.ts";
import { inventory } from "./mcp-inventory.ts";
import { serverName, stateOf } from "./mcp-names.ts";
import { collection } from "./records.ts";
import { nameOf, say } from "./said.ts";
import type { Said } from "./said.ts";
import { settings } from "./settings.ts";

/** What connect keeps of an account's checks, in milliseconds. */
const KeptCheck = Schema.Struct({
  // When connect last tried to have it asked, whether or not mcp-client did.
  asked_at: Schema.optionalKey(Schema.Finite),
  checked_at: Schema.optionalKey(Schema.Finite),
  first_no_at: Schema.optionalKey(Schema.Finite),
  proved_at: Schema.optionalKey(Schema.Finite),
  refusal: Schema.optionalKey(Schema.Literals(["refused", "unpaid"])),
  retry: Schema.optionalKey(
    Schema.Struct({ attempts: Schema.Int, next: Schema.Finite })
  ),
  server: Schema.String,
  // Since when mcp-client has not listed the entry.
  missing_since: Schema.optionalKey(Schema.Finite),
  // New sign-ins under way: since when, by the first, and until when the last can still end. Once the
  // account changes after the first began, what was known before may be another person's.
  signing_in: Schema.optionalKey(
    Schema.Struct({ since: Schema.Finite, until: Schema.Finite })
  ),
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

/** An entry as mcp-client lists it now: its state, and since when. */
export interface Seen {
  readonly since: number | undefined;
  readonly state: McpAccountState;
}

/** When the server last listed its tools for this sign-in, as far as anyone knows. */
const workedAt = (check: McpCheck | undefined, { since, state }: Seen) => {
  const times = [
    check?.proved_at,
    state === "connected" ? since : undefined,
  ].filter((time) => time !== undefined);
  return times.length === 0 ? undefined : Math.max(...times);
};

/**
 * The check as it still counts. An account that changed after a new sign-in began keeps nothing of
 * the one before, and one that connected again since it was last asked has worked since.
 */
const counting = (
  check: McpCheck | undefined,
  { since, state }: Seen
): McpCheck | undefined => {
  if (check === undefined || since === undefined) {
    return check;
  }
  const { server } = check;
  const { signing_in: signingIn } = check;
  if (signingIn !== undefined && since > signingIn.since) {
    // It may be the session before that connected again, while the person is still signing in: the
    // next change ends what is known too, until no sign-in can end any more.
    return { server, signing_in: { ...signingIn, since } };
  }
  const asked = Math.max(check.checked_at ?? 0, check.asked_at ?? 0);
  return state === "connected" && since > asked
    ? {
        ...Struct.pick(check, ["signing_in"]),
        proved_at: since,
        server,
      }
    : check;
};

/** What an account's row says of its proof; nothing while it needs a person or is not known. */
export const proofFields = (
  kept: McpCheck | undefined,
  seen: Seen,
  /** Why the server refuses the account, in connect's words. */
  why: (refusal: "refused" | "unpaid") => Said
): typeof McpProof.Type => {
  const check = counting(kept, seen);
  const worked = workedAt(check, seen);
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
  server: string,
  check: McpCheck | undefined,
  {
    outcome,
    retry_after_secs: wait,
  }: Pick<Outcome, "outcome" | "retry_after_secs">,
  at: number
): McpCheck => {
  if (outcome === "answered") {
    return {
      // The session asked may still be the one before a sign-in under way.
      ...Struct.pick(check ?? { server }, ["signing_in"]),
      checked_at: at,
      proved_at: at,
      server,
    };
  }
  const missed = {
    ...Struct.omit(check ?? { server }, ["retry", "wait_until"]),
    checked_at: at,
  };
  if (outcome === "unpaid") {
    return { ...missed, refusal: "unpaid" };
  }
  // One no can pass, so only a second counts, minutes after the first with nothing working between.
  if (outcome === "account_refused") {
    // One from later than now says that the clock was set back since.
    const before = check?.first_no_at;
    const first = before !== undefined && before <= at ? before : at;
    const second = first + SECOND_NO_MS;
    return at >= second
      ? { ...missed, first_no_at: first, refusal: "refused" }
      : { ...missed, first_no_at: first, retry: { attempts: 1, next: second } };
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
  const at = yield* Clock.currentTimeMillis;
  const kept = counting(
    Option.getOrUndefined(yield* mcpChecks.get(server)),
    seen
  );
  if (answer._tag === "Failure") {
    yield* mcpChecks.set(server, {
      ...(kept ?? { server }),
      asked_at: at,
      retry: again(kept, at),
    });
  } else if (answer.success.outcome === "sign_in_refused") {
    // mcp-client says so in the entry's state from now on.
    yield* mcpChecks.remove(server);
  } else {
    yield* mcpChecks.set(server, afterwards(server, kept, answer.success, at));
  }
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
  since,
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
          seen: {
            since: since.get(server),
            state: stateOf(states.get(server)),
          },
          server,
        })),
      ...[...manual.values()].flatMap(({ fingerprint, row }) =>
        fingerprint === undefined || !row.approved
          ? []
          : [
              {
                askable: reach === "ready",
                input: {
                  manual_fingerprint: fingerprint,
                  manual_server: row.server,
                },
                seen: { since: since.get(row.server), state: row.state },
                server: row.server,
              },
            ]
      ),
    ],
  });

/** A new sign-in began: once it changes the account, nothing known before it counts any more. */
export const mcpSigningIn = Effect.fn("connect.mcpSigningIn")(
  function* mcpSigningIn(server: string) {
    const at = yield* Clock.currentTimeMillis;
    const until = at + SIGN_IN_ENDS_MS;
    // Another try is no later start: the one before may have changed the account already.
    const marked = yield* mcpChecks.modify(server, (kept) =>
      Option.some({
        ...kept,
        signing_in: { since: kept.signing_in?.since ?? at, until },
      })
    );
    if (Option.isNone(marked)) {
      yield* mcpChecks.create(server, {
        server,
        signing_in: { since: at, until },
      });
    }
  }
);

/** How soon a refused account is asked again: as every account of connect's (check.ts). */
const REFUSED_EVERY_MS = 3_600_000;

/** When an account is asked next by itself. */
const nextAt = (
  check: McpCheck | undefined,
  seen: Seen,
  everyMs: number,
  at: number
) => {
  const last = Math.max(workedAt(check, seen) ?? 0, check?.checked_at ?? 0);
  const next =
    check?.retry?.next ??
    last +
      (check?.refusal === undefined
        ? everyMs
        : Math.min(everyMs, REFUSED_EVERY_MS));
  // Further away than any pause it is given: the clock was set back since.
  return next - at > Math.max(everyMs, LONGEST_WAIT_MS) ? at : next;
};

/** Forgets what is kept of accounts that are signed out, or gone for a day. */
const forgetOver = Effect.fn("connect.mcpForget")(function* forgetOver(
  { listed, manual, records }: Effect.Success<typeof inventory>,
  kept: readonly McpCheck[],
  at: number
) {
  const states = Option.getOrElse(listed, () => new Map<string, string>());
  const stateNow = (server: string) =>
    manual.get(server)?.row.state ?? stateOf(states.get(server));
  const ours = new Set(records.map(({ server }) => server));
  for (const { missing_since: missing, server } of kept) {
    const state = stateNow(server);
    const listedNow = state !== "not_listed" || ours.has(server);
    if (
      OVER.has(state) ||
      (!listedNow && missing !== undefined && at - missing >= GONE_AFTER_MS)
    ) {
      yield* mcpChecks.remove(server);
    } else if (listedNow === (missing !== undefined)) {
      yield* mcpChecks.modify(server, (stored) =>
        Option.some(
          listedNow
            ? Struct.omit(stored, ["missing_since"])
            : { ...stored, missing_since: at }
        )
      );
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
  const checks = yield* mcpChecks.list;
  const at = yield* Clock.currentTimeMillis;
  yield* forgetOver(found, checks, at);
  const kept = new Map(checks.map((check) => [check.server, check] as const));
  const everyMs = (yield* settings.get).check_every_hours * 3_600_000;
  const due: { readonly next: number; readonly target: Target }[] = [];
  for (const { row } of found.manual.values()) {
    // Begun on mcp-client's own page.
    if (row.pending && kept.get(row.server)?.signing_in === undefined) {
      yield* mcpSigningIn(row.server);
    }
  }
  for (const target of targetsOf(found)) {
    const { askable, seen, server } = target;
    const signingIn = kept.get(server)?.signing_in;
    // It came to nothing: the account is as it was before.
    if (
      signingIn !== undefined &&
      at >= signingIn.until &&
      (seen.since ?? at) <= signingIn.since
    ) {
      yield* mcpChecks.modify(server, (stored) =>
        Option.some(Struct.omit(stored, ["signing_in"]))
      );
    }
    if (seen.state === "connected") {
      const before = kept.get(server);
      const check = counting(before, seen);
      const worked = workedAt(check, seen);
      if (worked !== undefined && worked !== before?.proved_at) {
        yield* mcpChecks.modify(server, (stored) =>
          Option.some({
            ...(counting(stored, seen) ?? stored),
            proved_at: worked,
          })
        );
        yield* mcpChecks.create(server, { proved_at: worked, server });
      }
      const next = nextAt(check, seen, everyMs, at);
      if (askable && next <= at) {
        due.push({ next, target });
      }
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
    say(refusal === "unpaid" ? "check.unpaid" : "check.refused", {
      service: nameOf(service),
    });

/** The same for an entry set up by hand, which has none registered. */
export const whyByHand = (refusal: "refused" | "unpaid") =>
  say(refusal === "unpaid" ? "check.server-unpaid" : "check.server-refused");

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
    const kept = Option.getOrUndefined(yield* mcpChecks.get(server));
    if ((kept?.wait_until ?? 0) > (yield* Clock.currentTimeMillis)) {
      return { checked: false };
    }
    return { checked: (yield* askOnce(target)) === "asked" };
  })
);
