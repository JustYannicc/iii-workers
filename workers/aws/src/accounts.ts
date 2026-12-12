// The sign-in's AWS accounts as a person sees them: listed from the portal, marked, with the
// default; and the one place a call's account and role are chosen.
import * as Effect from "effect/Effect";
import { call } from "iii-effect";

import { EMPTY, load, update } from "./choices.ts";
import type { Listed, Saved } from "./choices.ts";
import { onAccountsChanged } from "./contracts.ts";
import { listAccounts, listRoles } from "./portal.ts";
import { signInOf } from "./send.ts";
import { namedProduction, settings } from "./settings.ts";
import { ChooseTarget } from "./shapes.ts";
import type { AwsAccount, Ran } from "./shapes.ts";

/** The accounts with their production marks: a person's mark, else the name's words. */
export const marked = (saved: Saved, words: readonly string[]): AwsAccount[] =>
  saved.accounts.map((account) => ({
    ...account,
    production:
      saved.marks[account.account_id] ??
      namedProduction(account.account_name, words),
  }));

/** The sign-in, its accounts, the default and when they were listed: what pages and agents see. */
export const view = (signIn: string, saved: Saved) =>
  settings.get.pipe(
    Effect.map(({ production_words }) => ({
      accounts: marked(saved, production_words),
      default: saved.default ?? null,
      refreshed_at: saved.refreshed_at ?? null,
      sign_in: signIn,
    }))
  );

const idsOf = (list: readonly Listed[]) =>
  new Set(list.map((each) => each.account_id));

/** Accounts and roles assigned or taken away between two listings; nothing changed is undefined. */
const changes = (
  signIn: string,
  was: readonly Listed[],
  now: readonly Listed[]
) => {
  const wasIds = idsOf(was);
  const nowIds = idsOf(now);
  const roles = now.flatMap((account) => {
    const before = was.find((each) => each.account_id === account.account_id);
    if (before === undefined) {
      return [];
    }
    const added = account.roles.filter((role) => !before.roles.includes(role));
    const removed = before.roles.filter(
      (role) => !account.roles.includes(role)
    );
    return added.length + removed.length === 0
      ? []
      : [{ account_id: account.account_id, added, removed }];
  });
  const event = {
    accounts_added: [...nowIds].filter((id) => !wasIds.has(id)),
    accounts_removed: [...wasIds].filter((id) => !nowIds.has(id)),
    roles,
    sign_in: signIn,
  };
  return event.accounts_added.length +
    event.accounts_removed.length +
    roles.length ===
    0
    ? undefined
    : event;
};

/**
 * Save a change to the listing and raise aws::on-accounts-changed for what it changed. The change
 * is compared with the value the save was made against (state's compare-and-set), so two looks at
 * once raise it once. A first listing, or one of another sign-in under the name, raises nothing:
 * there is nothing to compare with.
 */
/** The most changes kept for raising later per sign-in. */
const MOST_KEPT = 50;

const saveAndTell = (
  signIn: string,
  identity: string | undefined,
  change: (before: Saved) => Saved
) =>
  Effect.gen(function* savingAndTelling() {
    // The change is worked out against the value the save is made against (compare-and-set), and
    // kept with the listing until it has been raised: at least once, while fewer than MOST_KEPT wait.
    const saved = yield* update(signIn, (before) => {
      const after = change(before);
      const comparable =
        before.refreshed_at !== undefined &&
        (identity === undefined || before.identity === identity);
      const changed = comparable
        ? changes(signIn, before.accounts, after.accounts)
        : undefined;
      // At most MOST_KEPT, the newest: while raising keeps failing, the oldest give way.
      // Pending changes stay with their own sign-in's listing, whoever saves.
      const unannounced = [
        ...(after.identity === before.identity
          ? (before.unannounced ?? [])
          : []),
        ...(changed === undefined ? [] : [changed]),
      ].slice(-MOST_KEPT);
      const { unannounced: _old, ...rest } = after;
      return unannounced.length === 0 ? rest : { ...rest, unannounced };
    });
    let left = saved;
    for (const event of saved.unannounced ?? []) {
      const raised = yield* call(onAccountsChanged, event).pipe(
        Effect.as(true),
        Effect.catch((error: { readonly message: string }) =>
          Effect.logWarning(
            `aws::on-accounts-changed was not raised; the next save raises it: ${error.message}`
          ).pipe(Effect.as(false))
        )
      );
      if (raised) {
        left = yield* update(signIn, (before) => {
          // Only the one raised: an identical change saved meanwhile is raised on its own.
          const pending = before.unannounced ?? [];
          const at = pending.findIndex(
            (each) => JSON.stringify(each) === JSON.stringify(event)
          );
          const rest = pending.filter((_each, index) => index !== at);
          const { unannounced: _old, ...others } = before;
          return rest.length === 0 ? others : { ...others, unannounced: rest };
        });
      }
    }
    return left;
  });

/** A sign-in: its name at connect, and who it is at AWS. */
interface Who {
  readonly name: string;
  readonly identity: string;
}

/**
 * Ask the portal again for every account and its roles, and save the listing. When the name now
 * belongs to another sign-in than the one the choices were made for, its marks and default are
 * dropped: they were someone else's choices about other accounts.
 */
/** How many times a refresh reads again when a newer listing was saved while it read. */
const MOST_READS = 3;

