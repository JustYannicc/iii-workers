// What a passkey is asked to sign, and whether it did. @simplewebauthn/server checks the signature,
// the origin, the relying party, the challenge, the counter and that the device verified its person.
import { createHash } from "node:crypto";

import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import { decodeAttestationObject } from "@simplewebauthn/server/helpers";
import { Cause, Data, Effect, Schema } from "effect";
import { EvlogLogger } from "iii-effect";
import { canonicalJson } from "person-approval/canonical";

import { decisionOn } from "./gate.ts";
import type { Answer, HeldCall } from "./gate.ts";
import {
  counterOf,
  isKept,
  nameOf,
  passkeysIn,
  saveCounter,
} from "./passkeys.ts";
import type { Place } from "./place.ts";

/** The device's answer is not what was asked for. Never says what it held. */
export class NotProven extends Data.TaggedError("NotProven") {}

type Where = Pick<Place, "folder" | "origin" | "rpId">;

/** ES256, EdDSA and RS256: what phones, security keys and computers make. */
const ALGORITHMS = [-7, -8, -257];
const ASKED_MS = 60_000;

const Key = { id: Schema.String, rawId: Schema.String };
const Extensions = Schema.Struct({});
const Signed = Schema.fromJsonString(
  Schema.Struct({
    ...Key,
    clientExtensionResults: Extensions,
    response: Schema.Struct({
      authenticatorData: Schema.String,
      clientDataJSON: Schema.String,
      signature: Schema.String,
    }),
    type: Schema.Literal("public-key"),
  })
);
const Made = Schema.fromJsonString(
  Schema.Struct({
    ...Key,
    clientExtensionResults: Extensions,
    response: Schema.Struct({
      attestationObject: Schema.String,
      clientDataJSON: Schema.String,
    }),
    type: Schema.Literal("public-key"),
  })
);

const bytesOf = (challenge: string) =>
  new Uint8Array(Buffer.from(challenge, "base64url"));

/**
 * The challenge of an Allow: this showing of the page, and the very decision the gate will be sent,
 * with the call's id, when it was asked and the digest of its arguments. A signature over it is of no
 * use for any other call, answer or time.
 */
export const challengeOf = (token: string, held: HeldCall, answer: Answer) =>
  createHash("sha256")
    .update(
      canonicalJson({
        decision: Schema.decodeUnknownSync(Schema.Json)(
          decisionOn(held, answer)
        ),
        for: "inbox.decide",
        function_id: held.function_id,
        token,
      })
    )
    .digest("base64url");

/** What the browser hands the device to sign this challenge. */
export const askToSign = ({ folder, rpId }: Where, challenge: string) =>
  Effect.promise(
    async () =>
      await generateAuthenticationOptions({
        allowCredentials: passkeysIn(folder).map(({ id }) => ({ id })),
        challenge: bytesOf(challenge),
        rpID: rpId,
        timeout: ASKED_MS,
        userVerification: "required",
      })
  );

/** The name of the passkey that signed this challenge just now. */
export const provenBy = (
  { folder, origin, rpId }: Where,
  challenge: string,
  proof: string
) =>
  Effect.gen(function* checkProof() {
    const response = yield* Schema.decodeUnknownEffect(Signed)(proof);
    const known = passkeysIn(folder).find(({ id }) => id === response.id);
    if (known === undefined) {
      return yield* new NotProven();
    }
    const name = nameOf(known.id);
    const { authenticationInfo, verified } = yield* Effect.tryPromise(
      async () =>
        await verifyAuthenticationResponse({
          credential: {
            counter: counterOf(folder, name),
            id: known.id,
            publicKey: new Uint8Array(
              Buffer.from(known.publicKey, "base64url")
            ),
          },
          expectedChallenge: challenge,
          expectedOrigin: origin,
          expectedRPID: rpId,
          requireUserVerification: true,
          response,
        })
    );
    // The passkey may have been forgotten while the signature was checked.
    if (!verified || !isKept(folder, name)) {
      return yield* new NotProven();
    }
    saveCounter(folder, name, authenticationInfo.newCounter);
    return name;
  }).pipe(
    // A check that breaks, on a full disk say, proves nothing either, and must still answer.
    Effect.catchCause((cause) =>
      Effect.gen(function* refuse() {
        if (Cause.hasDies(cause)) {
          (yield* EvlogLogger).set({ passkey_check: "broken" });
        }
        return yield* new NotProven();
      })
    )
  );

/** What the browser hands the device to make a passkey, one that stays on it where it can. */
export const askToMake = ({ folder, rpId }: Where, challenge: string) =>
  Effect.promise(
    async () =>
      await generateRegistrationOptions({
        attestationType: "none",
        authenticatorSelection: {
          authenticatorAttachment: "platform",
          residentKey: "discouraged",
          userVerification: "required",
        },
        challenge: bytesOf(challenge),
        excludeCredentials: passkeysIn(folder).map(({ id }) => ({ id })),
        rpID: rpId,
        rpName: "Inbox",
        supportedAlgorithmIDs: ALGORITHMS,
        timeout: ASKED_MS,
        userName: "Approvals",
      })
  );

/** The passkey the device made for this challenge, and how often it says it was used. */
export const madeWith = (
  { origin, rpId }: Where,
  challenge: string,
  proof: string,
  now: number
) =>
  Effect.gen(function* checkMade() {
    const response = yield* Schema.decodeUnknownEffect(Made)(proof);
    return yield* Effect.tryPromise(async () => {
      // None was asked for, and checking another kind can make the library ask a server on the net.
      const attested = decodeAttestationObject(
        new Uint8Array(
          Buffer.from(response.response.attestationObject, "base64url")
        )
      );
      if (attested.get("fmt") !== "none") {
        throw new Error("an attestation nobody asked for");
      }
      const { registrationInfo, verified } = await verifyRegistrationResponse({
        expectedChallenge: challenge,
        expectedOrigin: origin,
        expectedRPID: rpId,
        requireUserVerification: true,
        response,
        supportedAlgorithmIDs: ALGORITHMS,
      });
      if (!verified) {
        throw new Error("not verified");
      }
      const { credential, credentialDeviceType } = registrationInfo;
      return {
        counter: credential.counter,
        passkey: {
          added: now,
          id: credential.id,
          publicKey: Buffer.from(credential.publicKey).toString("base64url"),
          synced: credentialDeviceType === "multiDevice",
        },
      };
    });
  }).pipe(Effect.mapError(() => new NotProven()));
