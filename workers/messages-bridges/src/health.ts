// How each kept account's login is, told to connect (`connect::accounts::report`), whose row for it
// otherwise stays as the sign-in left it:
// - it works: connected, also while the bridge warns that its network will end it, which goes along
//   as the day;
// - `sign_in_again`: the bridge says signed out (logged out, bad credentials) or no longer has it;
// - `held_by_service`: its network holds the account back, and a sign-in would not help;
// - `service_unavailable`: for a while now the bridge could say neither, being on its way or having
//   a fault it cannot name. The row stays connected and says that it could not be checked.
// Each account is told once per change of that, from what a status read of the bridges' logins saw
// (the hub's accounts list, and a look every `healthMinutes`), and told again every
// `reportMinutes`; never per message. A bridge that does not answer has nothing told of its
// accounts, so connect's row is left as it is. A report connect did not take is said once per
// change and told again on the next read. Nothing of who the login is goes with it: connect keeps
// its own words for the row.
import { reportAccount } from "connect/contracts";
import { Clock, Duration, Effect, Layer, Option } from "effect";
import { call, saidOnce } from "iii-effect";

import type { Bridge } from "./environment.ts";
import { Machine } from "./machine.ts";
import { endsAtOf, healthOf, seenAt } from "./portals.ts";
import type { SeenLogins } from "./portals.ts";
import { MOST_REPORT_MINUTES, settings } from "./settings.ts";
import { keptAccounts } from "./sign-in-state.ts";

/** What connect is told of an account; `warned`: it works, and its network will end it. */
type Said =
  | "works"
  | "warned"
  | "sign_in_again"
  | "held_by_service"
  | "service_unavailable";

/**
 * What connect last showed of each account, by bridge, row and name, as far as this worker knows:
 * what it told, and when the bridge was asked for that, or what a sign-in it finished made connect
 * show (connected), and when. A change from that is told at once. `said` is undefined where what
 * connect shows is unknown, as after an answer to Check now: the next look tells it afresh.
 */
const told = new Map<
  string,
  { readonly said: Said | undefined; readonly at: number }
>();

/**
 * Since when a bridge can say neither that an account works nor what it needs. Most of that passes
 * within a minute, so connect hears of it only once it lasted: a login on its way ten minutes, a
 * fault five, which with the usual `healthMinutes` is the second look in a row.
 */
const unsaidSince = new Map<string, number>();
const LASTED_MS = { fault: 5 * 60 * 1000, on_its_way: 10 * 60 * 1000 };

const keyOf = (bridge: Bridge, service: string, account: string) =>
  `${bridge.url} ${service}/${account}`;

/**
 * Connect shows the account connected now, without a report: a sign-in this worker finished kept
 * a login for it. A later change is told at once, not after reportMinutes.
 */
export const shownConnected = (
  bridge: Bridge,
  service: string,
  account: string
) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) =>
      Effect.sync(() => {
        const key = keyOf(bridge, service, account);
        told.set(key, { at: now, said: "works" });
        unsaidSince.delete(key);
      })
    )
  );

/** Connect no longer has the account (forgotten): what it was told goes, and it is told afresh. */
export const shownNothing = (
  bridge: Bridge,
  service: string,
  account: string
) =>
  Effect.sync(() => {
    const key = keyOf(bridge, service, account);
    told.delete(key);
    unsaidSince.delete(key);
  });

/** Connect was answered how the account is, without a report: Check now, from what `seen` holds. */
export const answeredConnect = (
  { asked, bridge }: SeenLogins,
  service: string,
  account: string
) =>
  Effect.sync(() => {
    const key = keyOf(bridge, service, account);
    const at = Math.max(asked, told.get(key)?.at ?? asked);
    told.set(key, { at, said: undefined });
    unsaidSince.delete(key);
  });

/** An account kept here, with the login it keeps. */
type KeptAccount = Effect.Success<typeof keptAccounts>[number];

