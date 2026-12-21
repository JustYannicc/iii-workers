// The first row of the Connections page: where the person's keys are kept and whether that works,
// in his words. The words are worked out here from connect::keeper::status's answer, with no
// React, so tests read them directly; the read and Check now are the atoms at the end.
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { action, changes, consoleRuntime } from "iii-effect-ui";
import { call } from "iii-effect/client";

import {
  accountChanged,
  keeperSettingsChanged,
  keeperStatus,
  stepsWorkersChanged,
  storeChanged,
} from "../../src/contracts.ts";

export type KeeperAnswer = typeof keeperStatus.output.Type;
type Reason = NonNullable<KeeperAnswer["reason"]>;

/** The row's tag, in the kit's tones. */
export interface KeeperTag {
  readonly text: string;
  readonly tone: "good" | "neutral" | "warning";
}

/** What the row shows. */
export interface KeeperRow {
  /** The row's title. */
  readonly title: string;
  /** The service whose logo the row wears, when it is 1Password. */
  readonly logo: "onepassword" | null;
  readonly tag: KeeperTag;
  /** What the person reads first: one or two sentences. */
  readonly line: string;
  /** Where its access comes from, with the page about it, when the keeper is 1Password. */
  readonly access: { readonly text: string; readonly href: string } | null;
  /** The keys still kept on the server itself, when 1Password keeps new ones and some are. */
  readonly older: string | null;
}

/** 1Password's page about the access it is set up with. */
export const SERVICE_ACCOUNTS_URL =
  "https://developer.1password.com/docs/service-accounts/";

export const KEEPER_TITLE = "Where your keys are kept";
export const ONEPASSWORD_TITLE = "1Password";

/** Why 1Password needs him, one plain sentence per reason. */
export const NEEDS_ATTENTION_WORDS: Readonly<
  Record<Exclude<Reason, "rate_limited" | "unreachable">, string>
> = {
  auth_failed: "1Password turned down its access.",
  permission_denied: "Its access isn't allowed into the vault chosen for it.",
  token_file_exposed:
    "Its access sits in a file others on the server could read, so it isn't used.",
  token_missing: "Its access isn't set up yet.",
  vault_ambiguous: "More than one vault has the name chosen for it.",
  vault_not_found: "1Password can't find the vault chosen for it.",
  vault_not_set: "No vault is chosen for it yet.",
};

/** What a key kept there does while 1Password needs him. */
export const UNTIL_FIXED = "Until then, keys can't be added or read there.";

export const WORKING = "Your 1Password vault is available.";
export const NOT_IN_USE =
  "1Password answers, but new keys aren't kept there yet. Keeping them there is turned on from the server, not here.";
export const ON_SERVER = "Keys you add are kept on this server itself.";
export const ELSEWHERE =
  "Keys you add are kept somewhere this page can't check.";
export const NOT_KNOWN =
  "This page couldn't find out where your keys are kept.";
export const RATE_LIMITED =
  "1Password is turning requests away for a while, so it can't be checked now. Try again later.";
export const UNREACHABLE =
  "1Password can't be reached right now, so it can't be checked.";
export const NOT_ANSWERING =
  "The part of this server that reaches 1Password isn't answering, so it can't be checked.";
/** What the row says when neither the read nor a check answered. */
export const NOT_READ = "Couldn't check where your keys are kept. Try again.";
/** What the row adds when the last Check now did not go through. */
export const CHECK_FAILED = "The last check didn't go through. Try again.";
export const ACCESS_FROM = "Its own access is set up on the server, not here.";

const TAGS: Readonly<Record<KeeperAnswer["state"], KeeperTag>> = {
  cant_check: { text: "Can't check", tone: "neutral" },
  needs_attention: { text: "Needs attention", tone: "warning" },
  not_in_use: { text: "Not in use", tone: "neutral" },
  working: { text: "Working", tone: "good" },
};

/** How many keys there are, as a sentence's subject. */
const keys = (count: number) => (count === 1 ? "1 key" : `${count} keys`);

