// The Models page's limit resets: what each Claude and Codex account has, and using one when a
// person presses the button. resets-when-empty.ts uses one the same way.
import { Clock, Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { accountChanged, accountMayHaveChanged } from "./account-changes.ts";
import { canSeeAccountEmails } from "./account-email-access.ts";
import { present } from "./fields.ts";
import { open } from "./handlers.ts";
import type { Connection } from "./management.ts";
import { asking, ended, ResetFiles, sendUse } from "./resets-ask.ts";
import type {
  Grant,
  Limits,
  Reading,
  ResetFile,
  Unknown,
  Vendor,
} from "./resets-ask.ts";
import { claude } from "./resets-claude.ts";
import { codex } from "./resets-codex.ts";
import { ResetRefused, resetsList, resetUse } from "./resets-contract.ts";
import type {
  AccountResets,
  Reset,
  ResetProvider,
  ResetResult,
} from "./resets-contract.ts";
import { holderOf } from "./resets-holder.ts";
import { soonestFirst } from "./resets-order.ts";
import {
  hashOf,
  heldUntil,
  nextPress,
  pressesOf,
  replacePresses,
  sameReset,
} from "./resets-record.ts";
import type { Pressed, Presses } from "./resets-record.ts";

const ACCOUNTS_AT_ONCE = 4;
const Anything = Schema.Struct({});
const VENDORS: Readonly<Record<ResetProvider, Vendor>> = { claude, codex };

export const providerOf = (file: ResetFile): ResetProvider | undefined =>
  (file.provider === "claude" || file.provider === "codex") &&
  file.account_type !== "api_key"
    ? file.provider
    : undefined;

const iso = (at: number) => new Date(at).toISOString();

/** The account's resets as the vendor lists them now, or why they are unknown. */
export const readResets = (
  connection: Connection,
  file: ResetFile,
  provider: ResetProvider,
  now: number
): Effect.Effect<Reading, Unknown> =>
  Effect.gen(function* readAccountResets() {
    if (file.disabled === true) {
      return yield* Effect.fail<Unknown>("turned_off");
    }
    const vendor = VENDORS[provider];
    const reading = yield* vendor.read(
      asking(connection, file, vendor),
      file,
      now
    );
    return reading.grants.length === 0 && reading.unreadable > 0
      ? yield* Effect.fail<Unknown>("unreadable")
      : reading;
  });

/** The vendor's account: what its presses are recorded under. */
export const accountOf = (provider: ResetProvider, reading: Reading) =>
  hashOf("account", provider, reading.identity);

/**
 * The account as the question named it: the vendor's, with the address the proxy lists. The two are
 * read one after the other, so an account replaced in between is seen at the press.
 */
const namedOf = (account: string, file: ResetFile) =>
  hashOf("named", account, file.email?.trim().toLowerCase() ?? "");

const resetOf = ({ id, left, until }: Grant): Pressed => ({
  grant: hashOf("grant", id),
  left,
  ...present({ until }),
});

/** The unanswered uses whose reset the vendor may still have, the latest last. */
export const stillOpen = (
  last: Presses | undefined,
  { grants, unsettled }: Reading,
  now: number
) => {
  const offered = grants.map(resetOf);
  const unsure = new Set(
    unsettled.map((id) => (id === undefined ? undefined : hashOf("grant", id)))
  );
  return (last?.unanswered ?? []).filter(
    (use) =>
      offered.some((reset) => sameReset(reset, use)) ||
      unsure.has(use.grant) ||
      // One without an id may be any that has not ended, by the end its last press read: a later
      // move of the end is not known here, and shows once the vendor lists the reset again.
      (unsure.has(undefined) && !ended(use.until, now))
  );
};

/** What the page's question showed, whole: any of it changing makes the offer void. */
const offerOf = (account: string, last: Presses | undefined, grant: Grant) =>
  hashOf(
    "offer",
    account,
    last?.turn ?? 0,
    grant.id,
    grant.left,
    grant.refills,
    grant.until ?? "",
    grant.says ?? ""
  );

/** One line per kind of reset; its offer is the one that ends first. */
const toResets = (
  grants: readonly Grant[],
  offer: (grant: Grant) => string | undefined
): readonly Reset[] => {
  const kinds = Map.groupBy(soonestFirst(grants), (grant) =>
    JSON.stringify([grant.refills, grant.blocked, grant.from, grant.says])
  );
  return [...kinds.values()].flatMap((members) => {
    const [first] = members;
    if (first === undefined) {
      return [];
    }
    const { blocked, from, refills, says } = first;
    const offered = blocked === undefined ? offer(first) : undefined;
    return [
      {
        batches: members.map(({ left, until }) => ({
          left,
          ...present({ until }),
        })),
        left: members.reduce((sum, { left }) => sum + left, 0),
        refills,
        ...present({ blocked, from, offer: offered, says }),
      },
    ];
  });
};

/** What is still open about earlier presses: held, or answered by nobody and still on offer. */
const unansweredOf = (
  last: Presses | undefined,
  held: number | undefined,
  reading: Reading,
  now: number
) => {
  if (last?.sentAt !== undefined && held !== undefined) {
    return { unanswered: { at: iso(last.sentAt), heldUntil: iso(held) } };
  }
  const latest = stillOpen(last, reading, now).at(-1);
  return latest === undefined ? {} : { unanswered: { at: iso(latest.at) } };
};

/** The limits as the vendor states them now; undefined when it does not say. */
const limitsOf = (
  connection: Connection,
  file: ResetFile,
  vendor: Vendor,
  known?: Limits["windows"]
) =>
  Effect.gen(function* freshLimits() {
    const windows =
      known ??
      (yield* vendor
        .limits(asking(connection, file, vendor))
        .pipe(Effect.orElseSucceed((): Limits["windows"] => [])));
    const observedAt = iso(yield* Clock.currentTimeMillis);
    return windows.length === 0
      ? undefined
      : { observedAt, signals: {}, windows };
  });

const resetsOf = (
  connection: Connection,
  file: ResetFile,
  provider: ResetProvider,
  /** What only the question before a use needs: the limits, and whose account it is. */
  forQuestion: boolean
) =>
  Effect.gen(function* accountResets() {
    const now = yield* Clock.currentTimeMillis;
    const reading = yield* readResets(connection, file, provider, now);
    const account = accountOf(provider, reading);
    const last = yield* pressesOf(account);
    const held = heldUntil(last, now);
    const asked = forQuestion
      ? {
          holder: holderOf(
            connection.instance,
            file,
            reading,
            yield* canSeeAccountEmails
          ),
          limits: yield* limitsOf(
            connection,
            file,
            VENDORS[provider],
            reading.windows
          ),
        }
      : {};
    return {
      account: namedOf(account, file),
      index: file.auth_index,
      provider,
      resets: toResets(reading.grants, (grant) =>
        held === undefined ? offerOf(account, last, grant) : undefined
      ),
      state: "read",
      ...unansweredOf(last, held, reading, now),
      ...present({ ...asked, unreadable: reading.unreadable || undefined }),
    } satisfies AccountResets;
  }).pipe(
    Effect.matchEager({
      onFailure: (reason): AccountResets => ({
        index: file.auth_index,
        provider,
        reason,
        state: "unknown",
      }),
      onSuccess: (read): AccountResets => read,
    })
  );

export const resetsListLive = implement(
  resetsList,
  ({ index, instance: name }) =>
    Effect.gen(function* listHandler() {
      const { connection, log } = yield* open(name);
      const { body } = yield* connection.read("auth-files", ResetFiles);
      const accounts = yield* Effect.forEach(
        body.files.flatMap((file) => {
          const provider = providerOf(file);
          const wanted = index === undefined || index === file.auth_index;
          return provider === undefined || !wanted ? [] : [{ file, provider }];
        }),
        ({ file, provider }) =>
          resetsOf(connection, file, provider, index !== undefined),
        { concurrency: ACCOUNTS_AT_ONCE }
      );
      // Counts only: no account, no offer.
      log.set({
        gateway: {
          resets: {
            read: accounts.filter(({ state }) => state === "read").length,
            unknown: accounts.flatMap((entry) =>
              entry.state === "unknown" ? [entry.reason] : []
            ),
          },
        },
      });
      return {
        accounts,
        instance: connection.instance.name,
        readAt: iso(yield* Clock.currentTimeMillis),
      };
    })
);

const refuse = (reason: ResetRefused["reason"]) =>
  Effect.fail(new ResetRefused({ reason }));

/** Everything checked again at the press, from the vendor's list as it is now. */
const checkedPress = (
  connection: Connection,
  input: typeof resetUse.input.Type
) =>
  Effect.gen(function* checkPress() {
    const { body } = yield* connection.read("auth-files", ResetFiles);
    const file = body.files.find((entry) => entry.auth_index === input.index);
    const provider = file === undefined ? undefined : providerOf(file);
    if (file === undefined || provider === undefined) {
      return yield* refuse("account_gone");
    }
    const now = yield* Clock.currentTimeMillis;
    const reading = yield* readResets(connection, file, provider, now).pipe(
      Effect.catch(() => refuse("account_unreadable"))
    );
    const account = accountOf(provider, reading);
    if (namedOf(account, file) !== input.account) {
      return yield* refuse("account_changed");
    }
    const last = yield* pressesOf(account).pipe(
      Effect.catch((error) => refuse(error))
    );
    if (heldUntil(last, now) !== undefined) {
      return yield* refuse("busy");
    }
    const grant = reading.grants.find(
      (entry) =>
        entry.blocked === undefined &&
        offerOf(account, last, entry) === input.offer
    );
    if (grant === undefined) {
      return yield* refuse("changed");
    }
    return { account, file, grant, last, provider, reading };
  });

/** After a reset: the proxy forgets the account's pause, and the limits are read again. */
const afterwards = (connection: Connection, file: ResetFile, vendor: Vendor) =>
  Effect.gen(function* afterReset() {
    const cleared = yield* connection
      .write("POST", "reset-quota", Anything, {
        body: { auth_index: file.auth_index },
      })
      .pipe(Effect.isSuccess);
    const limits = yield* limitsOf(connection, file, vendor);
    yield* accountChanged(connection.instance.name);
    return present({
      limits,
      warning: cleared ? undefined : ("cooldown_not_cleared" as const),
    });
  });

/** One reset, checked and ready to be used. */
export interface Ready {
  readonly account: string;
  readonly file: ResetFile;
  readonly grant: Grant;
  readonly last: Presses | undefined;
  readonly provider: ResetProvider;
  readonly reading: Reading;
}

/** Records the press, sends it once and says what came of it. */
export const useReady = (
  connection: Connection,
  { account, file, grant, last, provider, reading }: Ready
) =>
  Effect.gen(function* useOne() {
    const log = yield* EvlogLogger;
    const vendor = VENDORS[provider];
    const { request, sent, settled } = nextPress(
      last,
      // Read now, after the vendor's answers: the hold counts from the send, however slow they were.
      yield* Clock.currentTimeMillis,
      resetOf(grant)
    );
    // Written before anything is sent: whatever happens next, this press is known.
    if (
      !(yield* replacePresses(account, last, sent).pipe(
        Effect.catch((error) => refuse(error))
      ))
    ) {
      return yield* refuse("busy");
    }
    const outcome = yield* sendUse(
      connection,
      file,
      vendor,
      vendor.use(reading, grant.id, request)
    );
    log.set({
      gateway: { reset: { outcome, provider, refills: grant.refills } },
    });
    if (outcome === "no_answer") {
      yield* accountMayHaveChanged(connection.instance.name);
      return { outcome, provider } satisfies ResetResult;
    }
    const used = outcome === "reset" || outcome === "already_used";
    const answered = settled(used);
    // Unwritten, the press stays "sent": the account is held a little longer and the use stays open.
    yield* replacePresses(account, sent, answered).pipe(
      Effect.catch(() => Effect.logWarning("a settled reset was not recorded"))
    );
    if (!used) {
      const earlier = stillOpen(answered, reading, sent.sentAt).at(-1);
      return {
        outcome,
        provider,
        ...present({ earlier: earlier && iso(earlier.at) }),
      } satisfies ResetResult;
    }
    const after = yield* afterwards(connection, file, vendor);
    if (after.warning !== undefined) {
      log.set({ gateway: { reset: { warning: after.warning } } });
    }
    return { outcome, provider, ...after } satisfies ResetResult;
  });

export const resetUseLive = implement(resetUse, (input) =>
  Effect.gen(function* useHandler() {
    const { connection, log } = yield* open(input.instance);
    const ready = yield* checkedPress(connection, input).pipe(
      Effect.tapErrorTag("ResetRefused", ({ reason }) =>
        Effect.sync(() => {
          log.set({ gateway: { reset: { refused: reason } } });
        })
      )
    );
    return yield* useReady(connection, ready);
  })
);
