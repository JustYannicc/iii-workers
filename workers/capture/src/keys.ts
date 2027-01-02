// Devices with keys of their own at the listener: who a request is from, and the three requests
// a device signs in with. The login check stands before all of this and stays as it is.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Effect, Schema } from "effect";

import { CaptureError } from "./contracts.ts";
import { addressOf, isName } from "./key-list.ts";
import type { KeyList } from "./key-list.ts";
import { tellOfDevices } from "./key-notice.ts";
import type { KeyPlace } from "./key-place.ts";
import { makeValues, ProofSchema, WITHIN_MS } from "./key-proof.ts";
import { BEARER, makeSessions } from "./key-sessions.ts";
import { body, declared } from "./upload.ts";

/** Why a request with or without a key is refused: 401, and 403 for what a key may not do. */
export type Refusal =
  /** The key was on the list and was taken off. */
  | "TAKEN_BACK"
  /** The signature, the clock or the value isn't good: ask for a new value. */
  | "BAD_PROOF"
  /** The key isn't on the list. */
  | "NOT_LET_IN"
  /** No such code, or too late. */
  | "UNKNOWN_CODE"
  /** The bearer ran out or never was one: sign in again. */
  | "SESSION_OVER"
  /** This listener wants a key from this device. */
  | "KEY_NEEDED"
  /** The key is good, and may only put captures in. */
  | "ONLY_PUTS_IN";

export interface Answer {
  readonly status: 200 | 401 | 403;
  readonly value: Schema.JsonObject;
}

const KEYS = "/v1/key/";
export const isKeyRequest = (path: string) => path.startsWith(KEYS);

/** All that a key which only puts captures in may ask for. */
const putsIn = ({ method, url = "" }: IncomingMessage) =>
  (method === "PUT" && /^\/v1\/items\/[\da-f-]{36}$/u.test(url)) ||
  (method === "GET" &&
    /^\/v1\/items\/[\da-f-]{36}\/same\/[\da-f]{64}$/u.test(url));

const MAX_BYTES = 8 * 1024;
const invalid = () => new CaptureError({ reason: "invalid" });
const refused = (code: Refusal): Answer => ({ status: 401, value: { code } });
const good = (value: Schema.JsonObject): Answer => ({ status: 200, value });

const Nothing = Schema.Struct({});
const WithCode = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(64)),
  proof: ProofSchema,
  says: Schema.String,
});
const WithProof = Schema.Struct({ proof: ProofSchema });

const read = <A>(req: IncomingMessage, expected: Schema.Decoder<A>) =>
  Effect.gen(function* readKeyRequest() {
    const bytes = yield* body(req, yield* declared(req, MAX_BYTES));
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(expected))(
      bytes.toString("utf-8"),
      { onExcessProperty: "error" }
    ).pipe(Effect.mapError(invalid));
  }).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(invalid()),
    })
  );

/** Said wherever the list fails: nobody with a key gets in until a person looks. */
export const listAway = Effect.logError(
  "The list of device keys can't be read, so no device with a key gets in. Look at CAPTURE_KEY_FILE, then start Capture again."
);

/** Ask the list. One that can't be read is `unavailable`. */
const ask = <A>(question: () => A) =>
  Effect.try({
    catch: () => new CaptureError({ reason: "unavailable" }),
    try: question,
  }).pipe(Effect.tapError(() => listAway));

/** Where a request comes from. The proxy writes this header itself, from the device it talks to. */
const fromOf = (req: IncomingMessage) => {
  const [address = "", ...more] = req.headersDistinct["x-forwarded-for"] ?? [];
  return more.length === 0 ? addressOf(address) : undefined;
};

export const makeKeys = (place: KeyPlace, list: KeyList) => {
  const values = makeValues(place.address);
  const sessions = makeSessions(list);
  const letIn = (req: IncomingMessage) =>
    Effect.gen(function* letDeviceIn() {
      const { code, proof, says } = yield* read(req, WithCode);
      if (!isName(says)) {
        return yield* invalid();
      }
      const now = Date.now();
      if (!values.proven("capture-pair", proof, now)) {
        return refused("BAD_PROOF");
      }
      const nr = yield* ask(() =>
        list.letIn({ code, from: fromOf(req), key: proof.key, says }, now)
      );
      if (nr === undefined) {
        return refused("UNKNOWN_CODE");
      }
      yield* Effect.logWarning("A device was let in with a key.", { nr });
      yield* Effect.forkDetach(tellOfDevices(list));
      return good({ nr });
    });

  const signIn = (req: IncomingMessage) =>
    Effect.gen(function* signDeviceIn() {
      const { proof } = yield* read(req, WithProof);
      const now = Date.now();
      if (!values.proven("capture-connect", proof, now)) {
        return refused("BAD_PROOF");
      }
      const standing = yield* ask(() => list.standing(proof.key));
      if (standing.is !== "in") {
        return refused(
          standing.is === "taken back" ? "TAKEN_BACK" : "NOT_LET_IN"
        );
      }
      const { bearer, endsAt } = sessions.begin(standing.nr, now);
      return good({ bearer, ends_at: endsAt });
    });

  return {
    /** Answer one of the three requests a device signs in with. */
    answer: (req: IncomingMessage) => {
      // No page signs in here, so no page gets an answer.
      if (req.headers.origin !== undefined) {
        return Effect.succeed<Answer>({ status: 403, value: {} });
      }
      switch (`${req.method} ${req.url}`) {
        case `POST ${KEYS}value`: {
          return read(req, Nothing).pipe(
            Effect.map(() => {
              const now = Date.now();
              return good({
                ends_at: now + WITHIN_MS,
                random: values.value(now),
              });
            })
          );
        }
        case `POST ${KEYS}code`: {
          return letIn(req);
        }
        case `POST ${KEYS}session`: {
          return signIn(req);
        }
        default: {
          return Effect.fail(new CaptureError({ reason: "missing" }));
        }
      }
    },
    /**
     * Why this request is refused, or nothing when it may go on. A bearer always counts, also
     * where none is needed. Any other Authorization header is an older app's and says nothing.
     */
    refuses: (req: IncomingMessage, res: ServerResponse) => {
      const given = req.headersDistinct.authorization ?? [];
      const ours = given.filter((one) =>
        one.toLowerCase().startsWith(`bearer ${BEARER}`)
      );
      if (ours.length > 0) {
        const nr =
          given.length === 1
            ? sessions.whose(
                given[0]?.slice("bearer ".length) ?? "",
                Date.now()
              )
            : undefined;
        if (nr === undefined) {
          return "SESSION_OVER" satisfies Refusal;
        }
        if (!putsIn(req) && !list.reads(nr)) {
          return "ONLY_PUTS_IN" satisfies Refusal;
        }
        sessions.hold(res, nr);
        return;
      }
      if (!place.required) {
        return;
      }
      const from = fromOf(req);
      return from !== undefined && place.exempt.has(from)
        ? undefined
        : ("KEY_NEEDED" satisfies Refusal);
    },
  };
};

export type Keys = ReturnType<typeof makeKeys>;