/** The keys still kept on the server itself while 1Password keeps new ones; none when there are none. */
export const olderLine = (count: number | undefined): string | null => {
  if (count === undefined || count === 0) {
    return null;
  }
  const them = count === 1 ? "it" : "them";
  const are = count === 1 ? "is" : "are";
  return `${keys(count)} ${are} still kept on this server itself. You can move ${them} into 1Password from the server.`;
};

/** What the row says about 1Password, by its state and reason. */
const onePasswordLine = (answer: KeeperAnswer): string => {
  const { reason, state } = answer;
  if (state === "working") {
    return WORKING;
  }
  if (reason === "rate_limited") {
    return RATE_LIMITED;
  }
  if (reason === "unreachable") {
    return UNREACHABLE;
  }
  if (reason === undefined) {
    return NOT_ANSWERING;
  }
  return `${NEEDS_ATTENTION_WORDS[reason]} ${UNTIL_FIXED}`;
};

/** The row's line, by where keys are kept. */
const lineOf = (answer: KeeperAnswer): string => {
  if (answer.keeper === "onepassword") {
    return onePasswordLine(answer);
  }
  if (answer.keeper === "server") {
    if (answer.state === "cant_check") {
      return "The server did not answer when checking your keys. Try again.";
    }
    return answer.state === "not_in_use" ? NOT_IN_USE : ON_SERVER;
  }
  return answer.keeper === "other" ? ELSEWHERE : NOT_KNOWN;
};

/** The row for an answer of connect::keeper::status. */
export const keeperRow = (answer: KeeperAnswer): KeeperRow => {
  const tag = TAGS[answer.state];
  if (answer.keeper === "onepassword") {
    return {
      access: { href: SERVICE_ACCOUNTS_URL, text: ACCESS_FROM },
      line: lineOf(answer),
      logo: "onepassword",
      older: olderLine(answer.kept_on_server),
      tag,
      title: ONEPASSWORD_TITLE,
    };
  }
  return {
    access: null,
    line: lineOf(answer),
    logo: null,
    older: null,
    tag,
    title: KEEPER_TITLE,
  };
};

// A plain read asks no keeper anything new; Check now may wait on one request to 1Password.
const READ = { timeout: "20 seconds" } as const;

const observed = consoleRuntime.atom(
  changes([
    accountChanged,
    storeChanged,
    keeperSettingsChanged,
    stepsWorkersChanged,
  ])
);

// Closing Settings may change an app without an observed keeper event. Refresh
// this marker on close too, so the earlier check stops overriding the listing.
const changed = Atom.make((get) => ({ event: get(observed) }));
const returned = consoleRuntime.atom(changes([]));
const refresh = Atom.make((get) => ({
  changed: get(changed),
  returned: get(returned),
}));
const ordinary = consoleRuntime.atom((get) => {
  get(refresh);
  return call(keeperStatus, {}, READ);
});

export const CHECK_NOW = { fresh: true } as const;
const checked = action(keeperStatus, READ);
const manual = Atom.make<Atom.Type<typeof refresh> | null>(null);

// Only a press calls the action. The next automatic refresh selects a plain
// read, even if no account or keeper setting changed in the meantime.
export const keeperRead = Atom.readable(
  (get) => {
    const current = get(manual) === get(refresh) ? get(checked) : get(ordinary);
    // Keep the last row visible while switching between the two reads.
    return current.waiting
      ? AsyncResult.waitingFrom(get.self<Atom.Type<typeof ordinary>>())
      : current;
  },
  (again) => {
    again(changed);
  }
);
export const keeperShown = keeperRead;
export const checkKeeper = Atom.writable(
  (get) => get(checked),
  (ctx, input: typeof CHECK_NOW) => {
    ctx.set(checked, input);
    ctx.set(manual, ctx.get(refresh));
  }
);
export const keeperChecking = Atom.make((get) => get(keeperRead).waiting);

// A cached answer cannot replace the last explicit check over the app listing.
// A keeper change invalidates the check, and a failed retry replaces it.
export const keeperFresh = Atom.make((get) => {
  if (get(manual)?.changed !== get(changed)) {
    return;
  }
  get.mount(keeperRead);
  return get(checked);
});
