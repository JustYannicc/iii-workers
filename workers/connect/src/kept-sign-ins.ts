// Sign-ins under way, kept so that a restart of connect or the engine in the middle of one does not
// lose it: the person is at the provider's page by then, and their answer still finishes it. One is
// kept in iii's state worker under a digest of its `state`, the random value its answer carries, and
// sealed with a key made from that value and from one of connect's own, kept in the token store. So
// whoever reads the state worker learns which service's sign-in is under way and until when, but
// neither the PKCE verifier nor whose it is; and whoever writes there cannot make a sign-in that
// connect takes for one it started.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import { Effect, Option, Redacted, Schedule, Schema, Stream } from "effect";

import { AccountRecord } from "./accounts.ts";
import { Service } from "./contracts.ts";
import { collection } from "./records.ts";
import type { TokenStore } from "./token-store.ts";

const Services = Schema.Array(Service);

/** Everything a sign-in needs to finish, but for who follows it, which is made again. */
const Kept = Schema.Struct({
  account: Schema.String,
  /** For a sign-in for agents: the account it goes with, and what it asks for. */
  agents: Schema.optional(
    Schema.Struct({
      account_id: Schema.String,
      tools: Schema.Record(
        Schema.String,
        Schema.Struct({
          scopes: Schema.Array(Schema.String),
          url: Schema.String,
        })
      ),
    })
  ),
  attempt: Schema.String,
  clientId: Schema.String,
  clientRef: Schema.optional(Schema.String),
  expiresAt: Schema.Finite,
  /** The service whose row follows it: another than `service` on a later page of a press. */
  follows: Schema.String,
  later: Schema.Array(Services),
  leftOut: Schema.optional(Schema.Array(Schema.String)),
  leftOutThen: Schema.optional(Schema.Array(Schema.String)),
  named: Schema.Boolean,
  onPage: Schema.Boolean,
  onThen: Schema.optional(Schema.Array(Schema.String)),
  origin: Schema.Struct({
    /** The listed console it was started in. */
    console: Schema.optionalKey(Schema.String),
    /** Started in iii's browser: only the tab opened for it finishes it. */
    here: Schema.optionalKey(
      Schema.Struct({
        account: Schema.String,
        suite: Schema.String,
        tab: Schema.optionalKey(Schema.String),
      })
    ),
    /** The id of the link it was started from. */
    link: Schema.optionalKey(Schema.String),
  }),
  page: Schema.String,
  redirectUri: Schema.String,
  renew: Schema.Boolean,
  /** For an older connect alone: whether there is a `replaces`. */
  replace: Schema.Boolean,
  replaces: Schema.optional(Schema.String),
  scopes: Schema.Array(Schema.String),
  service: Service,
  services: Services,
  site: Schema.optional(Schema.String),
  /** What the same press came to on the pages before this one. */
  sofar: Schema.optional(
    Schema.Struct({
      record: AccountRecord,
      service: Service,
      withheld: Schema.Array(Schema.String),
      lacking: Schema.optional(
        Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }))
      ),
    })
  ),
  startedOn: Schema.optional(Schema.String),
  verifier: Schema.String,
});
export type KeptSignIn = typeof Kept.Type;

const Sealed = Schema.Struct({
  /** What an open page may ask about, by the attempt's id or its link's: a digest of each. */
  attempts: Schema.Array(Schema.String),
  expiresAt: Schema.Finite,
  follows: Schema.String,
  /** Its own name in the store, to take it out by when it is listed. */
  name: Schema.String,
  sealed: Schema.String,
  until: Schema.Finite,
  /** Its answer came: nobody else takes it, though it could not be removed yet. */
  used: Schema.optionalKey(Schema.Literal(true)),
});
const store = collection("connect.sign-ins", Sealed);

const Json = Schema.fromJsonString(Kept);
const encode = Schema.encodeSync(Json);
const decode = Schema.decodeUnknownOption(Json);

const CIPHER = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const KEY_BYTES = 32;

/** The name of connect's own key in the token store: no account's, since those have two parts. */
export const KEY_NAME = "connect.sign-in-key";

/** How long the token store may take: keeping a sign-in is never worth a slow start. */
const KEY_WITHIN = "2 seconds";

/** Connect's own key for these records, made once. None while the token store does not answer. */
export const signInKey = Effect.fnUntraced(function* signInKey(
  tokens: typeof TokenStore.Service
) {
  let known: Redacted.Redacted | undefined;
  const readKey = Effect.gen(function* readKey() {
    const stored = yield* tokens.read(KEY_NAME);
    if (Option.isSome(stored)) {
      return stored;
    }
    const made = Redacted.make(randomBytes(KEY_BYTES).toString("base64"));
    return (yield* tokens.write(KEY_NAME, made, Option.none()))
      ? Option.some(made)
      : yield* tokens.read(KEY_NAME);
  });
  // Removed or replaced while connect runs: read anew, or a restart could open nothing.
  yield* tokens.changes.pipe(
    Stream.filter((name) => name === KEY_NAME),
    Stream.runForEach(() =>
      Effect.sync(() => {
        known = undefined;
      })
    ),
    Effect.forkScoped
  );
  return Effect.suspend(() =>
    known === undefined
      ? readKey.pipe(
          Effect.timeout(KEY_WITHIN),
          Effect.tap((key) =>
            Effect.sync(() => {
              known = Option.getOrUndefined(key);
            })
          ),
          Effect.tapError(() =>
            Effect.logWarning("the key for sign-ins under way was not read")
          ),
          Effect.orElseSucceed(() => Option.none<Redacted.Redacted>())
        )
      : Effect.succeed(Option.some(known))
  );
});

