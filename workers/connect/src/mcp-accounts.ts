// Accounts of an MCP server whose accounts are entries iii's mcp-client keeps for connect
// (auth.type "mcp_client", declared by whoever runs the engine, owner mcp-client). The person adds
// one on the Connections page; connect asks mcp-client to keep the entry <service>-<label> for it,
// approves exactly that entry, by its name and fingerprint, once agent-guard denies agents its
// tools, and hands the page the sign-in's address. mcp-client keeps the session and every
// credential. Connect records the entry and any grant for its sign-in (mcp-account-records.ts) and
// never calls an mcp::* tool, a secrets::* function or configuration::*. Each step can stop and be
// tried again: a retry picks up from mcp-client's lists and the record, never puts a changed
// entry, never approves one. The page's rows are mcp-account-rows.ts.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { now, PublicUrl } from "./accounts.ts";
import type { McpEntry } from "./callees.ts";
import {
  McpAccountRefused,
  mcpAccountsAdd,
  mcpAccountsRemove,
  mcpAccountsSignIn,
  mcpAccountsSignOut,
} from "./contracts.ts";
import type { McpRemovalStep } from "./contracts.ts";
import {
  entryOf,
  findManaged,
  mcpAccounts,
  mcpService,
  resumeAccount,
  serviceIds,
} from "./mcp-account-records.ts";
import type {
  KeptMcpAccountRecord,
  McpService,
} from "./mcp-account-records.ts";
import {
  approve,
  guardAnswer,
  loginStart,
  managedList,
  put,
  refused,
  removeManaged,
  serversList,
  signOut,
  validated,
} from "./mcp-client-calls.ts";
import { clearGrant, withoutGrant } from "./mcp-grant-state.ts";
import { guardCovers, guardGlob } from "./mcp-guard.ts";
import { labelFits, nameCollides, serverName, stateOf } from "./mcp-names.ts";
import { mayRedirect, originOf } from "./redirects.ts";
import { mayStart } from "./start-service.ts";

/** The address the person signs an entry in at: only at the server's own origin or one declared. */
const signInAddress = Effect.fn("connect.mcpSignInAddress")(
  function* signInAddress(
    service: McpService,
    server: string,
    record: KeptMcpAccountRecord | undefined
  ) {
    const url = yield* loginStart(server);
    const base = yield* (yield* PublicUrl).get;
    const allowed = [
      originOf(service.auth.url),
      ...(service.auth.sign_in_origins ?? []),
    ].filter((origin) => origin !== undefined);
    if (!mayRedirect(url, allowed, base)) {
      return yield* refused("sign_in_unavailable");
    }
    yield* resumeAccount(record);
    return url;
  }
);

/** Approve nothing until agent-guard denies agents every tool of this service's entries. */
export const guarded = Effect.fn("connect.mcpGuarded")(function* guarded(
  service: string
) {
  const answer = yield* guardAnswer;
  const gap = Option.match(answer, {
    onNone: () => Option.some({ glob: guardGlob(service) }),
    onSome: (status) => guardCovers(status, service),
  });
  if (Option.isSome(gap)) {
    return yield* new McpAccountRefused({
      code: "guard_missing",
      guard_glob: gap.value.glob,
    });
  }
});

/** The record of an account connect added, written once; a record already there must match. */
const recorded = Effect.fn("connect.mcpRecorded")(function* recorded(
  wanted: KeptMcpAccountRecord
) {
  if (yield* mcpAccounts.create(wanted.server, wanted)) {
    return;
  }
  const kept = yield* mcpAccounts.get(wanted.server);
  const same =
    Option.isSome(kept) &&
    kept.value.service === wanted.service &&
    kept.value.url === wanted.url &&
    kept.value.fingerprint === wanted.fingerprint;
  if (!same) {
    return yield* refused("changed");
  }
});

/** The name an account would have, once its label fits and no other service could claim it. */
const nameFor = Effect.fn("connect.mcpNameFor")(function* nameFor(
  service: McpService,
  label: string
) {
  if (!labelFits(service.id, label)) {
    return yield* refused("label_invalid");
  }
  const server = serverName(service.id, label);
  if (nameCollides(server, service.id, yield* serviceIds)) {
    return yield* refused("label_taken");
  }
  return server;
});

/**
 * What is there already for an account about to be added: connect's record of it, which must be
 * for this service at its address now, and what mcp-client keeps for connect under its name. An
 * entry of that name set up by hand is the person's own; one connect added that is connected
 * already is taken.
 */
const before = Effect.fn("connect.mcpBefore")(function* before(
  service: McpService,
  server: string,
  entry: typeof McpEntry.Type
) {
  const record = yield* mcpAccounts.get(server);
  if (
    Option.isSome(record) &&
    (record.value.service !== service.id || record.value.url !== entry.url)
  ) {
    return yield* refused("changed");
  }
  const listed = yield* serversList;
  const mine = findManaged(yield* managedList, server);
  if (mine?.conflict === true || (mine === undefined && listed.has(server))) {
    return yield* refused("set_up_by_hand");
  }
  if (mine !== undefined && listed.get(server) === "ready") {
    return yield* refused("label_taken");
  }
  return { mine, record: Option.getOrUndefined(record) };
});

/** That mcp-client still keeps exactly this entry for connect, with nothing hand-made on its name. */
const stillKept = Effect.fn("connect.mcpStillKept")(function* stillKept(
  server: string,
  fingerprint: string
) {
  const kept = findManaged(yield* managedList, server);
  if (kept?.conflict === true) {
    return yield* refused("set_up_by_hand");
  }
  if (kept?.fingerprint !== fingerprint) {
    return yield* refused("changed");
  }
});

