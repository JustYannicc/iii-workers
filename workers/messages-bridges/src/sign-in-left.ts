// The browser sign-ins that got as far as the network's own session and then did not finish: a PIN
// nobody typed, a network that refused what the tab handed over. The bridge stops such a login on
// this machine only, and its tab is closed, so the network may go on listing that session. iii does
// not end it: a network such as X may suspend an account for scripting its website. The person is
// told instead, on connect's row, for a day. Kept in iii's state by sign-in from the moment the
// session was handed over until a name keeps the login, so a restart in between still says so: the
// time and the network only, never a cookie.
import { Clock, Effect, Option, Schema } from "effect";
import { call, saidOnce } from "iii-effect";
import { stateList, stateSet, stateTake } from "iii-effect/state";

const SCOPE = "messages-bridges-sessions-left";

/** How long the row says it: long enough to be read, and never for good, since iii cannot see it end. */
const SAID_FOR_MS = 86_400_000;

const Left = Schema.Struct({
  at: Schema.Int,
  network: Schema.String,
  sign_in: Schema.String,
});

/** The network's session reached the bridge: it is left there unless this sign-in is kept. */
export const sessionReached = (signIn: string, network: string) =>
  Clock.currentTimeMillis.pipe(
    Effect.flatMap((at) =>
      call(stateSet, {
        key: signIn,
        scope: SCOPE,
        value: { at, network, sign_in: signIn },
      })
    ),
    saidOnce("messages-bridges noting a session a sign-in reached", {
      say: "kind",
    }),
    Effect.asVoid
  );

/** The sign-in was kept, or was said long enough: nothing of it is left to say. */
export const sessionSettled = (signIn: string) =>
  call(stateTake, { key: signIn, scope: SCOPE }).pipe(
    saidOnce("messages-bridges forgetting a session a sign-in reached", {
      say: "kind",
    }),
    Effect.asVoid
  );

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
        !goesOn(each.sign_in)
    );
  });

/** Forgets those said long enough. */
export const forgetOldLeft = Effect.gen(function* forgetting() {
  const now = yield* Clock.currentTimeMillis;
  const left = yield* allLeft;
  for (const { at, sign_in } of left) {
    if (now - at >= SAID_FOR_MS) {
      yield* sessionSettled(sign_in);
    }
  }
}).pipe(
  saidOnce("messages-bridges looking for sessions said long enough", {
    say: "kind",
  }),
  Effect.asVoid
);
