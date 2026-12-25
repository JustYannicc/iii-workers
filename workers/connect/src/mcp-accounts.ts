// Accounts of an MCP server whose accounts are entries iii's mcp-client keeps for connect
// (auth.type "mcp_client", declared by whoever runs the engine, owner mcp-client). The person adds
// one on the Connections page; connect asks mcp-client to keep the entry <service>-<label> for it,
// approves exactly that entry, by its name and fingerprint, once agent-guard holds agents back
// from its tools, and hands the page the sign-in's address. mcp-client keeps the session and every
// credential. Connect records the entry and any grant for its sign-in (mcp-account-records.ts) and
// never calls an mcp::* tool, a secrets::* function or configuration::*. Each step can stop and be
// tried again. Only an operator template change can replace a stale sign-in.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { PublicUrl } from "./accounts.ts";
import { Attempts } from "./attempts.ts";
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
  interruptedPut,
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
  keepAccount,
  markReplacement,
  prepareSignIn,
} from "./mcp-account-write.ts";
import type { Starting } from "./mcp-account-write.ts";
import { mcpForget } from "./mcp-checks.ts";
import {
  approve,
  guardAnswer,
  managedList,
  managedSnapshot,
  put,
  refused,
  removeManaged,
  serversList,
  signOut,
  validated,
} from "./mcp-client-calls.ts";
import {
  clearGrant,
  currentForGrant,
  withoutGrant,
} from "./mcp-grant-state.ts";
import { guardCovers, guardGlob } from "./mcp-guard.ts";
import { labelFits, nameCollides, serverName, stateOf } from "./mcp-names.ts";
import { matchesSignIn, templateProblem } from "./mcp-oauth.ts";
import { loginWithReturn } from "./mcp-way-back.ts";
import { mayRedirect, originOf } from "./redirects.ts";
import { mayStart } from "./start-service.ts";

/** The address the person signs an entry in at: only at the server's own origin or one declared. */
const signInAddress = Effect.fn("connect.mcpSignInAddress")(
  function* signInAddress(
    service: McpService,
    server: string,
    record: KeptMcpAccountRecord | undefined,
    input: typeof mcpAccountsAdd.input.Type
  ) {
    const { attempt, url } = yield* loginWithReturn(service, server, input);
    const base = yield* (yield* PublicUrl).get;
    const allowed = [
      originOf(service.auth.url),
      ...(service.auth.sign_in_origins ?? []),
    ].filter((origin) => origin !== undefined);
    if (!mayRedirect(url, allowed, base) || !matchesSignIn(url, service.auth)) {
      yield* (yield* Attempts).forget(attempt);
      return yield* refused("sign_in_unavailable");
    }
    yield* resumeAccount(record);
    return { attempt, authorize_url: url };
  }
);

/** Approve nothing until agent-guard holds agents back from this service's entries (mcp-guard.ts). */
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

/** Adding and reconnecting both check the active guard before any write or sign-in. */
const start = Effect.fn("connect.mcpStart")(function* start(
  input: typeof mcpAccountsAdd.input.Type,
  how: Starting
) {
  const log = yield* EvlogLogger;
  const service = yield* mcpService(input.service);
  yield* mayStart(service);
  log.set({ connect: { mcp_account: input.label, service: service.id } });
  const server = yield* nameFor(service, input.label);
  const prepared = yield* prepareSignIn(service, server, how);
  yield* guarded(service.id);
  let { record } = prepared;
  if (prepared.write) {
    const marked = yield* markReplacement(prepared);
    const { created } = yield* put(server, marked.entry, marked.fingerprint);
    // Another page's add came first since the lists were read: the account is that one's.
    if (how === "new" && !created) {
      return yield* refused("label_taken");
    }
    log.set({ connect: { mcp_step: "put" } });
    record = yield* keepAccount(service.id, input.label, server, marked);
    yield* approve(server, prepared.fingerprint);
    log.set({ connect: { mcp_step: "approved" } });
  }
  return yield* signInAddress(service, server, record, input);
});

export const mcpAccountsAddLive = implement(mcpAccountsAdd, (input) =>
  start(input, input.resume === true ? "resume" : "new").pipe(
    Effect.map((started) => ({ ...started, label: input.label }))
  )
);

