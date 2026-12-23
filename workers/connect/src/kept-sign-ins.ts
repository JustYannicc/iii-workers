// Sign-ins under way, kept so that a restart of connect or the engine in the middle of one does not
// lose it: the person is at the provider's page by then, and their answer still finishes it. One is
// kept in iii's state worker under a digest of its `state`, the random value only the person's
// browser and the provider hold, and sealed with a key made from it. So whoever reads the state
// worker learns which service's sign-in is under way and until when, but neither the PKCE verifier
// nor whose it is, and connect itself can open one only when its answer arrives.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  hkdfSync,
  randomBytes,
} from "node:crypto";

import { Effect, Option, Schema } from "effect";

import { AccountRecord } from "./accounts.ts";
import { Service } from "./contracts.ts";
import { collection } from "./records.ts";

const Services = Schema.Array(Service);

/** Everything a sign-in needs to finish, but for who follows it, which is made again. */
const Kept = Schema.Struct({
  account: Schema.String,
  attempt: Schema.String,
  clientId: Schema.String,
  clientRef: Schema.optional(Schema.String),
  expiresAt: Schema.Finite,
  /** The service whose row follows it: another than `service` on a later page of a press. */
  follows: Schema.String,
  later: Schema.Array(Services),
  leftOut: Schema.optional(Schema.Array(Schema.String)),
  named: Schema.Boolean,
  onPage: Schema.Boolean,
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
  }),
  page: Schema.String,
  redirectUri: Schema.String,
  renew: Schema.Boolean,
  replace: Schema.Boolean,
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
    })
  ),
  startedOn: Schema.optional(Schema.String),
  verifier: Schema.String,
});
export type KeptSignIn = typeof Kept.Type;

const Sealed = Schema.Struct({
  /** What an open page may ask about by its attempt's id, of which only a digest is kept. */
  attempt: Schema.String,
  expiresAt: Schema.Finite,
  follows: Schema.String,
  /** Its own name in the store, to take it out by when it is listed. */
  name: Schema.String,
  sealed: Schema.String,
  until: Schema.Finite,
});
const store = collection("connect.sign-ins", Sealed);

const Json = Schema.fromJsonString(Kept);
const encode = Schema.encodeSync(Json);
const decode = Schema.decodeUnknownOption(Json);

const CIPHER = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

const keyOf = (state: string) =>
  Buffer.from(hkdfSync("sha256", state, "", "connect sign-in", 32));

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** The name a sign-in is kept under, from which its `state` cannot be found. */
const nameOf = (state: string) => digestOf(`connect sign-in ${state}`);
const attemptDigest = (id: string) => digestOf(`connect attempt ${id}`);

const seal = (state: string, text: string) => {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, keyOf(state), iv);
  const body = Buffer.concat([cipher.update(text, "utf-8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64");
};

const unseal = (state: string, sealed: string) =>
  Option.liftThrowable(() => {
    const bytes = Buffer.from(sealed, "base64");
    const opened = createDecipheriv(
      CIPHER,
      keyOf(state),
      bytes.subarray(0, IV_BYTES)
    );
    opened.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    return Buffer.concat([
      opened.update(bytes.subarray(IV_BYTES + TAG_BYTES)),
      opened.final(),
    ]).toString("utf-8");
  })();

/** How long after its time a sign-in is still known, to say that it ran out and offer it again. */
const LATE_MS = 60 * 60_000;

/** Keeping one is a precaution: a state worker that fails costs a restart's worth, not the sign-in. */
const orSaid =
  (what: string) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.asVoid,
      Effect.catchCause((cause) => Effect.logWarning(what, cause))
    );

export const keepSignIn = (state: string, signIn: KeptSignIn) =>
  Effect.suspend(() =>
    store.set(nameOf(state), {
      attempt: attemptDigest(signIn.attempt),
      expiresAt: signIn.expiresAt,
      follows: signIn.follows,
      name: nameOf(state),
      sealed: seal(state, encode(signIn)),
      until: signIn.expiresAt + LATE_MS,
    })
  ).pipe(orSaid("a sign-in under way was not kept: a restart would lose it"));

export const forgetSignIn = (state: string) =>
  store
    .remove(nameOf(state))
    .pipe(orSaid("a sign-in that ended was not taken out of the store"));

/** The sign-in kept under a `state`. */
export const keptSignIn = (state: string) =>
  store.get(nameOf(state)).pipe(
    Effect.map((kept) =>
      kept.pipe(
        Option.flatMap(({ sealed }) => unseal(state, sealed)),
        Option.flatMap(decode)
      )
    )
  );

/** The service an attempt is for and when it runs out, while its sign-in is kept. */
export const keptAttempt = (id: string) =>
  store.list.pipe(
    Effect.map((all) => {
      const attempt = attemptDigest(id);
      return Option.fromNullishOr(all.find((kept) => kept.attempt === attempt));
    })
  );

/** Takes out those nobody came back for. */
export const tidySignIns = (now: number) =>
  store.list.pipe(
    Effect.flatMap((all) =>
      Effect.forEach(
        all.filter(({ until }) => until <= now),
        ({ name }) => store.remove(name),
        { discard: true }
      )
    ),
    orSaid("sign-ins nobody came back for stay in the store")
  );