export const mcpAccountsAddLive = implement(mcpAccountsAdd, (input) =>
  Effect.gen(function* addAccount() {
    const log = yield* EvlogLogger;
    const service = yield* mcpService(input.service);
    yield* mayStart(service);
    log.set({ connect: { mcp_account: input.label, service: service.id } });
    const server = yield* nameFor(service, input.label);
    const entry = entryOf(service);
    const { mine, record } = yield* before(service, server, entry);
    const fingerprint = yield* validated(server, entry);
    // A retry never moves an account to another entry: what was added is what is approved.
    if (
      (record !== undefined && record.fingerprint !== fingerprint) ||
      (mine !== undefined && mine.fingerprint !== fingerprint)
    ) {
      return yield* refused("changed");
    }
    yield* guarded(service.id);
    yield* put(server, entry, fingerprint);
    log.set({ connect: { mcp_step: "put" } });
    yield* recorded({
      fingerprint,
      label: input.label,
      server,
      service: service.id,
      url: entry.url,
      written_at: record?.written_at ?? (yield* now),
    });
    yield* stillKept(server, fingerprint);
    yield* approve(server, fingerprint);
    log.set({ connect: { mcp_step: "approved" } });
    const url = yield* signInAddress(service, server, record);
    return { authorize_url: url, label: input.label };
  })
);

/** Check ownership again on every action. A local record can outlive the managed entry. */
export const owned = Effect.fn("connect.mcpOwned")(function* owned(
  service: McpService,
  label: string,
  action: "sign_in" | "sign_out" | "remove" | "grant"
) {
  const server = yield* nameFor(service, label);
  const record = Option.getOrUndefined(yield* mcpAccounts.get(server));
  if (
    record !== undefined &&
    (record.service !== service.id || record.url !== service.auth.url)
  ) {
    return yield* refused("changed");
  }
  const listed = yield* serversList;
  const mine = findManaged(yield* managedList, server);
  if (mine === undefined) {
    if (record === undefined) {
      return yield* refused("not_connects");
    }
    if (listed.has(server)) {
      return yield* refused("set_up_by_hand");
    }
    // The previous removal may have stopped before confirming the entry was gone.
    if (action === "remove") {
      return { server, mine };
    }
    return yield* refused("not_connects");
  }
  if (mine.conflict) {
    return yield* refused("set_up_by_hand");
  }
  // A put can succeed before the local write. Check that entry against the current declaration.
  const fingerprint =
    record?.fingerprint ?? (yield* validated(server, entryOf(service)));
  if (mine.fingerprint !== fingerprint) {
    return yield* refused("changed");
  }
  return { server, mine, record };
});

export const mcpAccountsSignInLive = implement(mcpAccountsSignIn, (input) =>
  Effect.gen(function* signInAgain() {
    const log = yield* EvlogLogger;
    const service = yield* mcpService(input.service);
    yield* mayStart(service);
    log.set({ connect: { mcp_account: input.label, service: service.id } });
    const { server, record } = yield* owned(service, input.label, "sign_in");
    yield* guarded(service.id);
    return { authorize_url: yield* signInAddress(service, server, record) };
  })
);

export const mcpAccountsSignOutLive = implement(mcpAccountsSignOut, (input) =>
  Effect.gen(function* signOutAccount() {
    const log = yield* EvlogLogger;
    const service = yield* mcpService(input.service);
    log.set({ connect: { mcp_account: input.label, service: service.id } });
    const record = yield* owned(service, input.label, "sign_out");
    const result = yield* Effect.result(signOut(record.server));
    yield* clearGrant(record.server);
    return { state: stateOf(yield* Effect.fromResult(result)) };
  })
);

/** Says on the record where a removal stopped, and refuses with that step. */
const incomplete = Effect.fn("connect.mcpIncomplete")(function* incomplete(
  server: string,
  step: McpRemovalStep,
  code: McpAccountRefused["code"] = "removal_incomplete"
) {
  yield* mcpAccounts.modify(server, (kept) =>
    Option.some({ ...withoutGrant(kept), removing: step })
  );
  return yield* refused(code, step);
});

/** Whether neither of mcp-client's lists names the entry any more; false when one cannot say. */
const gone = (server: string) =>
  Effect.all([serversList, managedList]).pipe(
    Effect.map(
      ([listed, managed]) =>
        !listed.has(server) && findManaged(managed, server) === undefined
    ),
    // Swallowed on purpose: a list that did not answer is a removal not confirmed, said as one.
    Effect.orElseSucceed(() => false)
  );

export const mcpAccountsRemoveLive = implement(mcpAccountsRemove, (input) =>
  Effect.gen(function* removeAccount() {
    const log = yield* EvlogLogger;
    const service = yield* mcpService(input.service);
    log.set({ connect: { mcp_account: input.label, service: service.id } });
    const { server, mine } = yield* owned(service, input.label, "remove");
    // An entry mcp-client no longer keeps was removed by an earlier try: only confirming is left.
    if (mine !== undefined) {
      const signedOut = yield* signOut(server).pipe(Effect.option);
      if (Option.isNone(signedOut)) {
        return yield* incomplete(server, "sign_out");
      }
      yield* clearGrant(server);
      log.set({ connect: { mcp_step: "signed_out" } });
      yield* removeManaged(server, mine.fingerprint).pipe(
        Effect.catchTag("McpAccountRefused", ({ code }) =>
          incomplete(server, "remove", code)
        )
      );
    }
    if (!(yield* gone(server))) {
      return yield* incomplete(server, "confirm");
    }
    yield* mcpAccounts.remove(server);
    log.set({ connect: { mcp_step: "removed" } });
    return { removed: true as const };
  })
);