export const mcpAccountsSignInLive = implement(mcpAccountsSignIn, (input) =>
  start(input, "again")
);

/** A bad record is never treated as an interrupted add with no local record. */
const recordFor = Effect.fn("connect.mcpRecordFor")(function* recordFor(
  service: McpService,
  server: string,
  label: string
) {
  const saved = yield* mcpAccounts.read(server);
  if (saved._tag === "unreadable") {
    return yield* refused("cant_check");
  }
  const record = saved._tag === "present" ? saved.value : undefined;
  if (
    record !== undefined &&
    (record.service !== service.id ||
      record.url !== service.auth.url ||
      record.server !== server ||
      record.label !== label)
  ) {
    return yield* refused("changed");
  }
  return record;
});

/** Check ownership again on every action. A local record can outlive the managed entry. */
export const owned = Effect.fn("connect.mcpOwned")(function* owned(
  service: McpService,
  label: string,
  action: "sign_out" | "remove" | "grant"
) {
  const server = yield* nameFor(service, label);
  const record = yield* recordFor(service, server, label);
  const listed = yield* serversList;
  const snapshot = yield* managedSnapshot;
  const { servers, templates } = snapshot;
  const mine = findManaged(servers, server);
  if (mine === undefined) {
    if (record === undefined) {
      return yield* refused("not_connects");
    }
    if (listed.has(server)) {
      return yield* refused("set_up_by_hand");
    }
    // The previous removal may have stopped before confirming the entry was gone.
    if (action === "remove") {
      return { server, mine, record };
    }
    return yield* refused("not_connects");
  }
  if (mine.conflict) {
    return yield* refused("set_up_by_hand");
  }
  if (
    action === "grant" &&
    (record === undefined ||
      listed.get(server) !== "ready" ||
      !currentForGrant(service, record, snapshot))
  ) {
    return yield* refused("changed");
  }
  // A stale first put or a known unfinished replacement can only be removed.
  if (interruptedPut(record, mine)) {
    if (
      action !== "remove" ||
      templates === undefined ||
      templateProblem(service.id, entryOf(service), templates) !== undefined
    ) {
      return yield* refused("changed");
    }
    return { server, mine, record };
  }
  // A put can succeed before the local write. Check that entry against the current declaration.
  const fingerprint =
    record?.fingerprint ?? (yield* validated(server, entryOf(service)));
  if (mine.fingerprint !== fingerprint) {
    return yield* refused("changed");
  }
  return { server, mine, record };
});

export const mcpAccountsSignOutLive = implement(mcpAccountsSignOut, (input) =>
  Effect.gen(function* signOutAccount() {
    const log = yield* EvlogLogger;
    const service = yield* mcpService(input.service);
    log.set({ connect: { mcp_account: input.label, service: service.id } });
    const record = yield* owned(service, input.label, "sign_out");
    const result = yield* Effect.result(signOut(record.server));
    yield* clearGrant(record.server);
    yield* mcpForget(record.server);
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
    const { server, mine, record } = yield* owned(
      service,
      input.label,
      "remove"
    );
    // An entry mcp-client no longer keeps was removed by an earlier try: only confirming is left.
    if (mine !== undefined) {
      // A stale entry is no longer served. managed::remove clears its saved session.
      if (mine.stale !== true) {
        const signedOut = yield* signOut(server).pipe(Effect.option);
        if (Option.isNone(signedOut)) {
          return yield* incomplete(server, "sign_out");
        }
        log.set({ connect: { mcp_step: "signed_out" } });
      }
      yield* clearGrant(server);
      yield* removeManaged(server, mine.fingerprint).pipe(
        Effect.catchTag("McpAccountRefused", ({ code }) =>
          incomplete(server, "remove", code)
        )
      );
    }
    if (!(yield* gone(server))) {
      return yield* incomplete(server, "confirm");
    }
    if (record !== undefined) {
      yield* mcpAccounts.remove(server);
    }
    yield* mcpForget(server);
    log.set({ connect: { mcp_step: "removed" } });
    return { removed: true as const };
  })
);
