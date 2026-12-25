// Which website tab a read can finish. Account checks have a time, tab
// outcomes have an id, and the two can change independently.
import type { AccountRecord } from "./accounts.ts";
import type { WebState } from "./callees.ts";

// Only a wait Connect has seen can finish with the same message twice in a row. Each is kept
// with web-sessions' time when it started: an answer read before then cannot finish it.
const signingIn = new Map<
  string,
  { since: string | undefined; tab: string | undefined }
>();

/** A sign-in started for `record`: the next newer answer finishes it, even with the same reason. */
export const awaitSignIn = (record: {
  readonly account_id?: string | undefined;
  readonly web_checked_at?: string | undefined;
  readonly tab?: string | undefined;
}) => {
  const id = record.account_id;
  if (id === undefined) {
    return;
  }
  // Two signs of one start (its answer and a list read) keep the later time.
  const held = signingIn.get(id);
  signingIn.set(id, {
    since:
      held?.since !== undefined &&
      (record.web_checked_at === undefined ||
        held.since > record.web_checked_at)
        ? held.since
        : record.web_checked_at,
    tab: record.tab ?? held?.tab,
  });
};

/** Waits no more for this sign-in of the account; for one started since, as before. */
export const forgetWait = (accountId: string, signIn: string) => {
  const held = signingIn.get(accountId);
  if (held?.tab === undefined || held.tab === signIn) {
    signingIn.delete(accountId);
  }
};

const beforeWait = (id: string | undefined, checked: string) => {
  const since = id === undefined ? undefined : signingIn.get(id)?.since;
  return since !== undefined && checked <= since;
};

const waitingTab = (record: AccountRecord) => {
  const id = record.account_id;
  return (
    record.web_pending ??
    (id === undefined ? undefined : signingIn.get(id)?.tab)
  );
};

export type PendingBeforeRead = ReadonlyMap<
  string,
  AccountRecord["web_pending"]
>;

// The saved marker outlives Connect. A direct start is known only from the
// keeper's list. Capture both before reading so an old answer cannot retire a new wait.
export const pendingBeforeRead = (
  accounts: readonly AccountRecord[]
): PendingBeforeRead => {
  const pending = new Map<string, AccountRecord["web_pending"]>();
  for (const record of accounts) {
    const tab = waitingTab(record);
    if (record.account_id !== undefined && record.status === "connected") {
      pending.set(record.account_id, tab);
    }
  }
  return pending;
};

// A failed reconnect has its own result, even if the keeper's last successful
// check was newer than Connect knew when it started waiting.
const failedReconnect = (state: WebState, stored: AccountRecord) => {
  const tab = waitingTab(stored);
  return (
    state.state === "connected" &&
    state.sign_ins?.some(
      (result) => result.id === tab && result.state === "needs_person"
    ) === true
  );
};

// A single list read may carry both a failed tab and a later successful check.
const newerCheck = (state: WebState, stored: AccountRecord) =>
  state.checked_at !== undefined &&
  (stored.web_checked_at === undefined ||
    state.checked_at > stored.web_checked_at) &&
  !beforeWait(stored.account_id, state.checked_at);

type CheckedState = WebState & {
  readonly interrupted?: {
    readonly id: string;
    readonly tab: AccountRecord["web_pending"];
  };
};

// Older keepers lost the previous status when opening a tab. A row still
// signing in with no live tab refuses ordinary calls until checked again.
const interruptedSignIn = (
  state: WebState,
  stored: AccountRecord,
  pending?: PendingBeforeRead
): CheckedState | undefined => {
  const id = stored.account_id;
  const tab = waitingTab(stored);
  if (
    id === undefined ||
    pending?.has(id) !== true ||
    pending.get(id) !== tab
  ) {
    return undefined;
  }
  const why = "sign_in_incomplete";
  const results = state.sign_ins ?? [];
  return {
    ...state,
    interrupted: { id, tab },
    state: "needs_person",
    why,
    sign_ins:
      tab !== undefined &&
      tab !== true &&
      !results.some((result) => result.id === tab)
        ? [...results, { id: tab, state: "needs_person", why }]
        : results,
  };
};

// A restart can lose a completed tab result before Connect reads it. Only
// retire the same wait observed before the read, never a later opening.
export const recoverWait = (
  state: WebState,
  stored: AccountRecord,
  pending?: PendingBeforeRead
): CheckedState | undefined => {
  if (state.state === "signing_in" && state.active_sign_in === null) {
    return interruptedSignIn(state, stored, pending);
  }
  const tab = waitingTab(stored);
  if (
    state.state !== "connected" ||
    state.active_sign_in !== null ||
    tab === undefined ||
    tab === true ||
    stored.account_id === undefined ||
    pending?.get(stored.account_id) !== tab ||
    newerCheck(state, stored) ||
    state.sign_ins?.some((result) => result.id === tab) === true
  ) {
    return state;
  }
  return {
    ...state,
    sign_ins: [
      ...(state.sign_ins ?? []),
      { id: tab, state: "needs_person", why: "sign_in_incomplete" },
    ],
  };
};

// Otherwise a pending reconnect needs a result newer than both the saved check and
// any later check the keeper reported while opening the tab.
export const older = (state: CheckedState, stored: AccountRecord) => {
  const checked = state.checked_at;
  const saved = stored.web_checked_at;
  if (saved !== undefined && checked !== undefined && checked < saved) {
    return true;
  }
  if (state.interrupted !== undefined) {
    // Check again on each compare-and-set, including after a concurrent start.
    return (
      stored.account_id !== state.interrupted.id ||
      stored.status !== "connected" ||
      waitingTab(stored) !== state.interrupted.tab
    );
  }
  if (checked === undefined) {
    // Connect's own signed-out state for a missing account has no keeper time.
    return (
      stored.web_pending !== undefined &&
      stored.web_checked_at !== undefined &&
      state.state === "connected"
    );
  }
  return (
    stored.web_pending !== undefined &&
    state.state !== "signing_in" &&
    (checked === saved || beforeWait(stored.account_id, checked)) &&
    !failedReconnect(state, stored)
  );
};

/** Announce a change, or the end of a wait even when the answer is unchanged. */
export const shouldAnnounce = (
  before: AccountRecord,
  state: CheckedState,
  changed: boolean
) => {
  const id = before.account_id;
  if (state.interrupted !== undefined) {
    signingIn.delete(state.interrupted.id);
    return changed;
  }
  if (failedReconnect(state, before)) {
    const announce = before.status !== "connected" || newerCheck(state, before);
    if (id !== undefined) {
      signingIn.delete(id);
    }
    return announce;
  }
  if (id === undefined || !signingIn.has(id)) {
    return changed;
  }
  // A state without a time is connect's own (web-sessions no longer lists the account), never
  // a stale read of web-sessions', so it ends the wait.
  if (state.checked_at !== undefined && beforeWait(id, state.checked_at)) {
    return false;
  }
  signingIn.delete(id);
  return true;
};
