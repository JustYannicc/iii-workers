// List and action use the same fresh inventory. Nothing about a server's display name,
// URL or prefix can make it a managed account or authorize a write.
import { createHmac, randomBytes } from "node:crypto";

import { Clock, DateTime, Effect, Option, Schema } from "effect";
import { call, sayingChanges } from "iii-effect";

import { services } from "./accounts.ts";
import { mcpServersList } from "./callees.ts";
import {
  McpFingerprint,
  McpManualAccount,
  McpManualAuth,
  STOCK_READ_TIMEOUT_MS,
} from "./contracts.ts";
import type { McpAccountState, McpManualAction } from "./contracts.ts";
import { mcpAccounts } from "./mcp-account-records.ts";
import { guardAnswer, managedSnapshot } from "./mcp-client-calls.ts";
import { agentsMay, refusesUnnamed } from "./mcp-guard.ts";
import { serverName, stateOf } from "./mcp-names.ts";
import { registry } from "./mcp-server-records.ts";
import type { Registry } from "./mcp-server-records.ts";
import { holds, sameEntry } from "./mcp-server-rows.ts";
import { originOf } from "./redirects.ts";

type Server = (typeof mcpServersList.output.Type)["servers"][number];
type Guard = Effect.Success<typeof guardAnswer>;
type Account = typeof McpManualAccount.Type;

const validName = Schema.is(McpManualAccount.fields.server);
const validFingerprint = Schema.is(McpFingerprint);
const knownMethod = Schema.is(McpManualAuth);

// A restart invalidates open dialogs. The page never sees a reusable hash of private settings.
const revisionKey = randomBytes(32);
const revisionOf = (
  entry: Server,
  redirect: string | undefined,
  generation?: string
) =>
  createHmac("sha256", revisionKey)
    .update(
      JSON.stringify([
        entry.name,
        entry.fingerprint,
        entry.auth,
        entry.state,
        entry.since,
        entry.login?.pending,
        entry.approved,
        entry.manual,
        redirect,
        generation,
      ])
    )
    .digest("hex");

const methodOf = (entry: Server): Account["auth"] | undefined => {
  if (entry.transport !== "http") {
    return;
  }
  // One configured without a sign-in, whose server asks for one all the same.
  if (
    entry.auth === "none" &&
    (entry.state === "needs_login" || entry.login?.pending === true)
  ) {
    return "oauth";
  }
  return knownMethod(entry.auth) ? entry.auth : undefined;
};

// Accept a deny for every tool of this entry, a whole service prefix, or all MCP tools, and a guard
// that refuses what nobody named, as for the accounts connect adds.
const covered = (guard: Guard, server: string) =>
  Option.exists(
    guard,
    (answer) =>
      holds(answer, server) ||
      refusesUnnamed(answer) ||
      (answer.hooked &&
        answer.deny.some(
          (rule) =>
            rule === "mcp::*" ||
            rule === "mcp::*::*" ||
            rule === `mcp::${server}::*` ||
            (rule.startsWith("mcp::") &&
              rule.endsWith("-*::*") &&
              server.startsWith(rule.slice(5, -4)))
        ))
  );

const available = (
  entry: Server,
  auth: Account["auth"],
  guard: Guard,
  duplicate: boolean
): Pick<Account, "actions" | "blocked"> => {
  if (duplicate) {
    return { actions: [], blocked: "conflict" };
  }
  if (entry.manual !== true || !validFingerprint(entry.fingerprint)) {
    return { actions: [], blocked: "unsupported" };
  }
  const state = stateOf(entry.state);
  if (
    entry.approved !== true ||
    state === "disabled" ||
    state === "unapproved" ||
    state === "unknown"
  ) {
    return { actions: [] };
  }
  const actions: (typeof McpManualAction.Type)[] = [];
  const pending = entry.login?.pending === true;
  if (auth === "oauth" && (pending || entry.state !== "needs_login")) {
    actions.push("sign_out");
  }
  if (pending || state === "connecting") {
    return { actions };
  }
  if (!covered(guard, entry.name)) {
    return {
      actions,
      blocked: Option.isNone(guard) ? "cant_check" : "guard_missing",
    };
  }
  if (auth === "oauth" && state !== "config_error") {
    actions.push("sign_in");
  }
  if (auth !== "oauth" || state !== "sign_in_again") {
    actions.push("reconnect");
  }
  return { actions };
};

