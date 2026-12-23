// How each kept account's login is, told to connect (`connect::accounts::report`), whose row for it
// otherwise stays as the sign-in left it. A login the bridge reports as needing a sign-in (logged
// out, bad credentials) or no longer has is not ok, `sign_in_again`, and the row asks for a sign-in;
// one that is connected is ok, also while the bridge warns that its network will end it, which goes
// along as the day. Of any other (on its way, a fault the bridge cannot name, held back by its
// network) nothing is told: it neither works nor needs a sign-in, and connect's row keeps its
// last state. Each account is told once per change of that, from what a status read of
// the bridges' logins saw (the hub's accounts list, and each sweep), and told again every
// `reportMinutes`; never per message. A bridge that does not answer has nothing told of its
// accounts, so connect's row is left as it is. A report connect did not take is said once per
// change and told again on the next read. Nothing of who the login is goes with
// it: connect keeps its own words for the row.
import { reportAccount } from "connect/contracts";
import { Clock, Duration, Effect, Option } from "effect";
import { call, saidOnce } from "iii-effect";

import { loginsOf } from "./bridges.ts";
import type { BridgeLogin } from "./bridges.ts";
import type { Bridge } from "./environment.ts";
import { Machine } from "./machine.ts";
import { healthOf } from "./portals.ts";
import { settings } from "./settings.ts";
import { keptAccounts } from "./sign-in-state.ts";

/**
 * What connect last showed of each account, by bridge, row and name, as far as this worker knows:
 * what it told, or what a sign-in it finished made connect show (connected), and when. A change
 * from that is told at once.
 */
const told = new Map<
  string,
  { readonly ok: boolean; readonly at: number; readonly warned?: boolean }
>();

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
        told.set(keyOf(bridge, service, account), { at: now, ok: true });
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
    told.delete(keyOf(bridge, service, account));
  });

/** How long WhatsApp keeps a linked device after the bridge's warning: it warns after 12 days
 * without the phone, and WhatsApp unlinks after about 14
 * (https://github.com/mautrix/whatsapp/blob/main/pkg/connector/phoneping.go). */
const PHONE_WARNING_MS = 2 * 86_400_000;

/** When the network ends a login unless the person opens its app on their phone, if it said so. */
export const endsAtOf = (login: BridgeLogin | undefined) =>
  login?.state?.error === "wa-phone-offline" &&
  login.state.timestamp !== undefined
    ? new Date(login.state.timestamp * 1000 + PHONE_WARNING_MS).toISOString()
    : undefined;

/** Each bridge's logins as a status read saw them. */
type Seen = readonly {
  readonly bridge: Bridge;
  readonly logins: readonly BridgeLogin[];
}[];

/**
 * Tells connect how each kept account's login is: where that changed since it was last told, or
 * it was last told more than reportMinutes ago. Only what a bridge answered is told.
 */
export const reportHealthOf = (seen: Seen) =>
  Effect.gen(function* reporting() {
    const { reportMinutes } = yield* settings.get;
    const now = yield* Clock.currentTimeMillis;
    const kept = yield* keptAccounts.pipe(
      saidOnce("messages-bridges account health", { say: "kind" })
    );
    if (Option.isNone(kept)) {
      return;
    }
    for (const { bridge, logins } of seen) {
      for (const each of kept.value) {
        if (each.kept.network === bridge.network) {
          const login = logins.find((one) => one.id === each.kept.login);
          const health = healthOf(bridge.network, login);
          const endsAt =
            health === "sign_in_again" ? undefined : endsAtOf(login);
          const warned = endsAt !== undefined;
          // The bridge gives this warning in place of "connected": the login still works.
          const ok = health === "works" || warned;
          const key = keyOf(bridge, each.service, each.account);
          const last = told.get(key);
          const due =
            (health !== "unsaid" || warned) &&
            (last === undefined ||
              last.ok !== ok ||
              (last.warned === true) !== warned ||
              now - last.at >= reportMinutes * 60 * 1000);
          if (due) {
            const sent = yield* call(
              reportAccount,
              ok
                ? {
                    account: each.account,
                    ...(endsAt === undefined ? undefined : { ends_at: endsAt }),
                    ok: true,
                    service: each.service,
                  }
                : {
                    account: each.account,
                    kind: "sign_in_again",
                    ok: false,
                    service: each.service,
                  }
            ).pipe(
              saidOnce("messages-bridges account report", { say: "kind" })
            );
            if (Option.isSome(sent)) {
              told.set(key, { at: now, ok, warned });
            }
          }
        }
      }
    }
  });

/** Reads each bridge's logins, each at most foundSeconds, and tells connect what changed. */
export const reportHealth = Effect.gen(function* reading() {
  const { bridges } = yield* Machine;
  const { foundSeconds } = yield* settings.get;
  const seen: {
    readonly bridge: Bridge;
    readonly logins: readonly BridgeLogin[];
  }[] = [];
  for (const bridge of bridges) {
    // A bridge that does not answer in time is told about on a later read.
    const logins = yield* loginsOf(bridge).pipe(
      Effect.timeout(Duration.seconds(foundSeconds)),
      saidOnce(`messages-bridges ${bridge.network} account health`, {
        say: "kind",
      })
    );
    if (Option.isSome(logins)) {
      seen.push({ bridge, logins: logins.value });
    }
  }
  yield* reportHealthOf(seen);
});
