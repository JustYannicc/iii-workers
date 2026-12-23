// The Models page's limit resets: what each Claude and Codex account has, and using one when a
// person presses the button. Nothing else in the gateway calls these.
import { randomUUID } from "node:crypto";

import { Clock, Effect, Schema } from "effect";
import { implement } from "iii-effect";

import { canSeeAccountEmails } from "./account-email-access.ts";
import { nudgeBalance } from "./balance-triggers.ts";
import { present } from "./fields.ts";
import { open } from "./handlers.ts";
import type { Connection } from "./management.ts";
import { asking, ResetFiles, sendUse } from "./resets-ask.ts";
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
import { hashOf, heldUntil, lastPress, replacePress } from "./resets-record.ts";
import type { Press } from "./resets-record.ts";

const ACCOUNTS_AT_ONCE = 4;
const Anything = Schema.Struct({});
const VENDORS: Readonly<Record<ResetProvider, Vendor>> = { claude, codex };

const providerOf = (file: ResetFile): ResetProvider | undefined =>
  (file.provider === "claude" || file.provider === "codex") &&
  file.account_type !== "api_key"
    ? file.provider
    : undefined;

const iso = (at: number) => new Date(at).toISOString();

/** The account's resets as the vendor lists them now, or why they are unknown. */
const readResets = (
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

const accountOf = (provider: ResetProvider, reading: Reading) =>
  hashOf("account", provider, reading.identity);

const grantOf = (grant: Grant) => hashOf("grant", grant.id, grant.left);

/** What the page's question showed, whole: any of it changing makes the offer void. */
const offerOf = (account: string, last: Press | undefined, grant: Grant) =>
  hashOf(
    "offer",
    account,
    last?.turn ?? 0,
    grantOf(grant),
    grant.refills,
    grant.until ?? "",
    grant.says ?? ""
  );

const endOf = (grant: Pick<Grant, "until">) =>
  grant.until === undefined
    ? Number.POSITIVE_INFINITY
    : Date.parse(grant.until);

const soonestFirst = (grants: readonly Grant[]) =>
  grants.toSorted((a, b) => {
    const [first, second] = [endOf(a), endOf(b)];
    return first === second ? 0 : first - second;
  });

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

/** What is still open about the last press: held, or answered by nobody and still on offer. */
const unansweredOf = (
  last: Press | undefined,
  held: number | undefined,
  grants: readonly Grant[]
) => {
  if (last?.state !== "sent") {
    return {};
  }
  if (held !== undefined) {
    return { unanswered: { at: iso(last.at), heldUntil: iso(held) } };
  }
  return grants.some((grant) => grantOf(grant) === last.grant)
    ? { unanswered: { at: iso(last.at) } }
    : {};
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
    const last = yield* lastPress(account);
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
      account,
      index: file.auth_index,
      provider,
      resets: toResets(reading.grants, (grant) =>
        held === undefined ? offerOf(account, last, grant) : undefined
      ),
      state: "read",
      ...unansweredOf(last, held, reading.grants),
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
    if (account !== input.account) {
      return yield* refuse("account_changed");
    }
    const last = yield* lastPress(account).pipe(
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
    return { account, file, grant, last, now, provider, reading };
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
    yield* nudgeBalance(connection.instance.name, "account-change");
    return present({
      limits,
      warning: cleared ? undefined : ("cooldown_not_cleared" as const),
    });
  });

export const resetUseLive = implement(resetUse, (input) =>
  Effect.gen(function* useHandler() {
    const { connection, log } = yield* open(input.instance);
    const { account, file, grant, last, now, provider, reading } =
      yield* checkedPress(connection, input).pipe(
        Effect.tapErrorTag("ResetRefused", ({ reason }) =>
          Effect.sync(() => {
            log.set({ gateway: { reset: { refused: reason } } });
          })
        )
      );
    const vendor = VENDORS[provider];
    const wanted = grantOf(grant);
    const sent: Press = {
      at: now,
      grant: wanted,
      // The same reset after a lost answer keeps its request id, as Claude Code does, so a vendor
      // that did take the first one can tell.
      request:
        last?.state === "sent" && last.grant === wanted
          ? last.request
          : randomUUID(),
      state: "sent",
      turn: (last?.turn ?? 0) + 1,
    };
    // Written before anything is sent: whatever happens next, this press is known.
    if (
      !(yield* replacePress(account, last, sent).pipe(
        Effect.catch((error) => refuse(error))
      ))
    ) {
      return yield* refuse("busy");
    }
    const outcome = yield* sendUse(
      connection,
      file,
      vendor,
      vendor.use(reading, grant.id, sent.request)
    );
    log.set({
      gateway: { reset: { outcome, provider, refills: grant.refills } },
    });
    if (outcome === "no_answer") {
      return { outcome, provider } satisfies ResetResult;
    }
    // Unwritten, the press stays "sent" and only holds the account a little longer.
    yield* replacePress(account, sent, { ...sent, state: "settled" }).pipe(
      Effect.catch(() => Effect.logWarning("a settled reset was not recorded"))
    );
    if (outcome !== "reset" && outcome !== "already_used") {
      return { outcome, provider } satisfies ResetResult;
    }
    const after = yield* afterwards(connection, file, vendor);
    if (after.warning !== undefined) {
      log.set({ gateway: { reset: { warning: after.warning } } });
    }
    return { outcome, provider, ...after } satisfies ResetResult;
  })
);