/** What to tell of an account whose login was seen like this; nothing while that may yet pass. */
const toTell = (
  key: string,
  health: ReturnType<typeof healthOf>,
  warned: boolean,
  asked: number
): Said | undefined => {
  if (health === "on_its_way" || health === "fault") {
    const since = unsaidSince.get(key) ?? asked;
    unsaidSince.set(key, since);
    return asked - since >= LASTED_MS[health]
      ? "service_unavailable"
      : undefined;
  }
  unsaidSince.delete(key);
  if (health === "held") {
    return "held_by_service";
  }
  return health === "works" && warned ? "warned" : health;
};

/**
 * Tells connect how one kept account is, where that changed since it was last told, or it was last
 * told `every` milliseconds ago; with 0, in any case. Only while nothing newer is known of the
 * account: a sign-in may have finished since the bridge was asked.
 */
export const tellOf = Effect.fnUntraced(function* tellOf(
  { asked, bridge, logins }: SeenLogins,
  { account, kept, service }: KeptAccount,
  every: number
) {
  const key = keyOf(bridge, service, account);
  const last = told.get(key);
  if (last !== undefined && last.at > asked) {
    return;
  }
  const login = logins.find((one) => one.id === kept.login);
  const endsAt = endsAtOf(login);
  const said = toTell(
    key,
    healthOf(bridge.network, login),
    endsAt !== undefined,
    asked
  );
  if (
    said === undefined ||
    (last !== undefined && last.said === said && asked - last.at < every)
  ) {
    return;
  }
  const sent = yield* call(
    reportAccount,
    said === "works" || said === "warned"
      ? {
          account,
          ...(endsAt === undefined ? undefined : { ends_at: endsAt }),
          ok: true,
          service,
        }
      : { account, kind: said, ok: false, service }
  ).pipe(saidOnce("messages-bridges account report", { say: "kind" }));
  const current = told.get(key);
  if (current !== last) {
    // A sign-in or another read said something else while this was on its way. Which of the two
    // connect took last is unknown: the next look tells it afresh, and an older read still doesn't.
    if (current !== undefined && current.said !== said) {
      told.set(key, { at: current.at, said: undefined });
    }
  } else if (Option.isSome(sent)) {
    told.set(key, { at: asked, said });
  }
});

/** Tells connect how each kept account of the bridges that answered is (tellOf). */
export const reportHealthOf = (seen: readonly SeenLogins[]) =>
  Effect.gen(function* reporting() {
    const { reportMinutes } = yield* settings.get;
    const every = Math.min(reportMinutes, MOST_REPORT_MINUTES) * 60 * 1000;
    const kept = yield* keptAccounts.pipe(
      saidOnce("messages-bridges account health", { say: "kind" })
    );
    if (Option.isNone(kept)) {
      return;
    }
    for (const each of seen) {
      for (const account of kept.value) {
        if (account.kept.network === each.bridge.network) {
          yield* tellOf(each, account, every);
        }
      }
    }
  });

/** Reads each bridge's logins, each at most foundSeconds, and tells connect what changed. */
export const reportHealth = Effect.gen(function* reading() {
  const { bridges } = yield* Machine;
  const { foundSeconds } = yield* settings.get;
  const seen: SeenLogins[] = [];
  for (const bridge of bridges) {
    // A bridge that does not answer in time is told about on a later read.
    const read = yield* seenAt(bridge).pipe(
      Effect.timeout(Duration.seconds(foundSeconds)),
      saidOnce(`messages-bridges ${bridge.network} account health`, {
        say: "kind",
      })
    );
    if (Option.isSome(read)) {
      seen.push(read.value);
    }
  }
  yield* reportHealthOf(seen);
});

/**
 * When the worker starts and every `healthMinutes`: connect is told how each kept account's login
 * is, where that changed or is due again. It asks the bridges on this machine, which answer from
 * memory: no network hears of it.
 */
export const watchingHealth = Layer.effectDiscard(
  Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* looking() {
        yield* reportHealth.pipe(
          saidOnce("messages-bridges look at the connections", { say: "kind" })
        );
        const { healthMinutes } = yield* settings.get;
        yield* Effect.sleep(Duration.minutes(healthMinutes));
      })
    )
  )
);