const keyOf = (own: Redacted.Redacted, state: string) =>
  Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(Redacted.value(own), "base64"),
      state,
      "connect sign-in",
      KEY_BYTES
    )
  );

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** The name a sign-in is kept under, from which its `state` cannot be found. */
const nameOf = (state: string) => digestOf(`connect sign-in ${state}`);
const attemptDigest = (id: string) => digestOf(`connect attempt ${id}`);

const seal = (own: Redacted.Redacted, state: string, text: string) => {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, keyOf(own, state), iv);
  const body = Buffer.concat([cipher.update(text, "utf-8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
};

const unseal = (own: Redacted.Redacted, state: string, sealed: string) =>
  Option.liftThrowable(() => {
    const bytes = Buffer.from(sealed, "base64");
    const opened = createDecipheriv(
      CIPHER,
      keyOf(own, state),
      bytes.subarray(0, IV_BYTES)
    );
    opened.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([
      opened.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
      opened.final(),
    ]).toString("utf-8");
  })();

/** How long after its time a sign-in is still known, to say that it ran out and offer it again. */
export const LATE_MS = 60 * 60_000;

/** How long one call of the state worker may take here: nobody waits long for a precaution. */
const STATE_WITHIN = "2 seconds";

/** Keeping one is a precaution: a state worker that fails costs a restart's worth, not the sign-in. */
const orSaid =
  (what: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) => Effect.logWarning(what, cause))
    );

export const keepSignIn = (
  own: Redacted.Redacted,
  state: string,
  signIn: KeptSignIn
) =>
  Effect.suspend(() => {
    const { attempt, expiresAt, follows, origin } = signIn;
    return store.set(nameOf(state), {
      attempts: [
        attempt,
        ...(origin.link === undefined ? [] : [origin.link]),
      ].map(attemptDigest),
      expiresAt,
      follows,
      name: nameOf(state),
      sealed: seal(own, state, encode(signIn)),
      until: expiresAt + LATE_MS,
    });
  }).pipe(
    Effect.timeout(STATE_WITHIN),
    orSaid("a sign-in under way was not kept: a restart would lose it")
  );

/** Asked again a little later when the state worker did not answer. */
const again = { schedule: Schedule.exponential("200 millis"), times: 2 };

export const forgetSignIn = (state: string) =>
  store
    .remove(nameOf(state))
    .pipe(
      Effect.timeout(STATE_WITHIN),
      Effect.sandbox,
      Effect.retry(again),
      orSaid("a sign-in that ended was not taken out of the store")
    );

/**
 * Uses a kept sign-in up before its answer is: `no` when another did, or nothing is kept, and
 * `no_answer` when the state worker cannot say.
 */
export const useUp = (state: string) =>
  store
    .modify(nameOf(state), (kept) =>
      kept.used === true
        ? Option.none()
        : Option.some({ ...kept, sealed: "", used: true as const })
    )
    .pipe(
      Effect.timeout(STATE_WITHIN),
      Effect.map((marked) =>
        Option.isSome(marked) ? ("yes" as const) : ("no" as const)
      ),
      // Marked, it is nobody's any more: one try to remove it, and the next start takes the rest.
      Effect.tap((mine) =>
        mine === "yes"
          ? store
              .remove(nameOf(state))
              .pipe(
                Effect.timeout(STATE_WITHIN),
                orSaid("a used sign-in is not out of the store yet")
              )
          : Effect.void
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("a kept sign-in could not be used up", cause).pipe(
          Effect.as("no_answer" as const)
        )
      )
    );

/** What is kept under a `state`: none, or that the state worker or the token store cannot say now. */
export const keptSignIn = (
  own: Effect.Effect<Option.Option<Redacted.Redacted>>,
  state: string,
  now: number
) =>
  Effect.gen(function* readKept() {
    const kept = yield* store
      .get(nameOf(state))
      .pipe(Effect.timeout(STATE_WITHIN));
    if (Option.isNone(kept) || kept.value.used === true) {
      return Option.none<KeptSignIn>();
    }
    const key = yield* own;
    if (Option.isNone(key)) {
      // Its time is over: no use asking for the key again and again.
      return kept.value.expiresAt <= now
        ? Option.none<KeptSignIn>()
        : ("no_answer" as const);
    }
    return unseal(key.value, state, kept.value.sealed).pipe(
      Option.flatMap(decode)
    );
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("a kept sign-in could not be read", cause).pipe(
        Effect.as("no_answer" as const)
      )
    )
  );

/**
 * The service an attempt is for and when it runs out, while its sign-in is kept. It fails when the
 * state worker does not answer: that says nothing of the sign-in.
 */
export const keptAttempt = (id: string) =>
  store.list.pipe(
    Effect.map((all) => {
      const attempt = attemptDigest(id);
      return Option.fromNullishOr(
        all.find(
          (kept) => kept.used !== true && kept.attempts.includes(attempt)
        )
      );
    }),
    Effect.timeout(STATE_WITHIN),
    Effect.orDie
  );

/** Takes out those nobody came back for. */
export const tidySignIns = (now: number) =>
  store.list.pipe(
    Effect.flatMap((all) =>
      Effect.forEach(
        all.filter(({ until, used }) => until <= now || used === true),
        ({ name }) => store.remove(name),
        { discard: true }
      )
    ),
    Effect.timeout(STATE_WITHIN),
    orSaid("sign-ins nobody came back for stay in the store")
  );