// Read again every minute by the checks (mcp-checks.ts), so a failure that lasts is said once.
const snapshot = managedSnapshot.pipe(
  sayingChanges("reading the accounts mcp-client keeps", { say: "kind" }),
  Effect.map((value) => ({ reach: "ready" as const, value })),
  Effect.catchTag("McpAccountRefused", ({ code }) =>
    Effect.succeed({
      reach:
        code === "unsupported" || code === "not_managing"
          ? code
          : ("cant_check" as const),
      value: undefined,
    })
  ),
  Effect.timeoutOption(STOCK_READ_TIMEOUT_MS),
  Effect.map(
    Option.getOrElse(() => ({ reach: "cant_check" as const, value: undefined }))
  )
);

interface Selection {
  readonly row: Account;
  /** Why it can't be acted on here, also where its row lacks nothing for it. */
  readonly held: Account["blocked"];
  readonly fingerprint: string | undefined;
  readonly origin: string | undefined;
}

interface Offer extends Pick<Selection, "held"> {
  readonly shown: Pick<Account, "actions" | "blocked">;
}

/** What the page may offer for an entry, and why it offers less than another account has. */
const offered = (
  entry: Server,
  auth: Account["auth"],
  guard: Guard,
  duplicate: boolean
): Offer => {
  if (entry.manual === false && !duplicate) {
    return { held: undefined, shown: { actions: [] } };
  }
  const now = available(entry, auth, guard, duplicate);
  // Nobody signs in to it, so that no sign-in can start here is nothing it lacks.
  const shown = auth === "none" && !duplicate ? { actions: now.actions } : now;
  return { held: now.blocked, shown };
};

/** What of an entry holds only while its name stands for it alone. */
const soleFields = (
  entry: Server,
  guard: Guard
): Pick<Account, "agents" | "owner" | "pending_until"> => {
  const agents = Option.isSome(guard)
    ? agentsMay(guard.value, entry.name)
    : undefined;
  // A time no date can hold is no time to read the list again at.
  const until =
    entry.login?.pending === true && entry.login.expires_at !== undefined
      ? Option.getOrUndefined(DateTime.make(entry.login.expires_at))
      : undefined;
  return {
    ...(agents !== undefined && { agents }),
    ...(entry.manual === false && { owner: "another_worker" as const }),
    ...(until !== undefined && {
      pending_until: DateTime.formatIso(until),
    }),
  };
};

const manualAccount = (
  entries: readonly Server[],
  guard: Guard,
  redirect: string | undefined,
  /** Whether an entry nobody set up by hand can only be another worker's. */
  anothers: boolean,
  book: Registry | undefined
): Selection | undefined => {
  const usable = entries.filter((item) => methodOf(item) !== undefined);
  const entry =
    usable.find(({ manual }) => manual !== false) ??
    (anothers ? usable[0] : undefined);
  const auth = entry && methodOf(entry);
  if (!entry || !auth) {
    return;
  }
  const duplicate = entries.length !== 1;
  const { held, shown } = offered(entry, auth, guard, duplicate);
  const active = book?.names[entry.name]?.active;
  const generation =
    active && sameEntry(entry, active) ? active.mark : undefined;
  const missingHold =
    generation !== undefined &&
    !Option.exists(guard, (value) => holds(value, entry.name));
  return {
    held: missingHold ? "guard_missing" : held,
    fingerprint: entry.fingerprint,
    origin: entry.target === undefined ? undefined : originOf(entry.target),
    row: {
      server: entry.name,
      auth,
      revision: revisionOf(entry, redirect, generation),
      approved: !duplicate && entry.approved === true,
      state: duplicate ? "unknown" : stateOf(entry.state),
      pending: !duplicate && entry.login?.pending === true,
      ...(!duplicate && soleFields(entry, guard)),
      ...shown,
      ...(missingHold && {
        blocked: "guard_missing" as const,
        actions: shown.actions.filter((action) => action === "sign_out"),
      }),
    },
  };
};

const serverInventory = call(
  mcpServersList,
  {},
  { timeout: STOCK_READ_TIMEOUT_MS }
).pipe(
  sayingChanges("reading mcp-client's servers", { say: "kind" }),
  Effect.map((view) => ({ view, absent: false })),
  Effect.catchTag("CallFailed", ({ code }) =>
    Effect.succeed({
      view: undefined,
      absent: code === "function_not_found",
    })
  ),
  Effect.timeoutOption(STOCK_READ_TIMEOUT_MS),
  Effect.map(Option.getOrElse(() => ({ view: undefined, absent: false })))
);

