// What notify told the person, for iii's own page: one place that shows each notice, and which of them
// did not reach the device.
import { Clock, Effect } from "effect";
import { CurrentInvocation, implement } from "iii-effect";

import { NotForCaller, notices } from "./contracts.ts";
import { SHOWN_MS } from "./outbox.ts";
import { rows } from "./store.ts";
import type { Row } from "./store.ts";

const MOST = 100;
/** An automation may tell of something every hour. It never pushes a warning off the list. */
const MOST_OF_APPS = 30;

const DEVICE = {
  accepted: "sent",
  expired: "failed",
  pending: "waiting",
  unknown: "unsure",
} as const;

const shownOf = ({ created, key, notice, state }: Row, now: number) =>
  notice === undefined || state === "withdrawn" || created <= now - SHOWN_MS
    ? []
    : [{ ...notice, at: created, device: DEVICE[state], id: key }];

export const noticesLive = implement(notices, () =>
  Effect.gen(function* shown() {
    // They hold a person's account names, and an agent may call what only reads.
    if ((yield* CurrentInvocation)?.caller?.worker !== "inbox") {
      return yield* new NotForCaller({});
    }
    if (process.env.NOTIFY_BACKEND !== "ntfy") {
      return { left_out: 0, notices: [] };
    }
    const now = yield* Clock.currentTimeMillis;
    const all = (yield* rows)
      .flatMap((row) => shownOf(row, now))
      .toSorted((a, b) => b.at - a.at);
    const ofApps = new Set(
      all.filter(({ from }) => from === "apps").slice(MOST_OF_APPS)
    );
    const listed = all.filter((each) => !ofApps.has(each)).slice(0, MOST);
    return { left_out: all.length - listed.length, notices: listed };
  })
);
