// The logins a sign-in from the person's own browser made, until they say whose account it is. The
// bridge names the account only once it is signed in, so the login exists there already; but no
// account here keeps it, so nothing is read from it, sent through it or raised of it: every read and
// write in this worker takes kept logins alone. Kept in iii's state, so a restart of this worker or
// of the bridge changes nothing of that. Nothing here ends one by itself: that would sign the person
// out in their own browser too, which only their own no may do.
import { randomUUID } from "node:crypto";

import { StepUnavailable } from "connect/worker-steps";
import { Clock, Effect, Option, Schema } from "effect";
import { call } from "iii-effect";
import { stateList, stateSet, stateTake } from "iii-effect/state";

const SCOPE = "messages-bridges-unconfirmed";

const Noted = Schema.Struct({
  account: Schema.String,
  login: Schema.String,
  /** Who it is, as the network says it. */
  name: Schema.String,
  network: Schema.String,
  service: Schema.String,
  /** Made anew for each: the person's answer counts for exactly the one they saw. */
  sign_in: Schema.String,
  since: Schema.Int,
});
export type Unconfirmed = typeof Noted.Type;

const decode = Schema.decodeUnknownOption(Noted);

type Row = Pick<Unconfirmed, "account" | "service">;

const keyOf = ({ account, service }: Row) => `${service}/${account}`;

const notAnswering = () =>
  new StepUnavailable({ reason: "iii's state did not answer; try again" });

/** Every login that waits for its yes. */
export const allUnconfirmed = call(stateList, { scope: SCOPE }).pipe(
  Effect.map((all) => all.flatMap((value) => Option.toArray(decode(value)))),
  Effect.mapError(notAnswering)
);

/** The one a row waits with. */
export const unconfirmedAt = (row: Row) =>
  allUnconfirmed.pipe(
    Effect.map((all) => all.find((each) => keyOf(each) === keyOf(row)))
  );

/** Whether this login of the network waits for its yes, under any name. */
export const isUnconfirmed = (network: string, login: string) =>
  allUnconfirmed.pipe(
    Effect.map((all) =>
      all.some((each) => each.network === network && each.login === login)
    )
  );

export const forgetUnconfirmed = (row: Row) =>
  call(stateTake, { key: keyOf(row), scope: SCOPE }).pipe(
    Effect.mapError(notAnswering),
    Effect.asVoid
  );

/** Notes it for its yes; one login is asked about once, under the name it was brought for last. */
export const noteUnconfirmed = (
  found: Omit<Unconfirmed, "sign_in" | "since">
) =>
  Effect.gen(function* noting() {
    const since = yield* Clock.currentTimeMillis;
    const others = (yield* allUnconfirmed).filter(
      (each) =>
        each.network === found.network &&
        each.login === found.login &&
        keyOf(each) !== keyOf(found)
    );
    yield* call(stateSet, {
      key: keyOf(found),
      scope: SCOPE,
      value: { ...found, sign_in: randomUUID(), since },
    }).pipe(Effect.mapError(notAnswering));
    yield* Effect.forEach(others, forgetUnconfirmed, { discard: true });
  });