const partition = (
  view: typeof mcpServersList.output.Type | undefined,
  guard: Guard,
  book: Registry | undefined,
  fixed: ReadonlySet<string>,
  reserved: ReadonlySet<string>,
  /** Whether an entry nobody set up by hand, and not known as connect's, can only be another worker's. */
  isAnothers: (name: string) => boolean
) => {
  const states = new Map<string, string>();
  const conflicts = new Set<string>();
  const manual = new Map<string, Selection>();
  const grouped = Map.groupBy(view?.servers ?? [], ({ name }) => name);
  for (const [name, entries] of grouped) {
    if (!validName(name)) {
      continue;
    }
    const [first] = entries;
    if (!first) {
      continue;
    }
    if (reserved.has(name)) {
      states.set(name, first.state);
      if (entries.length !== 1 || first.manual === true) {
        conflicts.add(name);
      }
      continue;
    }
    // Older lists without transport or auth can still supply a declared row's status.
    if (first.transport === undefined && first.auth === undefined) {
      states.set(name, first.state);
      continue;
    }
    if (fixed.has(name)) {
      continue;
    }
    const account = manualAccount(
      entries,
      guard,
      view?.callback_url,
      isAnothers(name),
      book
    );
    if (account) {
      manual.set(name, account);
    }
  }
  // A name listed twice says nothing certain of either.
  const since = new Map(
    [...grouped].flatMap(([name, entries]) => {
      const [first] = entries;
      return entries.length === 1 && first?.since !== undefined
        ? [[name, first.since] as const]
        : [];
    })
  );
  return { states, conflicts, manual, since };
};

/** An entry as mcp-client lists it now: its state, and since when. */
export interface Seen {
  /** When it was read. */
  readonly at: number;
  /** Which read of the list saw it: a later one has a higher number. */
  readonly read: number;
  readonly server: string;
  readonly since: number | undefined;
  readonly state: McpAccountState;
}

let reads = 0;

/** One entry as mcp-client lists it now, and whether a sign-in to it is open; nothing when the list was not read. */
export const seenNow = Effect.fn("connect.mcpSeenNow")(function* seenNow(
  server: string
) {
  reads += 1;
  const read = reads;
  const { view } = yield* serverInventory;
  if (view === undefined) {
    return;
  }
  const [entry, another] = view.servers.filter(({ name }) => name === server);
  const seen: Seen = {
    at: yield* Clock.currentTimeMillis,
    read,
    server,
    // A name listed twice says nothing certain of either.
    since: another === undefined ? entry?.since : undefined,
    state: stateOf(entry?.state),
  };
  return {
    /** Whether a worker keeps it, connect or another: nobody set it up by hand. */
    kept: entry?.manual === false,
    pending: entry?.login?.pending === true,
    seen,
  };
});

export const inventory = Effect.gen(function* inventory() {
  reads += 1;
  const read = reads;
  const [listed, managed, guard, records, registered, saved] =
    yield* Effect.all(
      [
        serverInventory,
        snapshot,
        guardAnswer.pipe(
          Effect.timeoutOption(STOCK_READ_TIMEOUT_MS),
          Effect.map(Option.flatten)
        ),
        mcpAccounts.list,
        services.list,
        registry.pipe(
          sayingChanges("reading the MCP servers added here", { say: "kind" }),
          Effect.option
        ),
      ],
      { concurrency: "unbounded" }
    );
  const { view } = listed;
  const book = Option.getOrUndefined(saved);
  const fixed = new Set(
    registered.flatMap(({ auth }) => (auth.type === "mcp" ? [auth.server] : []))
  );
  const reserved = new Set(
    [...records, ...(managed.value?.servers ?? [])].map(({ server }) => server)
  );
  const { states, conflicts, manual, since } = partition(
    view,
    guard,
    book,
    fixed,
    reserved,
    // One of a service whose accounts connect adds is connect's, whoever it is not known to yet.
    (name) =>
      managed.reach !== "cant_check" &&
      !registered.some(
        ({ auth, id }) =>
          auth.type === "mcp_client" && name.startsWith(serverName(id, ""))
      )
  );
  const at = yield* Clock.currentTimeMillis;
  return {
    at,
    view,
    book,
    redirect: view?.callback_url,
    conflicts,
    guard,
    // With no MCP services or saved accounts, an absent optional client adds no setup task.
    absent:
      listed.absent &&
      managed.reach === "unsupported" &&
      reserved.size === 0 &&
      fixed.size === 0,
    listed:
      view === undefined
        ? Option.none<Map<string, string>>()
        : Option.some(states),
    manual,
    registered,
    reach: view === undefined ? ("cant_check" as const) : managed.reach,
    records,
    /** An entry in a state, as this read of the list saw it. */
    seen: (server: string, state: McpAccountState): Seen => ({
      at,
      read,
      server,
      since: since.get(server),
      state,
    }),
    snapshot: managed.value,
    /** The state an entry is listed in, set up by hand or not. */
    stateNow: (server: string) =>
      manual.get(server)?.row.state ?? stateOf(states.get(server)),
  };
});
