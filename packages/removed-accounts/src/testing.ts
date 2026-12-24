// connect's accounts, standing in for a worker's test (`removed-accounts/testing`): a person adds,
// renames and removes them, and connect can be away. Answers as connect does: a rename keeps the
// id and the time, connecting again after a removal makes both anew.
import {
  AccountNotFound,
  AccountsUnreadable,
  ExactAccountRefused,
  getAccount,
  getAccountById,
  listAccounts,
  UnknownService,
} from "connect/contracts";
import type { AccountWithId } from "connect/contracts";
import { Effect } from "effect";
import { implement, serve } from "iii-effect";

type Known = AccountWithId & { readonly account_id: string };

export const connectAccounts = (service: string, suite = service) => {
  const accounts = new Map<string, Known>();
  let made = 0;
  let registered = true;
  let away = false;
  let unreadable = false;
  const answering = Effect.suspend(() =>
    away ? Effect.die(new Error("connect is away")) : Effect.void
  );
  const known = answering.pipe(
    Effect.andThen(
      Effect.suspend(() =>
        registered
          ? Effect.void
          : Effect.fail(new UnknownService({ known: [], service }))
      )
    )
  );
  const existing = (name: string) => {
    const found = accounts.get(name);
    if (found === undefined) {
      throw new Error(`no account ${name}`);
    }
    return found;
  };
  return {
    /** Connects an account and answers it. */
    add: (name: string): Known => {
      made += 1;
      const serial = String(made).padStart(2, "0");
      const account: Known = {
        account: name,
        account_id: `00000000-0000-4000-8000-0000000000${serial}`,
        connected_at: `2026-12-01T00:00:${serial}.000Z`,
        default: accounts.size === 0,
        display_name: name,
        identity: { id: name, name },
        labels: [],
        scopes: [],
        service: suite,
        services: [service],
        sign_in_url: "https://engine.example.com/connect/start",
        status: "connected",
      };
      accounts.set(name, account);
      return account;
    },
    /** Changes one account, such as its status or, as an older connect could, its id. */
    change: (name: string, change: Partial<Known>) => {
      accounts.set(name, { ...existing(name), ...change });
    },
    layer: serve(
      implement(getAccount, (input) =>
        known.pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const name = input.account ?? "work";
              const found = accounts.get(name);
              return found === undefined
                ? Effect.fail(
                    new AccountNotFound({
                      account: name,
                      available: [...accounts.keys()],
                      service: suite,
                      sign_in_url: "https://engine.example.com/connect/start",
                    })
                  )
                : Effect.succeed(found);
            })
          )
        )
      ),
      implement(getAccountById, (input) =>
        known.pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const [found, another] = [...accounts.values()].filter(
                ({ account_id }) => account_id === input.account_id
              );
              if (found !== undefined && another === undefined) {
                return Effect.succeed(found);
              }
              return Effect.fail<AccountsUnreadable | ExactAccountRefused>(
                found === undefined && !unreadable
                  ? new ExactAccountRefused()
                  : new AccountsUnreadable()
              );
            })
          )
        )
      ),
      implement(listAccounts, () =>
        answering.pipe(
          Effect.andThen(
            Effect.sync(() => ({
              accounts: [...accounts.values()].map(
                ({ account_id: _, ...row }) => row
              ),
            }))
          )
        )
      )
    ),
    remove: (name: string) => {
      accounts.delete(name);
    },
    rename: (name: string, to: string) => {
      const account = existing(name);
      accounts.delete(name);
      accounts.set(to, { ...account, account: to });
    },
    /** Whether connect answers at all. */
    setAway: (now: boolean) => {
      away = now;
    },
    /** Whether a record connect keeps cannot be read: an account not found is not said gone. */
    setUnreadable: (now: boolean) => {
      unreadable = now;
    },
    /** Whether the worker's service is known to connect yet. */
    setRegistered: (now: boolean) => {
      registered = now;
    },
  };
};