const refreshAs = (who: Who) =>
  Effect.gen(function* refreshing() {
    for (let read = 1; ; read += 1) {
      const started = new Date().toISOString();
      const { accounts } = yield* listAccounts(who.name);
      const listed: Listed[] = yield* Effect.all(
        accounts.map((each) =>
          listRoles(who.name, each.account_id).pipe(
            Effect.map((roles) => ({ ...each, roles }))
          )
        ),
        { concurrency: 4 }
      );
      const now = new Date().toISOString();
      let newer = false;
      const saved = yield* saveAndTell(who.name, who.identity, (before) => {
        const same =
          before.identity === undefined || before.identity === who.identity;
        // A listing written after this read began (a role correction, another refresh) is newer
        // than it: keep that one, and read again.
        newer =
          same &&
          before.changed_at !== undefined &&
          before.changed_at > started;
        return newer
          ? before
          : {
              ...(same ? before : EMPTY),
              accounts: listed,
              changed_at: now,
              identity: who.identity,
              refreshed_at: now,
            };
      });
      if (!newer || read >= MOST_READS) {
        return { saved, signIn: who.name };
      }
    }
  });

/** Ask the portal again for every account and its roles, and save the listing. */
export const refresh = (account: string | undefined) =>
  signInOf(account).pipe(Effect.flatMap(refreshAs));

/**
 * What is saved for the sign-in, listed from the portal first when nothing is yet, or when it was
 * saved for another sign-in under the same name.
 */
export const current = (account: string | undefined) =>
  Effect.gen(function* currently() {
    const who = yield* signInOf(account);
    const saved = yield* load(who.name);
    if (saved.refreshed_at !== undefined && saved.identity === who.identity) {
      return { identity: who.identity, saved, signIn: who.name };
    }
    return { identity: who.identity, ...(yield* refreshAs(who)) };
  });

const choose = (reason: string) => new ChooseTarget({ reason });

/**
 * What a call names: `aws_account` is an id or a name (any case); `aws_account_id`, as approved
 * calls take it, is matched by id only, never by a name that looks like one.
 */
export interface Named {
  readonly aws_account?: string | undefined;
  readonly aws_account_id?: string | undefined;
  readonly role?: string | undefined;
}

/**
 * The account and role a call acts in. Without an account, only a saved default fills it. A name
 * two accounts share, an account not assigned and a role not assigned are refused: nothing is
 * guessed.
 */
export const pick = (saved: Saved, words: readonly string[], named: Named) => {
  const given = named.aws_account_id ?? named.aws_account;
  const fallback = given === undefined ? saved.default : undefined;
  if (given === undefined && named.role !== undefined) {
    return Effect.fail(choose("Name the AWS account the role is in."));
  }
  const wanted = given ?? fallback?.account_id;
  if (wanted === undefined) {
    return Effect.fail(
      choose(
        "Name an AWS account and role for this task, or save a default first (aws::default::set)."
      )
    );
  }
  const matches = marked(saved, words).filter(
    (each) =>
      each.account_id === wanted ||
      (named.aws_account_id === undefined &&
        each.account_name.toLowerCase() === wanted.toLowerCase())
  );
  const [account] = matches;
  if (matches.length !== 1 || account === undefined) {
    return Effect.fail(
      choose(
        matches.length === 0
          ? `No AWS account ${wanted} is assigned to this sign-in. List the accounts (aws::accounts::refresh) and pick one.`
          : `More than one AWS account is named ${wanted}. Name it by its twelve-digit id.`
      )
    );
  }
  const role =
    named.role ??
    fallback?.role ??
    (account.roles.length === 1 ? account.roles[0] : undefined);
  if (role === undefined) {
    return Effect.fail(
      choose(
        `Name a role in ${account.account_name}: ${account.roles.join(", ") || "none is assigned"}.`
      )
    );
  }
  if (!account.roles.includes(role)) {
    return Effect.fail(
      choose(
        `The role ${role} is not assigned in ${account.account_name}. Its roles: ${account.roles.join(", ") || "none"}.`
      )
    );
  }
  return Effect.succeed({ account, role });
};

/**
 * Choose the target, then ask the portal whether the role is still assigned in that account,
 * right before the call: a role taken away since the last listing is refused, and the listing
 * is corrected.
 */
export const target = (account: string | undefined, named: Named) =>
  Effect.gen(function* targeting() {
    const { identity, saved, signIn } = yield* current(account);
    const { production_words } = yield* settings.get;
    const chosen = yield* pick(saved, production_words, named);
    const readAt = new Date().toISOString();
    const roles = yield* listRoles(signIn, chosen.account.account_id);
    // Roles assigned or taken away since the listing: corrected, and told as any change is.
    if (
      roles.length !== chosen.account.roles.length ||
      roles.some((role) => !chosen.account.roles.includes(role))
    ) {
      const now = new Date().toISOString();
      // Only within the same sign-in, and never over a listing written after this read.
      yield* saveAndTell(signIn, identity, (before) =>
        before.identity === identity &&
        (before.changed_at === undefined || before.changed_at <= readAt)
          ? {
              ...before,
              accounts: before.accounts.map((each) =>
                each.account_id === chosen.account.account_id
                  ? { ...each, roles }
                  : each
              ),
              changed_at: now,
            }
          : before
      );
    }
    if (!roles.includes(chosen.role)) {
      return yield* choose(
        `The role ${chosen.role} is no longer assigned in ${chosen.account.account_name}. Its roles now: ${roles.join(", ") || "none"}.`
      );
    }
    const ran: Ran = {
      account_id: chosen.account.account_id,
      account_name: chosen.account.account_name,
      production: chosen.account.production,
      role: chosen.role,
      sign_in: signIn,
    };
    return ran;
  });
