// The browser sign-ins that got as far as the network's own session and then did not finish: a PIN
// nobody typed, a tab left just as it was read, a network that refused what the tab handed over.
// The bridge stops such a login on this machine only, and its tab is closed, so the network may go
// on listing that session. iii does not end it: a network such as X may suspend an account for
// scripting its website. The person is told instead, on connect's row, for a day. Kept in iii's
// state by the tab's hand-over from the moment the session was there until a name keeps the login
// it became, so a restart in between still says so: the time, the network and two ids of this
// machine's own, never a cookie.
import { Clock, Effect, Option, Schema } from "effect";
import { call, saidOnce } from "iii-effect";
import { stateList, stateSet, stateTake } from "iii-effect/state";

const SCOPE = "messages-bridges-sessions-left";

/** How long the row says it: long enough to be read, and never for good, since iii cannot see it end. */
const SAID_FOR_MS = 86_400_000;

/** How long a sign-in waits for iii's state here: the note is worth no more. */
const STATE_WITHIN = "2 seconds";

const Left = Schema.Struct({
  at: Schema.Int,
  hand_over: Schema.String,
  network: Schema.String,
  sign_in: Schema.String,
});

/**
 * The tabs whose session a kept login uses, by hand-over. Never said as left, even where a write
 * that came late, or a delete that failed, leaves a record: that session is the one iii works with.
 */
const used = new Set<string>();

/**
 * A tab of a sign-in had the network's session: it is left there unless the login it becomes is
 * kept. Whether iii's state took that.
 */
export const sessionReached = (
  handOver: string,
  signIn: string,
  network: string
) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((at) =>
      used.has(handOver)
        ? Effect.void
        : call(stateSet, {
            key: handOver,
            scope: SCOPE,
            value: { at, hand_over: handOver, network, sign_in: signIn },
          })
    ),
    Effect.timeout(STATE_WITHIN),
    saidOnce("messages-bridges noting a session a sign-in reached", {
      say: "kind",
    }),
    Effect.map(Option.isSome)
  );

/** Deletes what was noted of a tab's session. */
const sessionSettled = (handOver: string) =>
  call(stateTake, { key: handOver, scope: SCOPE }).pipe(
    Effect.timeout(STATE_WITHIN),
    saidOnce("messages-bridges forgetting a session a sign-in reached", {
      say: "kind",
    }),
    Effect.asVoid
  );

/** A kept login uses the session of this tab: it is not left, whatever is noted of it. */
export const sessionInUse = (handOver: string) =>
  Effect.suspend(() => {
    used.add(handOver);
    return sessionSettled(handOver);
  });

const allLeft = call(stateList, { scope: SCOPE }).pipe(
  Effect.map((all) =>
    all.flatMap((value) =>
      Option.toArray(Schema.decodeUnknownOption(Left)(value))
    )
  )
);

/** Whether `network` may still list a session of a sign-in that is over; `goesOn` says of one that is not. */
export const isLeft = (network: string, goesOn: (signIn: string) => boolean) =>
  Effect.gen(function* looking() {
    const now = yield* Clock.currentTimeMillis;
    const left = yield* allLeft;
    return left.some(
      (each) =>
        each.network === network &&
        now - each.at < SAID_FOR_MS &&
        !used.has(each.hand_over) &&
        !goesOn(each.sign_in)
    );
  });

/** Forgets those said long enough, and those whose session is in use. */
export const forgetOldLeft = Effect.gen(function* forgetting() {
  const now = yield* Clock.currentTimeMillis;
  const left = yield* allLeft;
  for (const { at, hand_over } of left) {
    if (now - at >= SAID_FOR_MS || used.has(hand_over)) {
      yield* sessionSettled(hand_over);
    }
  }
}).pipe(
  saidOnce("messages-bridges looking for sessions said long enough", {
    say: "kind",
  }),
  Effect.asVoid
);
